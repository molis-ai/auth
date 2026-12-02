//! AUTH-10 membership transitions commit atomically with transfer cancellation and revision bumps.
use super::TeamMutationContext;
use crate::{
    auth::management_access as protocol,
    auth::management_access::{Action, Service, expected},
    core::http::*,
    team::member_view,
};
use serde_json::Value;
use worker::D1PreparedStatement;
pub(crate) struct ExitPlan {
    pub membership: Value,
    pub guards: Vec<D1PreparedStatement>,
    pub writes: Vec<D1PreparedStatement>,
}
pub(crate) fn prepare_exit(
    s: &Service,
    action: &Action,
    ctx: &TeamMutationContext,
    b: &Value,
) -> Result<ExitPlan> {
    let m = if action.op == "member.leave" {
        &ctx.member
    } else {
        &ctx.record
    };
    expected(b, m)?;
    ensure(m["status"] == "ACTIVE", 409, "VERSION_CONFLICT")?;
    ensure(m["role"] != "OWNER", 409, "OWNER_TRANSFER_REQUIRED")?;
    ensure(
        action.op == "member.leave" || ctx.member["role"] == "OWNER" || m["role"] == "MEMBER",
        403,
        "FORBIDDEN",
    )?;
    let mut ended = m.clone();
    ended["status"] = if action.op == "member.leave" {
        "LEFT"
    } else {
        "REMOVED"
    }
    .into();
    ended["version"] = (number(m, "version") + 1).into();
    let n = now();
    let writes = vec![
        s.a.s.statement(
            "UPDATE auth_tenant_membership SET status=?,ended_at=?,version=version+1 WHERE id=?",
            vec![ended["status"].clone(), n.into(), m["id"].clone()],
        )?,
        s.a.s.statement(
            "UPDATE auth_ownership_transfer SET status='CANCELLED',resolved_at=?,version=version+1 WHERE tenant_id=? AND status='PENDING' AND (from_membership_id=? OR to_membership_id=?)",
            vec![n.into(), m["tenant_id"].clone(), m["id"].clone(), m["id"].clone()],
        )?,
        s.a.s.statement(
            "UPDATE auth_tenant SET version=version+1,updated_at=? WHERE id=?",
            vec![n.into(), m["tenant_id"].clone()],
        )?,
    ];
    Ok(ExitPlan {
        membership: member_view(&ended),
        guards: vec![
            s.tenant_guard(&ctx.tenant, true)?,
            s.member_guard(&ctx.member)?,
            s.member_guard(m)?,
        ],
        writes,
    })
}

/// The only post-exit exception is reading the caller's already committed leave
/// receipt. It grants no tenant access and never applies to a new membership.
pub(crate) async fn replay_leave(
    s: &Service<'_>,
    action: &Action,
    b: &Value,
    key: &str,
) -> Result<Option<Value>> {
    let result = protocol::replay(s, action, b, key).await?;
    verify_leave_receipt(s, action, result).await
}
pub(crate) async fn verify_leave_receipt(
    s: &Service<'_>,
    action: &Action,
    result: Option<Value>,
) -> Result<Option<Value>> {
    let Some(result) = result else {
        return Ok(None);
    };
    ensure(
        result["userId"] == s.user()
            && result["tenantId"] == action.tenant_id
            && result["status"] == "LEFT",
        403,
        "FORBIDDEN",
    )?;
    let tenant = s.tenant(&action.tenant_id).await?;
    ensure(tenant["status"] == "ACTIVE", 403, "TENANT_DISABLED")?;
    let mut w = protocol::base(s)?;
    w.push(s.tenant_guard(&tenant, true)?);
    w.push(s.a.s.guard("EXISTS(SELECT 1 FROM auth_tenant_membership WHERE id=? AND user_id=? AND tenant_id=? AND status='LEFT' AND version=?)",vec![result["membershipId"].clone(),s.user(),tenant["id"].clone(),result["version"].clone()])?);
    s.a.s.batch(w, "VERSION_CONFLICT").await?;
    Ok(Some(result))
}
