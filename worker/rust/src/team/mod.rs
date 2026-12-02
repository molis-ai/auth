//! AUTH-07 self-service teams and membership roles.

pub(crate) mod creation;
pub(crate) mod invitations;
pub(crate) mod membership;
pub(crate) mod transfers;

use crate::auth::management_access::{
    self as protocol, ACTIVE_MEMBER, ACTOR, ALL_ROLES, Access, Action, Change, Lookup, Read,
    Service, expected, require_member_with_status,
};
use crate::role_policy::{load_team, team_access, team_write_guard};
use crate::{auth::login_sessions, core::http::*, core::identity::Auth};
use serde_json::{Value, json};
use worker::{D1PreparedStatement, Method};
#[derive(Default)]
pub(crate) struct TeamMutationContext {
    tenant: Value,
    member: Value,
    record: Value,
    from: Value,
    to: Value,
    guards: Vec<D1PreparedStatement>,
}
pub(crate) fn member_view(m: &Value) -> Value {
    json!({"membershipId":m["id"],"tenantId":m["tenant_id"],"userId":m["user_id"],"role":m["role"],"status":m["status"],"version":m["version"]})
}
pub(crate) fn directory_member_view(m: &Value) -> Value {
    let mut result = member_view(m);
    result["displayName"] = m["display_name"].clone();
    result["email"] = m["email"].clone();
    result
}
pub(crate) fn tenant_view(t: &Value) -> Value {
    json!({"tenantId":t["id"],"name":t["name"],"status":t["status"],"myRole":t["role"],"membershipId":t["membership_id"],"membershipVersion":t["membership_version"],"version":t["version"]})
}
fn audit(
    service: &Service<'_>,
    action: &Action,
    ctx: &TeamMutationContext,
    body: &Value,
    change: &Change,
) -> Result<D1PreparedStatement> {
    use crate::audit::{diff, success};
    let mut after = change.result.clone();
    let (kind, key, before, fields): (_, _, _, &[_]) = match action.op {
        "tenant.self-create" => {
            after["ownerUserId"] = change.target_user.clone();
            (
                "TENANT",
                "tenantId",
                Value::Null,
                &["name", "ownerUserId", "status"],
            )
        }
        "tenant.update" => ("TENANT", "tenantId", tenant_view(&ctx.tenant), &["name"]),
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
pub(crate) const DIRECTORY_MEMBERS:&str="SELECT m.*,u.display_name,(SELECT e.canonical_email FROM auth_user_email e
                 WHERE e.user_id=m.user_id AND e.verified_at IS NOT NULL ORDER BY e.created_at,e.id LIMIT 1) email
                 FROM auth_tenant_membership m JOIN auth_user u ON u.id=m.user_id
                 WHERE m.tenant_id=? AND m.status='ACTIVE'";
pub(crate) const ACTIVE_OWNER_PROFILE: &str = "SELECT u.id,u.display_name,
    (SELECT canonical_email FROM auth_user_email e WHERE e.user_id=u.id AND e.verified_at IS NOT NULL
     ORDER BY e.created_at,e.id LIMIT 1) email
    FROM auth_user u WHERE u.id=? AND u.status='ACTIVE'";

const MEMBER_WITH_USER: &str = "SELECT m.*,u.status user_status FROM auth_tenant_membership m JOIN auth_user u ON u.id=m.user_id";
pub(crate) fn updated_tenant(before: &Value, b: &Value) -> Result<Value> {
    expected(b, before)?;
    let mut row = before.clone();
    row["version"] = (number(before, "version") + 1).into();
    row["updated_at"] = now().into();
    Ok(row)
}
pub(crate) fn update_tenant(s: &Service, t: &Value) -> Result<D1PreparedStatement> {
    s.a.s.statement(
        "UPDATE auth_tenant SET name=?,status=?,version=version+1,updated_at=? WHERE id=?",
        vec![
            t["name"].clone(),
            t["status"].clone(),
            t["updated_at"].clone(),
            t["id"].clone(),
        ],
    )
}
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
    pub async fn member_context(
        &self,
        ctx: &mut TeamMutationContext,
        id: &str,
        roles: &[&str],
    ) -> Result<()> {
        let [tenant, member] = <[_; 2]>::try_from(self.a.s.batch_read(vec![
            self.a.s.statement(&format!("{TENANTS} WHERE t.id=?"), vec![id.into()])?,
            self.a.s.statement(
                &format!("SELECT * FROM auth_tenant_membership WHERE user_id=? AND {ACTIVE_MEMBER}"),
                vec![self.user(), id.into()],
            )?,
        ]).await?).map_err(|_| Failure::unavailable())?;
        ctx.tenant = tenant.into_iter().next().unwrap_or_default();
        ctx.member = member.into_iter().next().unwrap_or_default();
        require_member_with_status(&ctx.tenant, &ctx.member, roles, false)?;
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
    pub async fn authorize(&self, action: &Action) -> Result<TeamMutationContext> {
        let mut ctx = TeamMutationContext::default();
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
    async fn change(
        &self,
        action: &Action,
        ctx: &TeamMutationContext,
        b: &Value,
    ) -> Result<Change> {
        match action.op {
            "tenant.self-create" => {
                let owner = self
                    .a
                    .s
                    .one(ACTIVE_OWNER_PROFILE, vec![self.user()])
                    .await?;
                let mut change = creation::create(self, b, &owner)?;
                change.result = tenant_view(&change.result);
                Ok(change)
            }
            "tenant.update" => {
                let mut t = updated_tenant(&ctx.tenant, b)?;
                t["name"] = name(&b["name"])
                    .map_err(|_| Failure {
                        status: 400,
                        code: "INVALID_REQUEST",
                    })?
                    .into();
                let w = vec![update_tenant(self, &t)?];
                t["role"] = ctx.member["role"].clone();
                t["membership_id"] = ctx.member["id"].clone();
                t["membership_version"] = ctx.member["version"].clone();
                Ok(Change::new(tenant_view(&t), w))
            }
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
async fn read(a: &Auth, action: &Action) -> Result<Value> {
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
"member.list"=>(team_access(a,"team.member.read").await?,None,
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
        "/api/v1/invitations",
        "/api/v1/ownership-transfers",
    ]
    .iter()
    .any(|prefix| {
        path.strip_prefix(prefix)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
}

pub async fn route(a: &Auth, path: &str, method: Method, b: Value) -> Result<Value> {
    let action = match action(path, method) {
        Ok(action) => action,
        Err(error) => {
            login_sessions::active(a).await?;
            return Err(error);
        }
    };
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
        "tenant.self-create" => "created",
        "invitation.create" => "invitation_created",
        "invitation.accept" => "invitation_accepted",
        "transfer.accept" => "transfer_accepted",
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
