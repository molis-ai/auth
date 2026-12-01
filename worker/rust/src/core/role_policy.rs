//! Auth-owned role policy snapshots and isolate cache.
use std::{cell::RefCell, collections::HashMap, rc::Rc};

use serde_json::Value;

use super::http::{Failure, Result, ensure, now, stored_json};
use model::{Definition, Grants, Role, definitions};

pub(crate) const TEAM: &str = "team-management";
pub(crate) const WORK: &str = "molis-work";
const CACHE_TTL: i64 = 30_000;

pub(crate) mod model {
    include!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../contracts/unified-account/role-policy.rs"
    ));
}
impl Role {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "OWNER",
            Self::Admin => "ADMIN",
            Self::Member => "MEMBER",
            Self::Personal => "SELF",
        }
    }
}

pub(crate) struct Published {
    pub(crate) version: i64,
    pub(crate) grants: Grants,
    pub(crate) metadata: Value,
}

impl Published {
    pub(crate) fn from_row(scope: &Definition, row: &Value) -> Result<Self> {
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

pub(crate) fn snapshot(id: &'static str) -> Option<Rc<Published>> {
    CACHE.with_borrow(|cache| {
        cache
            .get(id)
            .filter(|entry| now() < entry.expires)
            .map(|entry| Rc::clone(&entry.policy))
    })
}

pub(crate) fn insert(id: &'static str, policy: Rc<Published>) -> Rc<Published> {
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

pub(crate) fn prime(rows: &[Value]) -> Result<()> {
    // Validate the entire read before replacing any cached scope.
    let snapshots = definitions()
        .iter()
        .map(|scope| {
            let id = match scope.scope_id.as_str() {
                TEAM => TEAM,
                model::SUBSCRIPTION => model::SUBSCRIPTION,
                WORK => WORK,
                _ => return Err(Failure::unavailable()),
            };
            let row = rows
                .iter()
                .find(|row| row["scope_id"] == id)
                .unwrap_or(&Value::Null);
            Ok((id, Rc::new(Published::from_row(scope, row)?)))
        })
        .collect::<Result<Vec<_>>>()?;
    for (id, policy) in snapshots {
        insert(id, policy);
    }
    Ok(())
}
