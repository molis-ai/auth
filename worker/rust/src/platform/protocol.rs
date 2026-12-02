//! The credential, current authority, receipt, rate limit and domain data are
//! read in one snapshot. Only successful or audited writes consume a write slot.
use crate::{
    audit,
    auth::{
        login_sessions,
        management_access::{self, Action, MutationRunner, Service},
    },
    core::{http::*, identity::Auth},
};
use serde_json::Value;
use worker::D1PreparedStatement;

const WINDOW_MS: i64 = 60_000;
pub(crate) const LIMIT: i64 = 60;

pub(crate) struct Snapshot<'a> {
    pub service: Service<'a>,
    pub permission: Value,
    pub receipt: Value,
    pub rows: std::vec::IntoIter<Vec<Value>>,
}

pub(crate) async fn load<'a>(
    a: &'a Auth,
    runner: &MutationRunner<'a>,
    action: &Action,
    capability: &str,
    domain: Vec<D1PreparedStatement>,
) -> Result<Snapshot<'a>> {
    let digest = login_sessions::token_digest(login_sessions::bearer(&a.header("Authorization")))?;
    let actor = login_sessions::ACCESS_USER_ID;
    let fence = a.s.read_fence()?;
    let fenced = fence.is_some();
    let mut reads: Vec<_> = fence.into_iter().collect();
    reads.push(a.s.statement(&format!("SELECT p.*,u.display_name FROM auth_platform_permission p JOIN auth_user u ON u.id=p.user_id WHERE p.user_id={actor} AND p.permission=? AND p.status='ACTIVE'"), vec![digest.clone().into(), capability.into()])?);
    reads.push(rate_read(a, &digest, "platform:write")?);
    reads.extend(domain);
    let (service, receipt, rows) = runner.load(action.op, &action.path, false, reads).await?;
    let mut rows = rows.into_iter();
    if fenced {
        ensure(
            !management_access::first(&mut rows)?.is_null(),
            409,
            "VERSION_CONFLICT",
        )?;
    }
    let permission = management_access::first(&mut rows)?;
    check_rate(a, &management_access::first(&mut rows)?)?;
    Ok(Snapshot {
        service,
        permission,
        receipt,
        rows,
    })
}

pub(crate) fn rate_read(a: &Auth, digest: &str, kind: &str) -> Result<D1PreparedStatement> {
    a.s.statement(&format!("SELECT hits,expires_at FROM auth_rate_bucket WHERE bucket_hash=?2||':'||{} AND expires_at>?3", login_sessions::ACCESS_USER_ID),
        vec![digest.into(),kind.into(),now().into()])
}

pub(crate) fn check_rate(a: &Auth, row: &Value) -> Result<()> {
    if number(row, "hits") >= LIMIT {
        a.retry_after_at.set(row["expires_at"].as_i64());
        return Err(Failure {
            status: 429,
            code: "RATE_LIMITED",
        });
    }
    Ok(())
}

pub(crate) fn charge(service: &Service<'_>, kind: &str) -> Result<D1PreparedStatement> {
    let n = now();
    // Returning zero trips the existing positive-hits CHECK and rolls back the
    // entire transaction if a concurrent request took the last slot.
    service.a.s.statement("INSERT INTO auth_rate_bucket(bucket_hash,hits,expires_at) VALUES (?,1,?)
        ON CONFLICT(bucket_hash) DO UPDATE SET hits=CASE WHEN expires_at<=? THEN 1 WHEN hits<? THEN hits+1 ELSE 0 END,
        expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END",
        vec![format!("{kind}:{}",text(&service.s,"user_id")).into(),(n+WINDOW_MS).into(),n.into(),LIMIT.into(),n.into()])
}

impl Snapshot<'_> {
    pub async fn authorize(&self, action: &Action, body: &Value) -> Result<()> {
        if self.permission.is_null() {
            return Err(self
                .denial(
                    action,
                    body,
                    Failure {
                        status: 403,
                        code: "FORBIDDEN",
                    },
                )
                .await);
        }
        Ok(())
    }
    pub async fn denial(&self, action: &Action, body: &Value, error: Failure) -> Failure {
        if error.code != "FORBIDDEN" && error.code != "ROLE_POLICY_UNSAFE" {
            return error;
        }
        let result: Result<()> = async {
            let mut writes = management_access::base(&self.service)?;
            writes.push(charge(&self.service, "platform:write")?);
            writes.push(audit::denied(&self.service, action, body, error.code)?);
            self.service.a.s.batch(writes, "VERSION_CONFLICT").await
        }
        .await;
        result.err().unwrap_or(error)
    }
}
