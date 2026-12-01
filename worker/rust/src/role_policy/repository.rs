use std::rc::Rc;

use serde_json::json;
use worker::D1PreparedStatement;

use crate::{
    auth::management_access::Access,
    core::{
        http::{Failure, Result},
        identity::Auth,
        role_policy::{
            Published, TEAM, WORK,
            model::{Grant, ROLES, SUBSCRIPTION, definition, grant},
            prime, snapshot,
        },
    },
};

pub(super) const SELECT: &str =
    "SELECT p.*,u.display_name updated_by_name FROM auth_role_permission_policy p
     LEFT JOIN auth_user u ON u.id=p.updated_by";

pub(crate) fn select_all(a: &Auth) -> Result<D1PreparedStatement> {
    a.s.statement(
        "SELECT scope_id,schema_version,policy_version,grants_json
         FROM auth_role_permission_policy WHERE scope_id IN (?,?,?)",
        vec![TEAM.into(), SUBSCRIPTION.into(), WORK.into()],
    )
}

pub(crate) fn select_scope(a: &Auth, id: &str) -> Result<D1PreparedStatement> {
    a.s.statement(
        "SELECT scope_id,schema_version,policy_version,grants_json,updated_by,updated_at
         FROM auth_role_permission_policy WHERE scope_id=?",
        vec![id.into()],
    )
}

pub(crate) struct TeamPolicy(Rc<Published>);

pub(crate) async fn load_team(a: &Auth) -> Result<TeamPolicy> {
    if let Some(policy) = snapshot(TEAM) {
        return Ok(TeamPolicy(policy));
    }
    prime(
        &a.s.batch_read(vec![select_all(a)?])
            .await?
            .pop()
            .ok_or_else(Failure::unavailable)?,
    )?;
    snapshot(TEAM)
        .map(TeamPolicy)
        .ok_or_else(Failure::unavailable)
}

impl TeamPolicy {
    pub(crate) fn access(&self, code: &str) -> Result<Access> {
        let capability = definition(TEAM)
            .and_then(|scope| scope.capability(code))
            .ok_or_else(Failure::unavailable)?;
        let roles = [ROLES[0], ROLES[1], ROLES[2]].map(|role| {
            if grant(&self.0.grants, role, code) == Grant::All {
                role.as_str()
            } else {
                ""
            }
        });
        Ok(Access::Member(roles, capability.allow_disabled))
    }
}

pub(crate) async fn team_access(a: &Auth, code: &str) -> Result<Access> {
    load_team(a).await?.access(code)
}

pub(super) fn version_guard(a: &Auth, scope: &str, version: i64) -> Result<D1PreparedStatement> {
    a.s.guard(
        "COALESCE((SELECT policy_version FROM auth_role_permission_policy WHERE scope_id=?), 0)=?",
        vec![scope.into(), json!(version)],
    )
}

pub(crate) fn team_write_guard(a: &Auth, policy: &TeamPolicy) -> Result<D1PreparedStatement> {
    version_guard(a, TEAM, policy.0.version)
}
