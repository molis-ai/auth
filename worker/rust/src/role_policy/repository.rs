use std::{cell::RefCell, collections::HashMap, rc::Rc};

use serde_json::{Value, json};
use worker::D1PreparedStatement;

use super::model::{Definition, Grant, Grants, ROLES, Role, definition, grant};
use crate::{
    auth::management_access::Access,
    core::{
        http::{Failure, Result, ensure, now, stored_json},
        identity::Auth,
    },
};

pub(super) const TEAM: &str = "team-management";

impl Role {
    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "OWNER",
            Self::Admin => "ADMIN",
            Self::Member => "MEMBER",
            Self::Personal => "SELF",
        }
    }
}

const CACHE_TTL: i64 = 30_000;
pub(super) const SELECT: &str =
    "SELECT p.*,u.display_name updated_by_name FROM auth_role_permission_policy p
     LEFT JOIN auth_user u ON u.id=p.updated_by";

pub(super) struct Published {
    pub(super) version: i64,
    pub(super) grants: Grants,
    pub(super) metadata: Value,
}

impl Published {
    pub(super) fn from_row(scope: &Definition, row: &Value) -> Result<Self> {
        let mut grants = scope.default_grants();
        if row.is_null() {
            return Ok(Self {
                version: 0,
                grants,
                metadata: Value::Null,
            });
        }
        let version = row["policy_version"]
            .as_i64()
            .filter(|&version| version > 0)
            .ok_or_else(Failure::unavailable)?;
        ensure(row["schema_version"] == 1, 503, "AUTH_UNAVAILABLE")?;
        // A release can add or retire capabilities. Only missing capabilities
        // get defaults. A malformed known capability is rejected as a unit.
        let saved: serde_json::Map<String, Value> = stored_json(row, "grants_json")?;
        for (code, role_grants) in &mut grants {
            if let Some(value) = saved.get(code) {
                *role_grants =
                    serde_json::from_value(value.clone()).map_err(|_| Failure::unavailable())?;
            }
        }
        ensure(scope.valid(&grants), 503, "AUTH_UNAVAILABLE")?;
        Ok(Self {
            version,
            grants,
            metadata: row.clone(),
        })
    }
}

struct CacheEntry {
    policy: Rc<Published>,
    expires: i64,
}

thread_local! {
    static CACHE: RefCell<HashMap<&'static str, CacheEntry>> = RefCell::default();
}

// Copy the published snapshot out of the isolate cache before any await.
pub(crate) fn cached(id: &'static str) -> Option<i64> {
    snapshot(id).map(|item| item.version)
}

fn snapshot(id: &'static str) -> Option<Rc<Published>> {
    CACHE.with_borrow(|cache| {
        cache
            .get(id)
            .filter(|entry| now() < entry.expires)
            .map(|entry| Rc::clone(&entry.policy))
    })
}

pub(super) fn insert(id: &'static str, policy: Rc<Published>) -> Rc<Published> {
    CACHE.with_borrow_mut(|cache| {
        if let Some(current) = cache.get(id)
            && (current.policy.version > policy.version
                || (current.policy.version == policy.version && now() < current.expires))
        {
            return Rc::clone(&current.policy);
        }
        cache.insert(
            id,
            CacheEntry {
                policy: Rc::clone(&policy),
                expires: now() + CACHE_TTL,
            },
        );
        policy
    })
}

pub(crate) fn select_scope(a: &Auth, id: &str) -> Result<D1PreparedStatement> {
    a.s.statement(
        "SELECT scope_id,schema_version,policy_version,grants_json,updated_by,updated_at
         FROM auth_role_permission_policy WHERE scope_id=?",
        vec![id.into()],
    )
}

pub(crate) fn remember(id: &'static str, row: &Value) -> Result<i64> {
    let scope = definition(id).ok_or_else(Failure::unavailable)?;
    let policy = Rc::new(Published::from_row(scope, row)?);
    Ok(insert(id, policy).version)
}

pub(crate) struct TeamPolicy(Rc<Published>);

pub(crate) async fn load_team(a: &Auth) -> Result<TeamPolicy> {
    if let Some(policy) = snapshot(TEAM) {
        return Ok(TeamPolicy(policy));
    }
    let row = a.s.first(select_scope(a, TEAM)?).await?;
    let scope = definition(TEAM).ok_or_else(Failure::unavailable)?;
    let policy = Rc::new(Published::from_row(scope, &row)?);
    Ok(TeamPolicy(insert(TEAM, policy)))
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
