//! Platform tenant governance.
use super::protocol::{Mutation, Snapshot, mutate};
use crate::{
    auth::{
        login_sessions,
        management_access::{
            self as protocol, Access, Action, Change, Lookup, Read, Service, expected,
        },
    },
    core::{
        http::*,
        identity::Auth,
        management_protocol::{PageFilters, PageOrder},
        security::uuid,
    },
    team::{
        ACTIVE_OWNER_PROFILE, DIRECTORY_MEMBERS, creation, directory_member_view, update_tenant,
        updated_tenant,
    },
};
use serde_json::{Value, json};
use worker::{D1PreparedStatement, Method};
pub(crate) fn platform_view(t: &Value) -> Value {
    let mut result = json!({"tenantId":t["id"],"name":t["name"],"status":t["status"],"ownerUserId":t["owner_user_id"],"version":t["version"]});
    if t.get("created_at").is_some() {
        result["createdAt"] = iso(&t["created_at"]);
        result["updatedAt"] = iso(&t["updated_at"]);
        result["memberCount"] = t["member_count"].clone();
        result["ownerDisplayName"] = t["owner_display_name"].clone();
        result["ownerEmail"] = t["owner_email"].clone();
    }
    result
}
const PLATFORM_TENANTS: &str = "SELECT t.id,t.name,t.status,t.version,
    t.managed_at,t.created_at,t.updated_at,m.user_id owner_user_id,m.id owner_membership_id,m.version owner_membership_version,u.display_name owner_display_name,
    (SELECT count(*) FROM auth_tenant_membership active WHERE active.tenant_id=t.id AND active.status='ACTIVE') member_count,
    (SELECT canonical_email FROM auth_user_email e WHERE e.user_id=m.user_id AND e.verified_at IS NOT NULL
     ORDER BY e.created_at,e.id LIMIT 1) owner_email
    FROM auth_tenant t
    CROSS JOIN auth_tenant_membership m INDEXED BY uk_tenant_current_owner ON m.tenant_id=t.id AND m.status='ACTIVE' AND m.role='OWNER'
    JOIN auth_user u ON u.id=m.user_id";
fn action(path: &str, method: Method) -> Result<Action> {
    let p: Vec<_> = path.trim_start_matches('/').split('/').collect();
    let mut tenant = String::new();
    let id = String::new();
    let (op, schema) = match (&p[2..], method) {
        (["platform", "tenants"], Method::Get) => ("tenant.platform-list", None),
        (["platform", "tenants"], Method::Post) => ("tenant.create", Some("TenantCreateRequest")),
        (["platform", "tenants", t], Method::Get) => {
            tenant = t.to_string();
            ("tenant.platform-get", None)
        }
        (["platform", "tenants", t, "members"], Method::Get) => {
            tenant = t.to_string();
            ("member.platform-list", None)
        }
        (["platform", "tenants", t, "transfer-owner"], Method::Post) => {
            tenant = t.to_string();
            (
                "tenant.platform-transfer-owner",
                Some("PlatformTenantTransferRequest"),
            )
        }
        (["platform", "tenants", t, status @ ("disable" | "enable")], Method::Post) => {
            tenant = t.to_string();
            (
                if *status == "disable" {
                    "tenant.disable"
                } else {
                    "tenant.enable"
                },
                Some("PlatformVersionRequest"),
            )
        }
        _ => {
            return Err(Failure {
                status: 501,
                code: "UNIFIED_ACCOUNT_NOT_IMPLEMENTED",
            });
        }
    };
    Ok(Action {
        op,
        path: path.into(),
        tenant_id: tenant,
        id,
        schema,
        capability: None,
    })
}
fn platform_tenant_page(a: &Auth) -> Result<Read> {
    let mut filters = PageFilters::parse(a, &["status", "q"])?;
    if let Some(status) = filters.values["status"].as_str() {
        ensure(
            matches!(status, "ACTIVE" | "DISABLED"),
            400,
            "INVALID_REQUEST",
        )?;
        filters.bind("t.status=?", [json!(status)]);
    }
    if let Some(q) = filters.keyword()? {
        let args = vec![json!(q); 5];
        filters.bind(
            "(instr(lower(t.name),lower(?))>0 OR instr(lower(t.id),lower(?))>0
              OR instr(lower(m.user_id),lower(?))>0 OR instr(lower(u.display_name),lower(?))>0
              OR EXISTS(SELECT 1 FROM auth_user_email e
                        WHERE e.user_id=m.user_id AND e.verified_at IS NOT NULL
                          AND instr(lower(e.canonical_email),lower(?))>0))",
            args,
        );
    }
    Ok(filters
        .source_page(
            PLATFORM_TENANTS,
            |row| Ok(platform_view(row)),
            PageOrder::TimeDesc("managed_at"),
        )
        .into())
}

async fn read(a: &Auth, action: &Action) -> Result<Value> {
    if action.op == "tenant.platform-get"
        && let Some(include) = a.query_values()?["include"].as_str()
    {
        let parts: Vec<_> = include.split(',').collect();
        ensure(
            matches!(
                parts.as_slice(),
                ["members"]
                    | ["recentAudit"]
                    | ["members", "recentAudit"]
                    | ["recentAudit", "members"]
            ),
            400,
            "INVALID_REQUEST",
        )?;
        let mut sections = vec![];
        if parts.contains(&"members") {
            let mut page = PageFilters::empty().source_page(
                DIRECTORY_MEMBERS,
                |m| Ok(directory_member_view(m)),
                PageOrder::IdAsc,
            );
            page.args.push(json!(action.tenant_id));
            sections.push(protocol::Section {
                key: "members",
                size: 10,
                path: Some(format!("{}/members", action.path)),
                page,
            });
        }
        let audit = parts.contains(&"recentAudit");
        if audit {
            let mut filters = PageFilters::empty();
            filters.bind("a.tenant_id=?", [json!(action.tenant_id)]);
            filters.bind(
                "a.target_type NOT IN ('ACCOUNT_SECURITY','LOCAL_BOOTSTRAP')",
                [],
            );
            sections.push(protocol::Section {
                key: "recentAudit",
                size: 10,
                path: None,
                page: filters.source_page(
                    crate::audit::SOURCE,
                    crate::audit::audit_view,
                    PageOrder::TimeDesc("occurred_at"),
                ),
            });
        }
        let access = if audit {
            Access::Both("TENANT_READ", "AUDIT_READ")
        } else {
            Access::Permission("TENANT_READ")
        };
        return protocol::read(
            a,
            action,
            access,
            Some(Lookup {
                sql: format!("{PLATFORM_TENANTS} WHERE t.id=?"),
                id: action.tenant_id.clone(),
            }),
            Ok(Read::Expanded(
                |ctx| Ok(platform_view(&ctx.record)),
                sections,
            )),
        )
        .await;
    }
    if action.op == "tenant.platform-list" {
        return protocol::read(
            a,
            action,
            Access::Permission("TENANT_READ"),
            None,
            platform_tenant_page(a),
        )
        .await;
    }
    let (access, lookup, plan) = match action.op {
        "tenant.platform-get" => (
            Access::Permission("TENANT_READ"),
            Some(Lookup {
                sql: format!("{PLATFORM_TENANTS} WHERE t.id=?"),
                id: action.tenant_id.clone(),
            }),
            Read::Detail(|ctx| Ok(platform_view(&ctx.record))),
        ),
        "member.platform-list" => (
            Access::Permission("TENANT_READ"),
            Some(Lookup {
                sql: "SELECT id FROM auth_tenant WHERE id=?".into(),
                id: action.tenant_id.clone(),
            }),
            Read::page(
                DIRECTORY_MEMBERS,
                vec![action.tenant_id.clone().into()],
                |row| Ok(directory_member_view(row)),
            ),
        ),
        _ => return Err(Failure::unavailable()),
    };
    protocol::read(a, action, access, lookup, Ok(plan)).await
}

#[derive(Default)]
struct PlatformTenantContext {
    tenant: Value,
    owner: Value,
    membership: Value,
}

impl Mutation for PlatformTenantContext {
    // The governance audit records authority denials during snapshot authorization.
    const AUDIT_FORBIDDEN_CHANGE: bool = false;

    fn observe_attempt(a: &Auth, action: &Action, started: i64, result: &Result<Value>) {
        let metric = match action.op {
            "tenant.create" => "created",
            "tenant.platform-transfer-owner" => "transfer_accepted",
            _ => "status_changed",
        };
        crate::core::telemetry::outcome(
            a,
            "auth.tenant.event",
            started,
            result,
            [("action", json!(metric))],
        );
    }

    fn reads(a: &Auth, action: &Action, body: &Value) -> Result<Vec<D1PreparedStatement>> {
        let create = action.op == "tenant.create";
        let mut reads = vec![];
        if !create {
            reads.push(a.s.statement(
                &format!("{PLATFORM_TENANTS} WHERE t.id=?"),
                vec![action.tenant_id.clone().into()],
            )?);
        }
        if create {
            reads.push(a.s.statement(ACTIVE_OWNER_PROFILE, vec![body["ownerUserId"].clone()])?);
        } else if action.op == "tenant.platform-transfer-owner" {
            reads.push(a.s.statement(ACTIVE_OWNER_PROFILE, vec![body["newOwnerUserId"].clone()])?);
            reads.push(a.s.statement("SELECT * FROM auth_tenant_membership WHERE tenant_id=? AND user_id=? AND status='ACTIVE'",vec![action.tenant_id.clone().into(),body["newOwnerUserId"].clone()])?);
        }
        Ok(reads)
    }
    fn decode(
        snap: &mut Snapshot,
        action: &Action,
        guards: &mut Vec<D1PreparedStatement>,
    ) -> Result<Self> {
        let create = action.op == "tenant.create";
        let mut ctx = Self::default();
        if !create {
            ctx.tenant = snap.required_row()?;
            guards.push(snap.service.tenant_guard(&ctx.tenant, false)?);
        }
        if create || action.op == "tenant.platform-transfer-owner" {
            ctx.owner = protocol::first(&mut snap.rows)?;
            if !create {
                ctx.membership = protocol::first(&mut snap.rows)?;
            }
        }
        Ok(ctx)
    }
    fn change(&self, s: &Service, action: &Action, b: &Value) -> Result<Change> {
        match action.op {
            "tenant.create" => {
                let mut change = creation::create(s, b, &self.owner)?;
                change.result = platform_view(&change.result);
                Ok(change)
            }
            "tenant.platform-transfer-owner" => s.platform_transfer_owner(self, b),
            _ => {
                let mut t = updated_tenant(&self.tenant, b)?;
                let next_status = if action.op == "tenant.disable" {
                    "DISABLED"
                } else {
                    "ACTIVE"
                };
                ensure(t["status"] != next_status, 409, "VERSION_CONFLICT")?;
                t["status"] = next_status.into();
                let w = vec![update_tenant(s, &t)?];
                Ok(Change::new(platform_view(&t), w))
            }
        }
    }
    fn event(
        &self,
        service: &Service<'_>,
        action: &Action,
        body: &Value,
        change: &Change,
    ) -> Result<D1PreparedStatement> {
        use crate::audit::{diff, success};
        let mut after = change.result.clone();
        let (kind, key, before, fields): (_, _, _, &[_]) = match action.op {
            "tenant.create" => {
                after["ownerUserId"] = change.target_user.clone();
                (
                    "TENANT",
                    "tenantId",
                    Value::Null,
                    &["name", "ownerUserId", "status"],
                )
            }
            "tenant.disable" | "tenant.enable" => (
                "TENANT",
                "tenantId",
                platform_view(&self.tenant),
                &["status", "version"],
            ),
            "tenant.platform-transfer-owner" => (
                "TENANT",
                "tenantId",
                platform_view(&self.tenant),
                &["ownerUserId", "version"],
            ),
            _ => return Err(Failure::unavailable()),
        };
        let tenant = if self.tenant.is_null() {
            after["tenantId"].clone()
        } else {
            self.tenant["id"].clone()
        };
        success(
            service,
            action,
            tenant,
            kind,
            &after[key],
            &body["reason"],
            json!({"changes": diff(&before, &after, fields)}),
        )
    }
}
impl Service<'_> {
    fn platform_transfer_owner(&self, ctx: &PlatformTenantContext, body: &Value) -> Result<Change> {
        expected(body, &ctx.tenant)?;
        let tenant = &ctx.tenant["id"];
        let previous = &ctx.tenant["owner_user_id"];
        let target = &body["newOwnerUserId"];
        ensure(target != previous, 409, "VERSION_CONFLICT")?;

        let owner = json!({"id":ctx.tenant["owner_membership_id"],"version":ctx.tenant["owner_membership_version"],
            "tenant_id":tenant,"user_id":previous,"status":"ACTIVE","role":"OWNER"});
        ensure(!ctx.owner.is_null(), 404, "NOT_FOUND")?;
        let new_user = &ctx.owner;
        let new_member = (!ctx.membership.is_null()).then_some(&ctx.membership);
        let n = now();
        let mut writes = vec![
            self.member_guard(&owner)?,
            self.a.s.guard(
                "EXISTS(SELECT 1 FROM auth_user WHERE id=? AND status='ACTIVE')",
                vec![target.clone()],
            )?,
        ];
        writes.push(if let Some(member) = new_member {
            self.member_guard(member)?
        } else {
            self.a.s.guard(
                "NOT EXISTS(SELECT 1 FROM auth_tenant_membership WHERE tenant_id=? AND user_id=? AND status='ACTIVE')",
                vec![tenant.clone(), target.clone()],
            )?
        });
        writes.push(self.a.s.statement(
            "UPDATE auth_tenant_membership SET role='ADMIN',version=version+1 WHERE id=?",
            vec![owner["id"].clone()],
        )?);
        writes.push(if let Some(member) = new_member {
            self.a.s.statement(
                "UPDATE auth_tenant_membership SET role='OWNER',version=version+1 WHERE id=?",
                vec![member["id"].clone()],
            )?
        } else {
            self.a.s.statement(
                "INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at,version)
                 VALUES (?1,?2,?3,'OWNER','ACTIVE',?4,
                    (SELECT COALESCE(MAX(version)+1,0) FROM auth_tenant_membership WHERE tenant_id=?2 AND user_id=?3))",
                vec![uuid().into(), tenant.clone(), target.clone(), n.into()],
            )?
        });
        writes.push(self.a.s.statement(
            "UPDATE auth_ownership_transfer
             SET status=CASE WHEN expires_at<=? THEN 'EXPIRED' ELSE 'CANCELLED' END,
                 version=version+1,resolved_at=? WHERE tenant_id=? AND status='PENDING'",
            vec![n.into(), n.into(), tenant.clone()],
        )?);
        writes.push(self.a.s.statement(
            "UPDATE auth_tenant SET version=version+1,updated_at=? WHERE id=?",
            vec![n.into(), tenant.clone()],
        )?);
        let mut updated = ctx.tenant.clone();
        updated["owner_user_id"] = target.clone();
        updated["owner_display_name"] = new_user["display_name"].clone();
        updated["owner_email"] = new_user["email"].clone();
        updated["member_count"] =
            (number(&updated, "member_count") + i64::from(new_member.is_none())).into();
        updated["updated_at"] = n.into();
        updated["version"] = (number(&updated, "version") + 1).into();
        Ok(Change {
            result: platform_view(&updated),
            writes,
            target_user: target.clone(),
        })
    }
}
pub async fn route(a: &Auth, path: &str, method: Method, b: Value) -> Result<Value> {
    let action = match action(path, method) {
        Ok(action) => action,
        Err(_)
            if path.starts_with("/api/v1/platform/tenants/")
                && !matches!(
                    path.split('/').skip(5).collect::<Vec<_>>().as_slice(),
                    [_] | [_, "enable" | "disable" | "members" | "transfer-owner"]
                ) =>
        {
            return Err(Failure {
                status: 404,
                code: "NOT_FOUND",
            });
        }
        Err(error) => {
            login_sessions::active(a).await?;
            return Err(error);
        }
    };
    if path.starts_with("/api/v1/platform/tenants/") {
        shape("Id", &json!(action.tenant_id))?;
    }
    if !action.op.ends_with("list") {
        fields(
            a.query_values()?,
            &[],
            if action.op == "tenant.platform-get" {
                &["include"]
            } else {
                &[]
            },
        )?;
    }
    let Some(schema) = action.schema else {
        return read(a, &action).await;
    };
    shape(schema, &b)?;
    if b.get("reason").is_some() {
        ensure(
            !text(&b, "reason").trim().is_empty(),
            400,
            "INVALID_REQUEST",
        )?;
    }
    let capability = if action.op == "tenant.create" {
        "TENANT_CREATE"
    } else {
        "TENANT_STATUS"
    };
    mutate::<PlatformTenantContext>(a, &action, &b, capability, "VERSION_CONFLICT").await
}
