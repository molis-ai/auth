//! AUTH-07 managed tenants, membership roles, and platform authorization.
use crate::core::management_protocol::{PageFilters, PageOrder};

pub(crate) mod creation;
pub(crate) mod invitations;
pub(crate) mod membership;
pub(crate) mod transfers;

use crate::auth::management_access::{
    self as protocol, ACTIVE_MEMBER, ACTOR, ALL_ROLES, Access, Action, Change, Context, Lookup,
    Read, Service, expected, require_member,
};
use crate::platform::protocol as platform_write;
use crate::role_policy::{load_team, team_access, team_write_guard};
use crate::{auth::login_sessions, core::http::*, core::identity::Auth, core::security::uuid};
use serde_json::{Value, json};
use worker::{D1PreparedStatement, Method};
pub(crate) fn member_view(m: &Value) -> Value {
    json!({"membershipId":m["id"],"tenantId":m["tenant_id"],"userId":m["user_id"],"role":m["role"],"status":m["status"],"version":m["version"]})
}
fn directory_member_view(m: &Value) -> Value {
    let mut result = member_view(m);
    result["displayName"] = m["display_name"].clone();
    result["email"] = m["email"].clone();
    result
}
pub(crate) fn tenant_view(t: &Value) -> Value {
    json!({"tenantId":t["id"],"name":t["name"],"status":t["status"],"myRole":t["role"],"membershipId":t["membership_id"],"membershipVersion":t["membership_version"],"version":t["version"]})
}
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
fn audit(
    service: &Service<'_>,
    action: &Action,
    ctx: &Context,
    body: &Value,
    change: &Change,
) -> Result<D1PreparedStatement> {
    use crate::audit::{diff, success};
    let mut after = change.result.clone();
    let (kind, key, before, fields): (_, _, _, &[_]) = match action.op {
        "tenant.create" | "tenant.self-create" => {
            after["ownerUserId"] = change.target_user.clone();
            (
                "TENANT",
                "tenantId",
                Value::Null,
                &["name", "ownerUserId", "status"],
            )
        }
        "tenant.update" => ("TENANT", "tenantId", tenant_view(&ctx.tenant), &["name"]),
        "tenant.disable" | "tenant.enable" => (
            "TENANT",
            "tenantId",
            platform_view(&ctx.tenant),
            &["status", "version"],
        ),
        "tenant.platform-transfer-owner" => (
            "TENANT",
            "tenantId",
            platform_view(&ctx.tenant),
            &["ownerUserId", "version"],
        ),
        "member.role" => (
            "MEMBERSHIP",
            "membershipId",
            member_view(&ctx.record),
            &["role"],
        ),
        "member.leave" => (
            "MEMBERSHIP",
            "membershipId",
            member_view(&ctx.member),
            &["status"],
        ),
        "member.remove" => (
            "MEMBERSHIP",
            "membershipId",
            member_view(&ctx.record),
            &["status"],
        ),
        op if op.starts_with("invitation.") => {
            if op == "invitation.accept" {
                after = after["invitation"].clone();
            }
            (
                "INVITATION",
                "invitationId",
                if ctx.record.is_null() {
                    Value::Null
                } else {
                    invitations::view(&ctx.record)
                },
                &["status"],
            )
        }
        op if op.starts_with("transfer.") => {
            if op == "transfer.accept" {
                after = after["transfer"].clone();
            }
            (
                "TRANSFER",
                "transferId",
                if ctx.record.is_null() {
                    Value::Null
                } else {
                    transfers::view(&ctx.record)
                },
                &["status"],
            )
        }
        _ => return Err(Failure::unavailable()),
    };
    let tenant = if ctx.tenant.is_null() {
        after["tenantId"].clone()
    } else {
        ctx.tenant["id"].clone()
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
pub(crate) const TENANTS: &str = "SELECT t.id,t.name,t.status,t.version,(SELECT user_id FROM auth_tenant_membership m WHERE m.tenant_id=t.id AND m.status='ACTIVE' AND m.role='OWNER') owner_user_id FROM auth_tenant t";
const DIRECTORY_MEMBERS:&str="SELECT m.*,u.display_name,(SELECT e.canonical_email FROM auth_user_email e
                 WHERE e.user_id=m.user_id AND e.verified_at IS NOT NULL ORDER BY e.created_at,e.id LIMIT 1) email
                 FROM auth_tenant_membership m JOIN auth_user u ON u.id=m.user_id
                 WHERE m.tenant_id=? AND m.status='ACTIVE'";
const PLATFORM_TENANTS: &str = "SELECT t.id,t.name,t.status,t.version,
    t.managed_at,t.created_at,t.updated_at,m.user_id owner_user_id,m.id owner_membership_id,m.version owner_membership_version,u.display_name owner_display_name,
    (SELECT count(*) FROM auth_tenant_membership active WHERE active.tenant_id=t.id AND active.status='ACTIVE') member_count,
    (SELECT canonical_email FROM auth_user_email e WHERE e.user_id=m.user_id AND e.verified_at IS NOT NULL
     ORDER BY e.created_at,e.id LIMIT 1) owner_email
    FROM auth_tenant t
    CROSS JOIN auth_tenant_membership m INDEXED BY uk_tenant_current_owner ON m.tenant_id=t.id AND m.status='ACTIVE' AND m.role='OWNER'
    JOIN auth_user u ON u.id=m.user_id";
const ACTIVE_OWNER_PROFILE: &str = "SELECT u.id,u.display_name,
    (SELECT canonical_email FROM auth_user_email e WHERE e.user_id=u.id AND e.verified_at IS NOT NULL
     ORDER BY e.created_at,e.id LIMIT 1) email
    FROM auth_user u WHERE u.id=? AND u.status='ACTIVE'";

const MEMBER_WITH_USER: &str = "SELECT m.*,u.status user_status FROM auth_tenant_membership m JOIN auth_user u ON u.id=m.user_id";
impl Service<'_> {
    pub async fn tenant(&self, id: &str) -> Result<Value> {
        let t = self
            .a
            .s
            .one(&format!("{TENANTS} WHERE t.id=?"), vec![id.into()])
            .await?;
        ensure(!t.is_null(), 404, "NOT_FOUND")?;
        Ok(t)
    }
    pub async fn membership(&self, id: &str, tenant: &str) -> Result<Value> {
        let m = self
            .a
            .s
            .one(
                &format!("{MEMBER_WITH_USER} WHERE m.id=? AND m.tenant_id=?"),
                vec![id.into(), tenant.into()],
            )
            .await?;
        ensure(!m.is_null(), 404, "NOT_FOUND")?;
        Ok(m)
    }
    pub async fn member_context(&self, ctx: &mut Context, id: &str, roles: &[&str]) -> Result<()> {
        let [tenant, member] = <[_; 2]>::try_from(self.a.s.batch_read(vec![
            self.a.s.statement(&format!("{TENANTS} WHERE t.id=?"), vec![id.into()])?,
            self.a.s.statement(
                &format!("SELECT * FROM auth_tenant_membership WHERE user_id=? AND {ACTIVE_MEMBER}"),
                vec![self.user(), id.into()],
            )?,
        ]).await?).map_err(|_| Failure::unavailable())?;
        ctx.tenant = tenant.into_iter().next().unwrap_or_default();
        ctx.member = member.into_iter().next().unwrap_or_default();
        require_member(ctx, roles)?;
        ctx.guards.extend([
            self.tenant_guard(&ctx.tenant, true)?,
            self.member_guard(&ctx.member)?,
        ]);
        Ok(())
    }
    pub fn record_guard(
        &self,
        table: &str,
        r: &Value,
        pending: bool,
    ) -> Result<D1PreparedStatement> {
        self.a.s.guard(
            &format!(
                "EXISTS(SELECT 1 FROM {table} WHERE id=? AND version=?{})",
                if pending {
                    " AND status='PENDING' AND expires_at>?"
                } else {
                    ""
                }
            ),
            {
                let mut v = vec![r["id"].clone(), r["version"].clone()];
                if pending {
                    v.push(now().into());
                }
                v
            },
        )
    }
    pub async fn authorize(&self, action: &Action) -> Result<Context> {
        let mut ctx = Context::new();
        match action.op {
            "tenant.self-create" => {
                ensure(
                    crate::team::creation::policy(&self.a.env)? == "SELF_SERVICE",
                    403,
                    "FORBIDDEN",
                )?;
            }
            "invitation.accept" | "invitation.decline" => {
                self.invitation_context(&mut ctx, &action.id).await?
            }
            "transfer.accept" | "transfer.cancel" => {
                self.transfer_context(&mut ctx, action).await?
            }
            _ => {
                let capability = match action.op {
                    "tenant.update" => Some("team.profile.edit"),
                    "invitation.create" | "invitation.revoke" | "member.remove" => {
                        Some("team.member.invite")
                    }
                    "member.role" => Some("team.role.change"),
                    "transfer.create" => Some("team.owner.transfer"),
                    _ => None,
                };
                if let Some(code) = capability {
                    let policy = load_team(self.a).await?;
                    let Access::Member(roles, _) = policy.access(code)? else {
                        return Err(Failure::unavailable());
                    };
                    self.member_context(&mut ctx, &action.tenant_id, &roles)
                        .await?;
                    ctx.guards.push(team_write_guard(self.a, &policy)?);
                } else {
                    self.member_context(&mut ctx, &action.tenant_id, ALL_ROLES)
                        .await?;
                }
                if action.op == "member.role" || action.op == "member.remove" {
                    ctx.record = self.membership(&action.id, &action.tenant_id).await?;
                    if action.op == "member.role" {
                        ensure(ctx.record["status"] == "ACTIVE", 404, "NOT_FOUND")?;
                        ctx.guards.push(self.member_guard(&ctx.record)?);
                    } else {
                        // An ended target may be read only through a committed retry;
                        // new removals still require ACTIVE in the transition plan.
                        ensure(
                            ctx.member["role"] == "OWNER" || ctx.record["role"] == "MEMBER",
                            403,
                            "FORBIDDEN",
                        )?;
                        // Target guards are part of a new removal plan. A receipt
                        // may already describe its just-completed ACTIVE -> REMOVED.
                    }
                }
                if action.op == "invitation.revoke" {
                    ctx.record = self
                        .a
                        .s
                        .one(
                            "SELECT * FROM auth_tenant_invitation WHERE id=? AND tenant_id=?",
                            vec![action.id.clone().into(), action.tenant_id.clone().into()],
                        )
                        .await?;
                    ensure(!ctx.record.is_null(), 404, "NOT_FOUND")?;
                }
            }
        }
        Ok(ctx)
    }
    async fn change(&self, action: &Action, ctx: &Context, b: &Value) -> Result<Change> {
        match action.op {
            "tenant.create" | "tenant.self-create" => {
                // A self-service request cannot choose another account as owner.
                let owner = if action.op == "tenant.self-create" {
                    self.a
                        .s
                        .one(ACTIVE_OWNER_PROFILE, vec![self.user()])
                        .await?
                } else {
                    ctx.record.clone()
                };
                ensure(!owner.is_null(), 404, "NOT_FOUND")?;
                let id = uuid();
                let member = uuid();
                let n = now();
                let name = name(&b["name"]).map_err(|_| Failure {
                    status: 400,
                    code: "INVALID_REQUEST",
                })?;
                let mut result = json!({"id":id,"name":name,"status":"ACTIVE","version":0,"owner_user_id":owner["id"]});
                let writes=vec![self.a.s.guard("EXISTS(SELECT 1 FROM auth_user WHERE id=? AND status='ACTIVE')",vec![owner["id"].clone()])?,self.a.s.statement("INSERT INTO auth_tenant(id,name,created_at,status,managed_by,managed_at,updated_at) VALUES (?,?,?,'ACTIVE',?,?,?)",vec![id.clone().into(),result["name"].clone(),n.into(),self.user(),n.into(),n.into()])?,self.a.s.statement("INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at) VALUES (?,?,?,'OWNER','ACTIVE',?)",vec![member.clone().into(),id.into(),owner["id"].clone(),n.into()])?];
                result = if action.op == "tenant.self-create" {
                    result["role"] = "OWNER".into();
                    result["membership_id"] = member.into();
                    result["membership_version"] = 0.into();
                    tenant_view(&result)
                } else {
                    result["created_at"] = n.into();
                    result["updated_at"] = n.into();
                    result["member_count"] = 1.into();
                    result["owner_display_name"] = owner["display_name"].clone();
                    result["owner_email"] = owner["email"].clone();
                    platform_view(&result)
                };
                Ok(Change {
                    result,
                    writes,
                    target_user: owner["id"].clone(),
                })
            }
            "tenant.update" | "tenant.disable" | "tenant.enable" => {
                expected(b, &ctx.tenant)?;
                let mut t = ctx.tenant.clone();
                t["version"] = (number(&t, "version") + 1).into();
                let n = now();
                t["updated_at"] = n.into();
                if action.op == "tenant.update" {
                    t["name"] = name(&b["name"])
                        .map_err(|_| Failure {
                            status: 400,
                            code: "INVALID_REQUEST",
                        })?
                        .into();
                } else {
                    let next_status = if action.op == "tenant.disable" {
                        "DISABLED"
                    } else {
                        "ACTIVE"
                    };
                    ensure(t["status"] != next_status, 409, "VERSION_CONFLICT")?;
                    t["status"] = next_status.into();
                }
                let w = vec![self.a.s.statement(
                    "UPDATE auth_tenant SET name=?,status=?,version=version+1,updated_at=? WHERE id=?",
                    vec![
                        t["name"].clone(),
                        t["status"].clone(),
                        n.into(),
                        t["id"].clone(),
                    ],
                )?];
                t["role"] = ctx.member["role"].clone();
                t["membership_id"] = ctx.member["id"].clone();
                t["membership_version"] = ctx.member["version"].clone();
                Ok(Change::new(
                    if action.op == "tenant.update" {
                        tenant_view(&t)
                    } else {
                        platform_view(&t)
                    },
                    w,
                ))
            }
            "tenant.platform-transfer-owner" => self.platform_transfer_owner(ctx, b),
            "member.role" => {
                expected(b, &ctx.record)?;
                ensure(
                    ctx.record["role"] != "OWNER",
                    409,
                    "OWNER_TRANSFER_REQUIRED",
                )?;
                let mut m = ctx.record.clone();
                m["role"] = b["role"].clone();
                m["version"] = (number(&m, "version") + 1).into();
                Ok(Change {
                    result: member_view(&m),
                    target_user: m["user_id"].clone(),
                    writes: vec![self.a.s.statement(
                        "UPDATE auth_tenant_membership SET role=?,version=version+1 WHERE id=?",
                        vec![m["role"].clone(), m["id"].clone()],
                    )?],
                })
            }
            "member.leave" | "member.remove" => {
                let plan = crate::team::membership::prepare_exit(self, action, ctx, b)?;
                let mut writes = plan.guards;
                writes.extend(plan.writes);
                Ok(Change {
                    target_user: plan.membership["userId"].clone(),
                    result: plan.membership,
                    writes,
                })
            }
            op if op.starts_with("invitation.") => self.invitation_change(action, ctx, b).await,
            op if op.starts_with("transfer.") => self.transfer_change(action, ctx, b).await,
            _ => Err(Failure {
                status: 501,
                code: "UNIFIED_ACCOUNT_NOT_IMPLEMENTED",
            }),
        }
    }
}
fn action(path: &str, method: Method) -> Result<Action> {
    let p: Vec<_> = path.trim_start_matches('/').split('/').collect();
    let mut tenant = String::new();
    let mut id = String::new();
    let (op, schema) = match (&p[2..], method) {
        (["tenant-creation-policy"], Method::Get) => ("tenant.creation-policy", None),
        (["tenants"], Method::Post) => ("tenant.self-create", Some("SelfTenantCreateRequest")),
        (["tenants"], Method::Get) => ("tenant.list", None),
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
        (["tenants", t], Method::Get) => {
            tenant = t.to_string();
            ("tenant.get", None)
        }
        (["tenants", t], Method::Patch) => {
            tenant = t.to_string();
            ("tenant.update", Some("TenantUpdateRequest"))
        }
        (["tenants", t, "members"], Method::Get) => {
            tenant = t.to_string();
            ("member.list", None)
        }
        (["tenants", t, "members", m, "role"], Method::Patch) => {
            tenant = t.to_string();
            id = m.to_string();
            ("member.role", Some("RoleUpdateRequest"))
        }
        (["tenants", t, "members", m, "remove"], Method::Post) => {
            tenant = t.to_string();
            id = m.to_string();
            ("member.remove", Some("ExpectedVersionRequest"))
        }
        (["tenants", t, "leave"], Method::Post) => {
            tenant = t.to_string();
            ("member.leave", Some("ExpectedVersionRequest"))
        }
        (["tenants", t, "invitations"], Method::Post) => {
            tenant = t.to_string();
            ("invitation.create", Some("InvitationCreateRequest"))
        }
        (["tenants", t, "invitations"], Method::Get) => {
            tenant = t.to_string();
            ("invitation.list-tenant", None)
        }
        (["tenants", t, "invitations", i, "revoke"], Method::Post) => {
            tenant = t.to_string();
            id = i.to_string();
            ("invitation.revoke", Some("ExpectedVersionRequest"))
        }
        (["invitations"], Method::Get) => ("invitation.list-mine", None),
        (["invitations", i, op @ ("accept" | "decline")], Method::Post) => {
            id = i.to_string();
            (
                if *op == "accept" {
                    "invitation.accept"
                } else {
                    "invitation.decline"
                },
                Some("ExpectedVersionRequest"),
            )
        }
        (["tenants", t, "ownership-transfers"], Method::Post) => {
            tenant = t.to_string();
            ("transfer.create", Some("TransferCreateRequest"))
        }
        (["ownership-transfers"], Method::Get) => ("transfer.list", None),
        (["ownership-transfers", i, op @ ("accept" | "cancel")], Method::Post) => {
            id = i.to_string();
            (
                if *op == "accept" {
                    "transfer.accept"
                } else {
                    "transfer.cancel"
                },
                Some("ExpectedVersionRequest"),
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
        "tenant.creation-policy" => {
            login_sessions::active(a).await?;
            return Ok(json!({"mode":creation::policy(&a.env)?}));
        }
        "tenant.get" => (
            Access::Member(["OWNER", "ADMIN", "MEMBER"], false),
            Some(Lookup {
                sql: format!("{TENANTS} WHERE t.id=?"),
                id: action.tenant_id.clone(),

            }),
            Read::Detail(|ctx| {
                let mut t = ctx.record.clone();
                t["role"] = ctx.member["role"].clone();
                t["membership_id"] = ctx.member["id"].clone();
                t["membership_version"] = ctx.member["version"].clone();
                Ok(tenant_view(&t))
            }),
        ),
        "tenant.platform-get" => (
            Access::Permission("TENANT_READ"),
            Some(Lookup {
                sql: format!("{PLATFORM_TENANTS} WHERE t.id=?"),
                id: action.tenant_id.clone(),

            }),
            Read::Detail(|ctx| Ok(platform_view(&ctx.record))),
        ),
        "tenant.list" => (
            Access::Session,
            None,
            Read::page(
                format!("SELECT m.tenant_id id,t.name,t.status,t.version,m.id membership_id,m.version membership_version,m.role
                         FROM auth_tenant t
                         JOIN auth_tenant_membership m ON m.tenant_id=t.id
                         WHERE m.user_id={ACTOR} AND m.status='ACTIVE'"),
                vec![],
                |row| Ok(tenant_view(row)),
            ),
        ),
        op @ ("member.list" | "member.platform-list") => (
            if op == "member.platform-list" { Access::Permission("TENANT_READ") } else { team_access(a, "team.member.read").await? },
            (op == "member.platform-list").then(|| Lookup {
                sql: "SELECT id FROM auth_tenant WHERE id=?".into(),
                id: action.tenant_id.clone(),

            }),
            Read::page(
                DIRECTORY_MEMBERS,
                vec![action.tenant_id.clone().into()],
                |row| Ok(directory_member_view(row)),
            ),
        ),
        "invitation.list-tenant" => (team_access(a, "team.member.invite").await?, None, invitations::list(action)),
        "invitation.list-mine" => (Access::Session, None, invitations::list(action)),
        "transfer.list" => (Access::Session, None, transfers::list()),
        _ => unreachable!("only managed tenant reads reach this owner"),
    };
    protocol::read(a, action, access, lookup, Ok(plan)).await
}

pub(crate) fn matches(path: &str) -> bool {
    [
        "/api/v1/tenant-creation-policy",
        "/api/v1/tenants",
        "/api/v1/platform/tenants",
        "/api/v1/invitations",
        "/api/v1/ownership-transfers",
    ]
    .iter()
    .any(|prefix| {
        path.strip_prefix(prefix)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
}

async fn platform_snapshot<'a>(
    a: &'a Auth,
    runner: &protocol::MutationRunner<'a>,
    action: &Action,
    body: &Value,
) -> Result<(platform_write::Snapshot<'a>, Context)> {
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
    let mut snap = platform_write::load(
        a,
        runner,
        action,
        if create {
            "TENANT_CREATE"
        } else {
            "TENANT_STATUS"
        },
        reads,
    )
    .await?;
    snap.authorize(action, body).await?;
    let mut ctx = Context::new();
    ctx.guards
        .push(snap.service.permission_guard(&snap.permission)?);
    if !create {
        ctx.tenant = protocol::first(&mut snap.rows)?;
        ensure(!ctx.tenant.is_null(), 404, "NOT_FOUND")?;
        ctx.guards
            .push(snap.service.tenant_guard(&ctx.tenant, false)?);
    }
    if create || action.op == "tenant.platform-transfer-owner" {
        ctx.record = protocol::first(&mut snap.rows)?;
        if !create {
            ctx.to = protocol::first(&mut snap.rows)?;
        }
    }
    Ok((snap, ctx))
}

async fn platform_mutation(a: &Auth, action: &Action, b: &Value) -> Result<Value> {
    let runner = protocol::MutationRunner::new(a)?;
    let (snap, mut ctx) = platform_snapshot(a, &runner, action, b).await?;
    if let Some(mut response) = protocol::MutationRunner::replay_data(&snap.receipt, b)? {
        return Ok(response["data"].take());
    }
    let service = &snap.service;
    let started = now();
    let replayed = std::cell::Cell::new(false);
    let result = runner
        .run(
            async {
                let change = service.change(action, &ctx, b).await?;
                let event = audit(service, action, &ctx, b, &change)?;
                let mut writes = protocol::base(service)?;
                writes.append(&mut ctx.guards);
                writes.push(platform_write::charge(service, "platform:write")?);
                writes.extend(change.writes);
                let receipt = protocol::receipt(service, action, b, &runner.key, &change.result)?;
                Ok(protocol::PreparedMutation {
                    result: change.result,
                    writes,
                    audit: event,
                    receipt,
                })
            },
            async || {
                let (current, _) = platform_snapshot(a, &runner, action, b).await?;
                let reply = protocol::MutationRunner::replay_data(&current.receipt, b)?;
                replayed.set(reply.is_some());
                Ok(reply.map(|mut data| data["data"].take()))
            },
            "VERSION_CONFLICT",
        )
        .await;
    if !replayed.get() {
        let metric = match action.op {
            "tenant.create" => "created",
            "tenant.platform-transfer-owner" => "transfer_accepted",
            _ => "status_changed",
        };
        crate::core::telemetry::outcome(
            a,
            "auth.tenant.event",
            started,
            &result,
            [("action", json!(metric))],
        );
    }
    result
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
    if path.starts_with("/api/v1/platform/tenants") {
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
    if path.starts_with("/api/v1/platform/tenants") {
        return platform_mutation(a, &action, &b).await;
    }
    let runner = protocol::MutationRunner::new(a)?;
    let (service, receipt, _) = runner.load(action.op, &action.path, false, vec![]).await?;
    let leave = action.op == "member.leave";
    if leave {
        let replay = protocol::MutationRunner::replay_data(&receipt, &b)?
            .map(|mut data| data["data"].take());
        if let Some(result) = membership::verify_leave_receipt(&service, &action, replay).await? {
            return Ok(result);
        }
    }
    let ctx = match service.authorize(&action).await {
        Ok(ctx) => ctx,
        Err(failure) if leave && failure.status == 404 => {
            return membership::replay_leave(&service, &action, &b, &runner.key)
                .await?
                .ok_or(failure);
        }
        Err(failure) => return Err(failure),
    };
    if !leave
        && let Some(result) =
            protocol::MutationRunner::replay_data(&receipt, &b)?.map(|mut data| data["data"].take())
    {
        let mut guards = protocol::base(&service)?;
        guards.extend(ctx.guards);
        a.s.batch(guards, "VERSION_CONFLICT").await?;
        return Ok(result);
    }
    let replayed = std::cell::Cell::new(false);
    let started = now();
    let result = runner
        .run(
            async {
                let change = service.change(&action, &ctx, &b).await?;
                let management_event = audit(&service, &action, &ctx, &b, &change)?;
                let mut writes = protocol::base(&service)?;
                writes.extend(ctx.guards);
                writes.extend(change.writes);
                let receipt =
                    protocol::receipt(&service, &action, &b, &runner.key, &change.result)?;
                Ok(protocol::PreparedMutation {
                    result: change.result,
                    writes,
                    audit: management_event,
                    receipt,
                })
            },
            async || {
                replayed.set(true);
                let (s, c) = login_sessions::active(a).await?;
                let service = Service { a, s, c };
                if leave {
                    return crate::team::membership::replay_leave(
                        &service,
                        &action,
                        &b,
                        &runner.key,
                    )
                    .await;
                }
                let ctx = service.authorize(&action).await?;
                if let Some(result) = protocol::replay(&service, &action, &b, &runner.key).await? {
                    let mut guards = protocol::base(&service)?;
                    guards.extend(ctx.guards);
                    a.s.batch(guards, "VERSION_CONFLICT").await?;
                    Ok(Some(result))
                } else {
                    Ok(None)
                }
            },
            "VERSION_CONFLICT",
        )
        .await;
    if action.op == "invitation.create"
        && !replayed.get()
        && service.c["delivery_mode"] == "LIVE"
        && let Ok(invitation) = &result
    {
        service
            .notify_invitation(&text(&b["target"], "kind"), invitation)
            .await;
    }
    let metric_action = match action.op {
        "tenant.create" | "tenant.self-create" => "created",
        "invitation.create" => "invitation_created",
        "invitation.accept" => "invitation_accepted",
        "transfer.accept" | "tenant.platform-transfer-owner" => "transfer_accepted",
        "tenant.disable" | "tenant.enable" => "status_changed",
        _ => return result,
    };
    if !replayed.get() || result.is_err() {
        crate::core::telemetry::outcome(
            a,
            "auth.tenant.event",
            started,
            &result,
            [("action", json!(metric_action))],
        );
    }
    result
}
