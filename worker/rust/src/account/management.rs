//! AUTH-06 account views and atomic, proof-bound mutations.
use crate::{
    auth::login_sessions as sessions,
    auth::management_access::{MutationRunner, PreparedMutation},
    auth::registration,
    auth::sensitive_transactions as sensitive,
    core::http::*,
    core::identity::Auth,
    core::security::*,
};
use serde_json::{Value, json};
use worker::{D1PreparedStatement, Method};
type Writes = Vec<D1PreparedStatement>;
pub(crate) const USER_VIEW: &str = "SELECT u.display_name,u.avatar_data,u.account_version,
    COALESCE(
        (SELECT canonical_email FROM auth_user_email WHERE user_id=u.id AND verified_at IS NOT NULL ORDER BY created_at,id LIMIT 1),
        (SELECT p.email FROM auth_external_identity x JOIN auth_external_profile p ON p.issuer=x.issuer AND p.subject=x.subject WHERE x.user_id=u.id AND p.email IS NOT NULL ORDER BY x.created_at,x.id LIMIT 1)
    ) AS email FROM auth_user u WHERE u.id=";
const PASSWORD: &str = "SELECT user_id FROM auth_local_credential WHERE user_id=";
pub(crate) fn user_view_value(a: &Auth, user: &str, u: &Value) -> Value {
    json!({"issuer":a.origin,"userId":user,"displayName":u["display_name"],"email":u["email"],"avatarUrl":u["avatar_data"],"version":u["account_version"]})
}
fn method_view(a: &Auth, row: &Value, c: &Value, password: bool) -> Value {
    let kind = text(row, "type");
    let target = text(row, "target");
    let verified = !row["verified_at"].is_null();
    let masked = match kind.as_str() {
        "EMAIL" => format!(
            "{}***@{}",
            target.chars().next().unwrap_or('*'),
            target.split('@').nth(1).unwrap_or("***")
        ),
        "PHONE" => {
            let number = target.strip_prefix("+86").unwrap_or(&target);
            format!(
                "+86 {}****{}",
                number.chars().take(3).collect::<String>(),
                number.chars().skip(7).collect::<String>()
            )
        }
        "GOOGLE" => row["provider_email"]
            .as_str()
            .unwrap_or("Google 账号")
            .to_owned(),
        "GITHUB" => row["provider_username"]
            .as_str()
            .map(|name| format!("@{name}"))
            .unwrap_or_else(|| "GitHub 账号".to_owned()),
        _ => format!(
            "{kind} · …{}",
            target
                .chars()
                .rev()
                .take(4)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<String>()
        ),
    };
    let usable = match kind.as_str() {
        "EMAIL" => verified && password,
        "PHONE" => {
            verified
                && (crate::delivery::supports_mock_delivery(&c["kind"], &c["delivery_mode"])
                    || (c["delivery_mode"] == "LIVE" && crate::delivery::sms_auth::configured(a)))
        }
        "GOOGLE" if c["provider_mode"] == "LIVE" => {
            verified
                && row["issuer"] == crate::auth::google_login::ISSUER
                && crate::auth::google_login::Google::configured(a).is_ok()
        }
        "GITHUB" if c["provider_mode"] == "LIVE" => {
            verified
                && row["issuer"] == crate::auth::github_login::ISSUER
                && crate::auth::github_login::Github::configured(a).is_ok()
        }
        _ => {
            cfg!(feature = "mock-provider")
                && c["provider_mode"] == "MOCK"
                && row["issuer"]
                    == format!(
                        "https://mock.{}.invalid/{}",
                        kind.to_lowercase(),
                        text(c, "environment_id")
                    )
        }
    };
    json!({"bindingId":row["id"],"type":kind,"maskedLabel":masked.chars().take(254).collect::<String>(),"verified":verified,"usableForLogin":usable})
}
fn methods_query(subject: &str) -> String {
    format!("SELECT id,'EMAIL' type,canonical_email target,verified_at,NULL issuer,NULL provider_email,NULL provider_username FROM auth_user_email WHERE user_id={subject}
        UNION ALL SELECT id,'PHONE',canonical_phone,verified_at,NULL,NULL,NULL FROM auth_user_phone WHERE user_id={subject}
        UNION ALL SELECT x.id,x.provider,x.subject,x.created_at,x.issuer,p.email,p.username FROM auth_external_identity x
        LEFT JOIN auth_external_profile p ON p.issuer=x.issuer AND p.subject=x.subject
        WHERE x.user_id={subject} AND x.provider IN ('GOOGLE','GITHUB') ORDER BY type,id")
}
fn method_views(a: &Auth, rows: &[Value], c: &Value, password: bool) -> Vec<Value> {
    rows.iter()
        .map(|r| method_view(a, r, c, password))
        .collect()
}
async fn login_methods_view(a: &Auth) -> Result<Value> {
    let origin = a.header("Origin");
    let (digest, credential) =
        sessions::active_lookup(a, sessions::bearer(&a.header("Authorization")))?;
    let subject = sessions::ACCESS_USER_ID;
    let prepared = |sql: &str| a.s.statement(sql, vec![digest.clone().into()]);
    let [credential, rows, password, security] =
        a.s.batch_read(vec![
            credential,
            prepared(&methods_query(subject))?,
            prepared(&format!("{PASSWORD}{subject}"))?,
            prepared(&format!(
                "SELECT account_version FROM auth_user WHERE id={subject}"
            ))?,
        ])
        .await?
        .try_into()
        .map_err(|_| Failure::unavailable())?;
    let (_, client) = sessions::active_result(
        a,
        credential.into_iter().next().unwrap_or(Value::Null),
        digest,
        &origin,
    )?;
    let security = security.first().ok_or_else(Failure::unavailable)?;
    Ok(json!({
        "loginMethods":method_views(a, &rows, &client, !password.is_empty()),
        "version":security["account_version"],
    }))
}
async fn account_view(a: &Auth, raw: &str, origin: &str, include_methods: bool) -> Result<Value> {
    let (digest, credential) = sessions::active_lookup(a, raw)?;
    let subject = sessions::ACCESS_USER_ID;
    let prepared = |sql: &str| a.s.statement(sql, vec![digest.clone().into()]);
    let mut queries = vec![
        credential,
        prepared(&format!("{USER_VIEW}{subject}"))?,
        prepared(&format!(
            "SELECT permission FROM auth_platform_permission WHERE user_id={subject} AND status='ACTIVE' ORDER BY permission"
        ))?,
    ];
    if include_methods {
        queries.push(prepared(&methods_query(subject))?);
        queries.push(prepared(&format!("{PASSWORD}{subject}"))?);
    }
    let mut sets = a.s.batch_read(queries).await?.into_iter();
    let mut next_set = || sets.next().ok_or_else(Failure::unavailable);
    let credential = next_set()?.into_iter().next().unwrap_or(Value::Null);
    let (s, c) = sessions::active_result(a, credential, digest, origin)?;
    let user = next_set()?.into_iter().next().unwrap_or(Value::Null);
    let capabilities = platform_capabilities(next_set()?);
    let mut view = json!({
        "user":user_view_value(a, &text(&s,"user_id"), &user),
        "session":sessions::view(&s),
        "platformCapabilities":capabilities,
    });
    if include_methods {
        let rows = next_set()?;
        let password = !next_set()?.is_empty();
        view["loginMethods"] = json!(method_views(a, &rows, &c, password));
        view["passwordEnabled"] = password.into();
    }
    Ok(view)
}
pub(crate) fn platform_capabilities(rows: Vec<Value>) -> Vec<Value> {
    rows.into_iter()
        .map(|mut p| p["permission"].take())
        .filter(|permission| {
            crate::core::contracts::unified_contracts::validate_named(
                "PlatformCapability",
                permission,
            )
            .is_ok()
        })
        .collect()
}
pub(crate) async fn web_account_view(a: &Auth, access_token: &str) -> Result<Value> {
    // Browser origin checks run at the BFF boundary; its previous in-process
    // The central request carries only the browser session's access token.
    account_view(a, access_token, "", false).await
}
pub(crate) async fn verify_web_password(
    a: &Auth,
    access_token: &str,
    password: &str,
) -> Result<()> {
    let (digest, credential) = sessions::active_lookup(a, access_token)?;
    let [credentials, passwords] =
        a.s.batch_read(vec![
            credential,
            a.s.statement(
                &format!(
                    "SELECT password_hash FROM auth_local_credential WHERE user_id={}",
                    sessions::ACCESS_USER_ID
                ),
                vec![digest.clone().into()],
            )?,
        ])
        .await?
        .try_into()
        .map_err(|_| Failure::unavailable())?;
    let (session, _) = sessions::active_result(
        a,
        credentials.into_iter().next().unwrap_or(Value::Null),
        digest,
        "",
    )
    .map_err(|error| {
        if error.status == 401 {
            Failure {
                status: 401,
                code: "SESSION_EXPIRED",
            }
        } else {
            error
        }
    })?;
    let user_id = text(&session, "user_id");
    a.rate_batch(&[
        ("auth:password", &a.client_ip, 30, 60_000),
        ("web-current-password", &user_id, 10, 300_000),
    ])
    .await?;
    let stored = passwords
        .first()
        .and_then(|row| row["password_hash"].as_str());
    let dummy = format!("{VERSION}{}", "00".repeat(48));
    ensure(
        matches(password, stored.unwrap_or(&dummy), a).await? && stored.is_some(),
        401,
        "INVALID_CREDENTIALS",
    )
}
fn version_guard(a: &Auth, user: &str, us: &Value) -> Result<D1PreparedStatement> {
    a.s.guard("EXISTS(SELECT 1 FROM auth_user WHERE id=? AND account_version=? AND identity_version=? AND session_epoch=?)",vec![user.into(),us["account_version"].clone(),us["identity_version"].clone(),us["session_epoch"].clone()])
}
fn proof_lookup(a: &Auth, raw: &str, kind: &str) -> Result<D1PreparedStatement> {
    a.s.statement("SELECT p.*,t.purpose,t.method,t.operation,t.target,t.binding_id,t.created_seq,t.client_id,t.status transaction_status FROM auth_identity_proof p JOIN auth_product_transaction t ON t.id=p.transaction_id WHERE p.token_hash=? AND p.kind=? AND p.consumed_at IS NULL AND p.expires_at>?",vec![hash(raw).into(),kind.into(),now().into()])
}
fn verify_proof(p: Value, s: &Value, us: &Value, raw: &str) -> Result<Value> {
    ensure(token(raw), 401, "INVALID_CREDENTIALS")?;
    ensure(
        !p.is_null()
            && p["user_id"] == s["user_id"]
            && p["login_session_id"] == s["id"]
            && p["client_id"] == s["client_id"]
            && p["user_epoch"] == s["user_epoch"]
            && p["session_revision"] == s["session_revision"]
            && p["identity_version"] == us["identity_version"]
            && p["transaction_status"] == "CONSUMED"
            && number(&p, "created_seq") > number(us, "revoked_before_seq"),
        401,
        "INVALID_CREDENTIALS",
    )?;
    Ok(p)
}
fn consume(a: &Auth, p: &Value) -> Result<Writes> {
    Ok(vec![
    a.s.guard("EXISTS(SELECT 1 FROM auth_identity_proof WHERE token_hash=? AND consumed_at IS NULL AND expires_at>?)",vec![p["token_hash"].clone(),now().into()])?,
    a.s.statement("UPDATE auth_identity_proof SET consumed_at=? WHERE token_hash=?",vec![now().into(),p["token_hash"].clone()])?])
}
fn operation(a: &Auth, p: &Value, op: &str, target: &Value) -> Result<D1PreparedStatement> {
    ensure(
        p["purpose"] == "REAUTH" && p["operation"] == op && parsed(p, "target")? == *target,
        403,
        "FORBIDDEN",
    )?;
    sensitive::owner_guard(a, &text(p, "user_id"), &parsed(p, "verified_identity")?)
}
// Existing sessions remain usable; unfinished authentication predating an identity
// change must not log back in through a binding that has just been removed.
pub(crate) fn identity_changed(a: &Auth, user: &str) -> Result<Writes> {
    Ok(vec![
        a.s.statement("INSERT INTO auth_security_sequence(kind,created_at) SELECT 'REVOCATION',? WHERE EXISTS(SELECT 1 FROM auth_user WHERE id=?)",vec![now().into(),user.into()])?,
        a.s.statement("UPDATE auth_user SET account_version=account_version+1,identity_version=identity_version+1,revoked_before_seq=(SELECT MAX(seq) FROM auth_security_sequence),updated_at=? WHERE id=?",vec![now().into(),user.into()])?
    ])
}
pub(crate) fn revoke_password(a: &Auth, user: &str, keep: Option<&Value>) -> Result<Writes> {
    revoke_with_status(a, user, keep, None)
}
pub(crate) fn revoke_with_status(
    a: &Auth,
    user: &str,
    keep: Option<&Value>,
    status: Option<&str>,
) -> Result<Writes> {
    let n = now();
    let kept = keep.map(|s| s["id"].clone()).unwrap_or(Value::Null);
    let mut w=vec![
        a.s.statement("INSERT INTO auth_security_sequence(kind,created_at) VALUES ('REVOCATION',?)",vec![n.into()])?,
        a.s.statement("UPDATE auth_user SET status=COALESCE(?,status),account_version=account_version+1,identity_version=identity_version+1,session_epoch=session_epoch+1,revoked_before_seq=(SELECT MAX(seq) FROM auth_security_sequence),updated_at=? WHERE id=?",vec![status.into(),n.into(),user.into()])?,
        a.s.statement("UPDATE auth_login_session SET revoked_at=?,session_revision=session_revision+1 WHERE user_id=? AND revoked_at IS NULL AND (? IS NULL OR id<>?)",vec![n.into(),user.into(),kept.clone(),kept.clone()])?,
    ];
    if keep.is_some() {
        w.push(a.s.statement("UPDATE auth_login_session SET user_epoch=(SELECT session_epoch FROM auth_user WHERE id=?),session_revision=session_revision+1 WHERE id=?",vec![user.into(),kept.clone()])?);
        for table in ["auth_login_access_token", "auth_login_refresh_token"] {
            w.push(a.s.statement(&format!("UPDATE {table} SET user_epoch=(SELECT user_epoch FROM auth_login_session WHERE id=?),session_revision=(SELECT session_revision FROM auth_login_session WHERE id=?) WHERE login_session_id=?"),vec![kept.clone(),kept.clone(),kept.clone()])?);
        }
    }
    Ok(w)
}
async fn encoded_password(a: &Auth, b: &Value) -> Result<String> {
    encode(&text(b, "newPassword"), a).await.map_err(|e| {
        if e.status == 400 {
            Failure {
                status: 400,
                code: "INVALID_REQUEST",
            }
        } else {
            e
        }
    })
}
struct MutationSnapshot {
    security: Value,
    evidence: std::vec::IntoIter<Vec<Value>>,
}
impl MutationSnapshot {
    fn next(&mut self) -> Vec<Value> {
        self.evidence.next().unwrap_or_default()
    }
    fn first(&mut self) -> Value {
        self.next().into_iter().next().unwrap_or_default()
    }
}
async fn mutation(
    a: &Auth,
    s: &Value,
    c: &Value,
    b: &Value,
    mut snapshot: MutationSnapshot,
    op: &str,
    id: &str,
) -> Result<(Value, Writes)> {
    let user = text(s, "user_id");
    let version = number(&snapshot.security, "account_version") + 1;
    ensure(
        b["expectedVersion"] == snapshot.security["account_version"],
        409,
        "VERSION_CONFLICT",
    )?;
    if op == "profile" {
        a.rate("account:profile", &user, 60, 60_000).await?;
        let mut view = user_view_value(a, &user, &snapshot.first());
        if b.get("displayName").is_some() {
            view["displayName"] = name(&b["displayName"])
                .map_err(|_| Failure {
                    status: 400,
                    code: "INVALID_REQUEST",
                })?
                .into();
        }
        if let Some(image) = b.get("avatarDataUrl") {
            view["avatarUrl"] = avatar(image).map_err(|_| Failure {
                status: 400,
                code: "INVALID_REQUEST",
            })?;
        }
        view["version"] = version.into();
        let w = vec![a.s.statement(
            "UPDATE auth_user SET display_name=?,avatar_data=?,updated_at=?,account_version=account_version+1,
             name_customized=MAX(name_customized,?),avatar_customized=MAX(avatar_customized,?) WHERE id=?",
            vec![view["displayName"].clone(), view["avatarUrl"].clone(), now().into(),
                i64::from(b.get("displayName").is_some()).into(),
                i64::from(b.get("avatarDataUrl").is_some()).into(), user.into()],
        )?];
        return Ok((view, w));
    }
    let p = verify_proof(
        snapshot.first(),
        s,
        &snapshot.security,
        &text(b, "operationProof"),
    )?;
    let mut writes = Vec::new();
    if op == "password" {
        writes.push(operation(
            a,
            &p,
            "CHANGE_PASSWORD",
            &json!({"kind":"PASSWORD"}),
        )?);
        // Passwordless accounts authenticate through another bound method; no old-password dead end.
        let encoded = encoded_password(a, b).await?;
        writes.extend(consume(a, &p)?);
        writes.push(a.s.statement("INSERT INTO auth_local_credential VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET password_hash=excluded.password_hash,changed_at=excluded.changed_at",vec![user.clone().into(),encoded.into(),now().into()])?);
        writes.extend(revoke_password(a, &user, Some(s))?);
        let mut kept = s.clone();
        kept["session_revision"] = (number(s, "session_revision") + 1).into();
        return Ok((
            json!({"passwordChanged":true,"keptLoginSessionId":s["id"],"session":sessions::view(&kept)}),
            writes,
        ));
    }
    let rows = snapshot.next();
    let password_enabled = !snapshot.next().is_empty();
    let mut list = method_views(a, &rows, c, password_enabled);
    let removed = if op != "bind" {
        let existing = rows.iter().find(|row| row["id"] == id).ok_or(Failure {
            status: 404,
            code: "NOT_FOUND",
        })?;
        ensure(existing["type"] != "EMAIL", 403, "FORBIDDEN")?;
        list.retain(|m| m["bindingId"] != id);
        let table = if existing["type"] == "PHONE" {
            "auth_user_phone"
        } else {
            "auth_external_identity"
        };
        Some(a.s.statement(
            &format!("DELETE FROM {table} WHERE id=? AND user_id=?"),
            vec![id.into(), user.clone().into()],
        )?)
    } else {
        None
    };
    if op == "unlink" {
        writes.push(operation(a, &p, "UNLINK_METHOD", &json!({"bindingId":id}))?);
        writes.extend(removed);
    } else {
        let new = verify_proof(
            snapshot.first(),
            s,
            &snapshot.security,
            &text(b, "newIdentityProof"),
        )?;
        ensure(
            (op == "bind" && new["purpose"] == "BIND")
                || (op == "replace" && new["purpose"] == "REPLACE" && new["binding_id"] == id),
            403,
            "FORBIDDEN",
        )?;
        let identity = parsed(&new, "verified_identity")?;
        ensure(identity["type"] != "EMAIL", 403, "FORBIDDEN")?;
        writes.push(operation(
            a,
            &p,
            if op == "bind" {
                "BIND_METHOD"
            } else {
                "REPLACE_METHOD"
            },
            &if op == "bind" {
                json!({"method":identity["type"]})
            } else {
                json!({"bindingId":id})
            },
        )?);
        writes.extend(removed);
        let binding_id = uuid();
        let n = now();
        match text(&identity, "type").as_str() {
            "EMAIL" => writes.push(a.s.statement(
                "INSERT INTO auth_user_email VALUES (?,?,?,?,?)",
                vec![
                    binding_id.clone().into(),
                    user.clone().into(),
                    identity["target"].clone(),
                    n.into(),
                    n.into(),
                ],
            )?),
            "PHONE" => writes.push(a.s.statement(
                "INSERT INTO auth_user_phone VALUES (?,?,?,?,?)",
                vec![
                    binding_id.clone().into(),
                    user.clone().into(),
                    identity["target"].clone(),
                    n.into(),
                    n.into(),
                ],
            )?),
            "GOOGLE" | "GITHUB" => writes.push(a.s.statement(
                "INSERT INTO auth_external_identity VALUES (?,?,?,?,?,?)",
                vec![
                    binding_id.clone().into(),
                    user.clone().into(),
                    identity["type"].clone(),
                    identity["issuer"].clone(),
                    identity["subject"].clone(),
                    n.into(),
                ],
            )?),
            _ => {
                return Err(Failure {
                    status: 400,
                    code: "INVALID_REQUEST",
                });
            }
        }
        if matches!(text(&identity, "type").as_str(), "GOOGLE" | "GITHUB") {
            writes.extend(crate::auth::external_profile::save(a, &identity, &user)?);
        }
        let row = json!({"provider_username":identity["profile"]["username"],"provider_email":identity["profile"]["email"],"id":binding_id,"type":identity["type"],"target":if identity.get("target").is_some(){identity["target"].clone()}else{identity["subject"].clone()},"issuer":identity["issuer"],"verified_at":n});
        list.push(method_view(a, &row, c, password_enabled));
        writes.extend(consume(a, &new)?);
    }
    ensure(list.len() <= 20, 400, "INVALID_REQUEST")?;
    ensure(
        list.iter().any(|x| x["usableForLogin"] == true),
        409,
        "LAST_LOGIN_METHOD",
    )?;
    writes.extend(consume(a, &p)?);
    writes.extend(identity_changed(a, &user)?);
    Ok((json!({"loginMethods":list,"version":version}), writes))
}
async fn replay(
    a: &Auth,
    s: &Value,
    b: &Value,
    op: &str,
    target: &str,
    key: &str,
) -> Result<Option<Value>> {
    let row=a.s.one("SELECT * FROM auth_management_result WHERE actor_user_id=? AND client_id=? AND operation=? AND target=? AND idempotency_key_hash=? AND expires_at>?",vec![s["user_id"].clone(),s["client_id"].clone(),op.into(),target.into(),key.into(),now().into()]).await?;
    account_receipt(&row, s, b)
}
fn account_receipt(row: &Value, s: &Value, b: &Value) -> Result<Option<Value>> {
    let Some(mut response) = MutationRunner::replay_data(row, b)? else {
        return Ok(None);
    };
    ensure(response["loginSessionId"] == s["id"], 403, "FORBIDDEN")?;
    Ok(Some(response["data"].take()))
}
async fn manage(a: &Auth, b: &Value, op: &str, target: &str) -> Result<Value> {
    let runner = MutationRunner::new(a)?;
    let raw = a.header("Authorization");
    let digest = hash(sessions::bearer(&raw));
    let current_account = target.is_empty();
    let subject = sessions::ACCESS_USER_ID;
    let prepared = |sql: &str| a.s.statement(sql, vec![digest.clone().into()]);
    let mut queries = vec![prepared(&format!(
        "SELECT account_version,identity_version,session_epoch,revoked_before_seq FROM auth_user WHERE id={subject}"
    ))?];
    if op == "profile" {
        queries.push(prepared(&format!("{USER_VIEW}{subject}"))?);
    } else {
        queries.push(proof_lookup(a, &text(b, "operationProof"), "OPERATION")?);
        if op != "password" {
            queries.push(prepared(&methods_query(subject))?);
            queries.push(prepared(&format!("{PASSWORD}{subject}"))?);
            if op != "unlink" {
                queries.push(proof_lookup(
                    a,
                    &text(b, "newIdentityProof"),
                    "NEW_IDENTITY",
                )?);
            }
        }
    }
    let (service, receipt, rows) = runner.load(op, target, current_account, queries).await?;
    let s = service.s;
    let c = service.c;
    let target = if current_account {
        s["user_id"].as_str().ok_or_else(Failure::unavailable)?
    } else {
        target
    };
    if let Some(result) = account_receipt(&receipt, &s, b)? {
        return Ok(result);
    }
    let mut evidence = rows.into_iter();
    let us = evidence
        .next()
        .and_then(|rows| rows.into_iter().next())
        .ok_or_else(Failure::unavailable)?;
    runner.run(async {
        let snapshot = MutationSnapshot { security: us.clone(), evidence };
        let (result,mut writes) = mutation(a, &s, &c, b, snapshot, op, target).await?;
        writes.insert(0,version_guard(a,&text(&s,"user_id"),&us)?);
        writes.insert(0,sessions::client_guard(a,&c)?);
        writes.insert(0,sessions::active_guard(a,&s)?);
        let audit = crate::audit::account(a, &format!("account.{op}"), s["user_id"].clone(), &s["client_id"], Value::Null)?;
        let receipt = vec![
            a.s.statement("DELETE FROM auth_management_result WHERE actor_user_id=? AND client_id=? AND operation=? AND target=? AND idempotency_key_hash=? AND expires_at<=?",vec![s["user_id"].clone(),s["client_id"].clone(),op.into(),target.into(),runner.key.clone().into(),now().into()])?,
            a.s.statement("INSERT INTO auth_management_result(actor_user_id,client_id,operation,target,idempotency_key_hash,request_hash,response_json,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)",vec![s["user_id"].clone(),s["client_id"].clone(),op.into(),target.into(),runner.key.clone().into(),hash(&b.to_string()).into(),json!({"loginSessionId":s["id"],"data":result}).to_string().into(),now().into(),(now()+86400000).into()])?
        ];
        Ok(PreparedMutation { result, writes, audit, receipt })
    }, async || {
        let (current, _) = sessions::active(a).await?;
        replay(a, &current, b, op, target, &runner.key).await
    }, "IDENTITY_IN_USE").await
}
async fn reset(a: &Auth, b: &Value) -> Result<Value> {
    shape("PasswordResetRequest", b)?;
    a.rate_ip("auth:password-reset", 60).await?;
    let transaction_id = text(b, "transactionId");
    let additional = vec![
        a.s.statement("SELECT account_version,identity_version,session_epoch,revoked_before_seq FROM auth_user
           WHERE id=(SELECT user_id FROM auth_product_transaction WHERE id=?)", vec![transaction_id.clone().into()])?,
        a.s.statement("SELECT * FROM auth_identity_proof WHERE token_hash=? AND transaction_id=? AND kind='RESET' AND consumed_at IS NULL AND expires_at>?",
            vec![hash(&text(b,"resetProof")).into(),transaction_id.clone().into(),now().into()])?,
    ];
    let (t, c, rows) = registration::transaction_with(a, &transaction_id, additional).await?;
    ensure(
        t["purpose"] == "PASSWORD_RESET" && t["status"] == "CONSUMED",
        401,
        "INVALID_CREDENTIALS",
    )?;
    let user = text(&t, "user_id");
    let [us, p] = <[_; 2]>::try_from(rows)
        .map_err(|_| Failure::unavailable())?
        .map(|rows| rows.into_iter().next().unwrap_or_default());
    ensure(
        !p.is_null()
            && p["user_id"] == t["user_id"]
            && p["user_epoch"] == us["session_epoch"]
            && p["identity_version"] == us["identity_version"]
            && number(&t, "created_seq") > number(&us, "revoked_before_seq"),
        401,
        "INVALID_CREDENTIALS",
    )?;
    let encoded = encoded_password(a, b).await?;
    let mut w=vec![sessions::client_guard(a,&c)?,version_guard(a,&user,&us)?,registration::boundary(a,&t,&user,number(&p,"user_epoch"))?,a.s.guard("EXISTS(SELECT 1 FROM auth_user_email WHERE id=? AND user_id=? AND verified_at IS NOT NULL)",vec![parsed(&p,"verified_identity")?["bindingId"].clone(),user.clone().into()])?];
    w.extend(consume(a, &p)?);
    w.push(a.s.statement("INSERT INTO auth_local_credential VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET password_hash=excluded.password_hash,changed_at=excluded.changed_at",vec![user.clone().into(),encoded.into(),now().into()])?);
    w.extend(revoke_password(a, &user, None)?);
    w.push(crate::audit::account(
        a,
        "account.password.reset",
        user.into(),
        &t["client_id"],
        Value::Null,
    )?);
    a.s.batch(w, "VERSION_CONFLICT").await?;
    Ok(json!({"passwordChanged":true,"nextStep":"LOGIN_REQUIRED"}))
}
pub async fn route(a: &Auth, path: &str, method: Method, b: Value) -> Result<Value> {
    let result = if path == "/api/v1/auth/password-reset/complete" && method == Method::Post {
        reset(a, &b).await?
    } else if path == "/api/v1/users/me" && method == Method::Get {
        account_view(
            a,
            sessions::bearer(&a.header("Authorization")),
            &a.header("Origin"),
            true,
        )
        .await?
    } else if path == "/api/v1/users/me/login-methods" && method == Method::Get {
        login_methods_view(a).await?
    } else {
        match (path, method) {
            ("/api/v1/users/me/reauthentications", Method::Post) => {
                shape("ReauthenticationRequest", &b)?;
                let mut b = b.clone();
                b["purpose"] = "REAUTH".into();
                registration::begin(a, &b).await?
            }
            ("/api/v1/users/me/profile", Method::Patch) => {
                shape("ProfileUpdateRequest", &b)?;
                manage(a, &b, "profile", "").await?
            }
            ("/api/v1/users/me/password/change", Method::Post) => {
                shape("PasswordChangeRequest", &b)?;
                manage(a, &b, "password", "").await?
            }
            ("/api/v1/users/me/login-methods/bind", Method::Post) => {
                shape("BindMethodRequest", &b)?;
                manage(a, &b, "bind", "").await?
            }
            (_, Method::Post) => {
                let parts: Vec<_> = path.trim_matches('/').split('/').collect();
                ensure(
                    parts.len() == 7
                        && parts[..5] == ["api", "v1", "users", "me", "login-methods"]
                        && ["replace", "unlink"].contains(&parts[6]),
                    404,
                    "NOT_FOUND",
                )?;
                shape(
                    if parts[6] == "replace" {
                        "BindMethodRequest"
                    } else {
                        "UnlinkMethodRequest"
                    },
                    &b,
                )?;
                manage(a, &b, parts[6], parts[5]).await?
            }
            _ => {
                return Err(Failure {
                    status: 404,
                    code: "NOT_FOUND",
                });
            }
        }
    };
    Ok(result)
}
