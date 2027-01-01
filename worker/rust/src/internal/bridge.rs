//! Private identity assertions for trusted internal services.
use crate::{
    auth::login_sessions::{self, ACCESS_USER_ID, bearer},
    auth::management_access::{
        ACTIVE_MEMBER, ACTIVE_PERMISSION, ALL_ROLES, ReadRecord, require_member_with_status,
    },
    core::http::*,
    core::identity::Auth,
    core::role_policy::{WORK, cached, model::SUBSCRIPTION, prime},
    role_policy::{self, select_all},
    web::web_session::setting,
};
use serde::Deserialize;
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;
use worker::{Env, Request, Response, web_sys};

const INTROSPECT: &str = "/internal/v1/sessions/introspect";
const VERIFY: &str = "/internal/v1/subjects/verify";
const SYNC_PROOF: &str = "/internal/v1/sync-read-proof";
const VERIFY_MEMBERS: &str = "/internal/v1/tenants/members/verify";
const AUTHORIZE_AUDIT: &str = "/internal/v1/platform/audit/authorize";
const AUTHORIZE_BILLING: &str = "/internal/v1/platform/billing/authorize";
const AUDIT_READ: &str = "AUDIT_READ";
// The existing permission-management capability identifies the platform
// administrators protected by Auth's last-administrator guards.
const BILLING_ADMIN: &str = "PLATFORM_PERMISSION_WRITE";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EmptyBody {}

#[derive(Clone, Copy, Default, Deserialize, PartialEq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum SessionScope {
    #[default]
    ConsoleWeb,
    Any,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Introspect {
    #[serde(default)]
    session_scope: SessionScope,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Verify {
    product: Product,
    #[serde(default)]
    scope_id: PolicyScope,
    owner: Owner,
    #[serde(default)]
    session_scope: SessionScope,
    #[serde(default)]
    allow_disabled_tenant: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VerifyMembers {
    tenant_id: String,
    user_ids: Vec<String>,
}

impl VerifyMembers {
    fn parse(body: &str) -> Result<Self> {
        let input: Self = serde_json::from_str(body)?;
        let distinct: std::collections::HashSet<_> = input.user_ids.iter().collect();
        ensure(
            valid_id(&input.tenant_id)
                && (1..=200).contains(&input.user_ids.len())
                && distinct.len() == input.user_ids.len()
                && input.user_ids.iter().all(|id| valid_id(id)),
            400,
            "INVALID_REQUEST",
        )?;
        Ok(input)
    }
}

#[derive(Deserialize)]
enum Product {
    #[serde(rename = "WORK")]
    Work,
}

#[derive(Clone, Copy, Default, Deserialize)]
enum PolicyScope {
    #[default]
    #[serde(rename = "subscription-management")]
    Subscription,
    #[serde(rename = "molis-work")]
    Work,
}

impl PolicyScope {
    fn id(self) -> &'static str {
        match self {
            Self::Subscription => SUBSCRIPTION,
            Self::Work => WORK,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "UPPERCASE", deny_unknown_fields)]
enum Owner {
    User { id: Option<String> },
    Tenant { id: String },
}

// worker-build places free Wasm functions on the default Worker prototype.
// Keep the bridge on a module class that the runtime adapter does not re-export.
#[wasm_bindgen]
pub struct AuthInternalIdentity;

#[wasm_bindgen]
impl AuthInternalIdentity {
    pub async fn authorize(
        request: web_sys::Request,
        env: Env,
    ) -> std::result::Result<web_sys::Response, JsValue> {
        respond(request.into(), &env)
            .await
            .map(Response::into)
            .map_err(|_| JsValue::from_str("Auth bridge unavailable"))
    }
}

async fn respond(request: Request, env: &Env) -> worker::Result<Response> {
    let id = internal_request_id(&request);
    let request_path = request.path();
    let policy = request_path.starts_with("/internal/v1/role-policies/");
    let path = match request_path.as_str() {
        INTROSPECT => INTROSPECT,
        VERIFY => VERIFY,
        SYNC_PROOF => SYNC_PROOF,
        VERIFY_MEMBERS => VERIFY_MEMBERS,
        AUTHORIZE_AUDIT => AUTHORIZE_AUDIT,
        AUTHORIZE_BILLING => AUTHORIZE_BILLING,
        _ if policy => "/internal/v1/role-policies/{scopeId}",
        _ => {
            return error_response(
                Failure {
                    status: 404,
                    code: "NOT_FOUND",
                },
                &id,
            );
        }
    };
    let log = RequestLog {
        started: now(),
        env: log_env(env),
        id: &id,
        route: path,
        method: if policy { "GET" } else { "POST" },
    };
    let https = request.url()?.scheme() == "https";
    let result = match Auth::new(request, env, &log, None) {
        Ok(auth) if policy => role_policy::internal(&auth, &request_path).await,
        Ok(mut auth) if path == SYNC_PROOF => issue_sync_proof(&mut auth).await,
        Ok(mut auth) => {
            let result = if path == VERIFY_MEMBERS {
                verify_members(&mut auth).await
            } else {
                authorize(&mut auth, path).await
            };
            result.and_then(|data| Ok(json_response(json!({"data": data}), 200)?))
        }
        Err(_) => Err(Failure::unavailable()),
    };
    let code = result.as_ref().err().map(|error| error.code);
    let response = match result {
        Ok(response) => response,
        Err(error) => {
            log_failure(log.env, &id, path, "authorize", &error, log.started);
            let message = match error.code {
                "UNAUTHENTICATED" => "A valid authorization header is required",
                "SESSION_EXPIRED" => "The session is no longer valid",
                "TENANT_DISABLED" => "The tenant is disabled",
                "FORBIDDEN" => "The subject is not authorized",
                "NOT_FOUND" => "The subject was not found",
                "INVALID_REQUEST" => "The request is invalid",
                "METHOD_NOT_ALLOWED" => "The method is not allowed",
                _ => "Auth is unavailable",
            };
            json_response(
                json!({ "error": { "code": error.code, "message": message } }),
                error.status,
            )?
        }
    };
    log.finish(response.status_code(), code);
    with_security_headers(response, &id, https)
}

async fn issue_sync_proof(a: &mut Auth) -> Result<Response> {
    ensure(
        a.http()?.inner().method() == "POST",
        405,
        "METHOD_NOT_ALLOWED",
    )?;
    let body = bounded(a.http_mut()?, 2048).await?;
    ensure(body.trim_start().starts_with('{'), 400, "INVALID_REQUEST")?;
    let EmptyBody {} = serde_json::from_str(&body)?;
    crate::auth::sync_read_proof::issue_internal(a).await
}

async fn authorize(a: &mut Auth, path: &str) -> Result<Value> {
    let web_client = console_client(a)?;
    let authorization = a.header("Authorization");
    let raw = bearer(&authorization);
    ensure(token(raw), 401, "UNAUTHENTICATED")?;
    ensure(
        a.http()?.inner().method() == "POST",
        405,
        "METHOD_NOT_ALLOWED",
    )?;
    let body = bounded(a.http_mut()?, 2048).await?;
    ensure(body.trim_start().starts_with('{'), 400, "INVALID_REQUEST")?;
    if path == AUTHORIZE_BILLING {
        ensure(a.query()?.is_empty(), 400, "INVALID_REQUEST")?;
    }
    authorize_access(a, path, raw, &body, &web_client).await
}

pub(crate) async fn authorize_subscription(
    a: &Auth,
    access: &str,
    kind: &str,
    id: &str,
) -> Result<()> {
    let body = json!({"product":"WORK","owner":{"kind":kind,"id":id}});
    let identity =
        authorize_access(a, VERIFY, access, &body.to_string(), &console_client(a)?).await?;
    ensure(
        matches!(
            (kind, identity["role"].as_str()),
            ("USER", Some("SELF")) | ("TENANT", Some("OWNER" | "ADMIN"))
        ),
        403,
        "FORBIDDEN",
    )
}

pub(crate) async fn authorize_billing(a: &Auth, access: &str) -> Result<Value> {
    authorize_access(a, AUTHORIZE_BILLING, access, "{}", &console_client(a)?).await
}

fn console_client(a: &Auth) -> Result<String> {
    let web_client = setting(a, "AUTH_WEB_CLIENT_ID").map_err(|_| Failure::unavailable())?;
    ensure(a.unified_config.is_some(), 503, "AUTH_UNAVAILABLE")?;
    Ok(web_client)
}

async fn authorize_access(
    a: &Auth,
    path: &str,
    raw: &str,
    body: &str,
    web_client: &str,
) -> Result<Value> {
    ensure(token(raw), 401, "UNAUTHENTICATED")?;
    let permission = match path {
        AUTHORIZE_AUDIT => Some(AUDIT_READ),
        AUTHORIZE_BILLING => Some(BILLING_ADMIN),
        _ => None,
    };
    let (owner, scope, allow_disabled_tenant, policy_scope) = if path == VERIFY {
        let Verify {
            product: Product::Work,
            scope_id,
            owner,
            session_scope,
            allow_disabled_tenant,
        } = serde_json::from_str(body)?;
        let id = match &owner {
            Owner::User { id } => id.as_deref(),
            Owner::Tenant { id } => Some(id.as_str()),
        };
        ensure(id.is_none_or(valid_id), 400, "INVALID_REQUEST")?;
        (
            Some(owner),
            session_scope,
            allow_disabled_tenant,
            Some(scope_id.id()),
        )
    } else if path == INTROSPECT {
        let Introspect { session_scope } = serde_json::from_str(body)?;
        (None, session_scope, false, None)
    } else {
        let EmptyBody {} = serde_json::from_str(body)?;
        (None, SessionScope::ConsoleWeb, false, None)
    };
    let (digest, credential) = login_sessions::active_lookup(a, raw)?;
    let mut ctx = ReadRecord::default();
    let policy_version = policy_scope.and_then(cached);
    let read_policy = path == VERIFY && policy_version.is_none();
    // Tenant, membership, session and a cold policy hint share one D1 call.
    let mut statements = vec![credential];
    let tenant_subject = matches!(owner, Some(Owner::Tenant { .. }));
    if let Some(Owner::Tenant { id }) = &owner {
        statements.extend([
            a.s.statement("SELECT id,status FROM auth_tenant WHERE id=?", vec![id.clone().into()])?,
            a.s.statement(
                &format!("SELECT role FROM auth_tenant_membership WHERE user_id={ACCESS_USER_ID} AND {ACTIVE_MEMBER}"),
                vec![digest.clone().into(), id.clone().into()],
            )?,
        ]);
    } else if let Some(permission) = permission {
        statements.push(a.s.statement(
            &format!("SELECT permission FROM auth_platform_permission WHERE user_id={ACCESS_USER_ID} AND {ACTIVE_PERMISSION}"),
            vec![digest.clone().into(), permission.into()],
        )?);
    }
    if owner.is_some() {
        statements.push(a.s.statement(
            &format!("SELECT display_name FROM auth_user WHERE id={ACCESS_USER_ID}"),
            vec![digest.clone().into()],
        )?);
    }
    if read_policy {
        statements.push(select_all(a)?);
    }
    let (row, profile, policy_row) = if statements.len() == 1 {
        let statement = statements.pop().ok_or_else(Failure::unavailable)?;
        (a.s.first(statement).await?, Value::Null, None)
    } else {
        let mut snapshot = a.s.batch_read(statements).await?.into_iter();
        let row = crate::auth::management_access::first(&mut snapshot)?;
        if tenant_subject {
            ctx.tenant = crate::auth::management_access::first(&mut snapshot)?;
            ctx.member = crate::auth::management_access::first(&mut snapshot)?;
        } else if permission.is_some() {
            ctx.permission = crate::auth::management_access::first(&mut snapshot)?;
        }
        let profile = if owner.is_some() {
            crate::auth::management_access::first(&mut snapshot)?
        } else {
            Value::Null
        };
        let policy = if read_policy {
            Some(snapshot.next().ok_or_else(Failure::unavailable)?)
        } else {
            None
        };
        (row, profile, policy)
    };
    let origin = match scope {
        SessionScope::ConsoleWeb => a.origin.as_str(),
        SessionScope::Any => "",
    };
    let (session, client) =
        login_sessions::active_result(a, row, digest, origin).map_err(|error| {
            match error.status {
                401 => Failure {
                    status: 401,
                    code: "SESSION_EXPIRED",
                },
                403 => Failure {
                    status: 403,
                    code: "FORBIDDEN",
                },
                _ => Failure::unavailable(),
            }
        })?;
    let is_console = session["client_id"] == web_client && client["client_type"] == "WEB";
    ensure(scope == SessionScope::Any || is_console, 403, "FORBIDDEN")?;
    let user = session["user_id"]
        .as_str()
        .filter(|id| valid_id(id))
        .ok_or_else(Failure::unavailable)?;
    if let Some(permission) = permission {
        ensure(ctx.permission["permission"] == permission, 403, "FORBIDDEN")?;
        return Ok(json!({ "userId": user, "permission": permission }));
    }
    let mut assertion = json!({
        "userId": user,
        "clientId": session["client_id"],
        "clientType": client["client_type"],
        "applicationId": client["application_id"],
        "isConsole": is_console,
    });
    if let Some(owner) = owner {
        assertion["displayName"] = json!(
            profile["display_name"]
                .as_str()
                .ok_or_else(Failure::unavailable)?
        );
        assertion["product"] = json!("WORK");
        match owner {
            Owner::User { id } => {
                ensure(id.is_none_or(|id| id == user), 403, "FORBIDDEN")?;
                assertion["owner"] = json!({ "kind": "USER", "id": user });
                assertion["role"] = json!("SELF");
            }
            Owner::Tenant { id } => {
                require_member_with_status(
                    &ctx.tenant,
                    &ctx.member,
                    if ctx.tenant["status"] == "DISABLED" {
                        &["OWNER", "ADMIN"]
                    } else {
                        ALL_ROLES
                    },
                    allow_disabled_tenant,
                )?;
                assertion["owner"] = json!({ "kind": "TENANT", "id": id });
                assertion["role"] = ctx.member["role"].clone();
                assertion["tenantStatus"] = ctx.tenant["status"].clone();
            }
        }
        if let Some(rows) = policy_row
            && let Err(error) = prime(&rows)
        {
            a.s.log_failure("role_policy.hint", &error, now());
        }
        if let Some(version) = policy_version.or_else(|| policy_scope.and_then(cached)) {
            assertion["rolePolicyVersion"] = json!(version);
        }
    }
    Ok(assertion)
}

async fn verify_members(a: &mut Auth) -> Result<Value> {
    ensure(a.unified_config.is_some(), 503, "AUTH_UNAVAILABLE")?;
    let body = bounded(a.http_mut()?, 32_768).await?;
    ensure(body.trim_start().starts_with('{'), 400, "INVALID_REQUEST")?;
    let VerifyMembers {
        tenant_id,
        user_ids,
    } = VerifyMembers::parse(&body)?;
    // A JSON array uses one bind slot even at the 200-ID limit.
    let [tenants, members] = <[_; 2]>::try_from(
        a.s.batch_read(vec![
            a.s.statement(
                "SELECT status FROM auth_tenant WHERE id=?",
                vec![tenant_id.clone().into()],
            )?,
            a.s.statement(
                "SELECT user_id AS userId,id AS membershipId,role
             FROM auth_tenant_membership
             WHERE tenant_id=? AND status='ACTIVE'
               AND user_id IN (SELECT value FROM json_each(?))
             ORDER BY user_id",
                vec![tenant_id.clone().into(), json!(user_ids).to_string().into()],
            )?,
        ])
        .await?,
    )
    .map_err(|_| Failure::unavailable())?;
    let tenant = tenants.first().ok_or(Failure {
        status: 404,
        code: "NOT_FOUND",
    })?;
    Ok(json!({ "tenantId": tenant_id, "tenantStatus": tenant["status"], "activeMembers": members }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_parameters_default_to_console_and_active_tenants() {
        assert!(
            serde_json::from_str::<Introspect>("{}")
                .unwrap()
                .session_scope
                == SessionScope::ConsoleWeb
        );
        let body = r#"{"product":"WORK","owner":{"kind":"USER"}}"#;
        let verify = serde_json::from_str::<Verify>(body).unwrap();
        assert!(verify.session_scope == SessionScope::ConsoleWeb);
        assert!(!verify.allow_disabled_tenant);
        assert_eq!(verify.scope_id.id(), SUBSCRIPTION);
        assert!(serde_json::from_str::<Introspect>(r#"{"unknown":true}"#).is_err());
        assert!(serde_json::from_str::<Introspect>(r#"{"sessionScope":"ALL"}"#).is_err());
        assert!(
            serde_json::from_str::<Verify>(
                r#"{"product":"WORK","owner":{"kind":"USER"},"unknown":true}"#
            )
            .is_err()
        );
    }

    #[test]
    fn membership_verification_requires_distinct_bounded_ids() {
        let body = |count| {
            json!({ "tenantId": "team", "userIds": (0..count).map(|n| format!("user-{n}")).collect::<Vec<_>>() }).to_string()
        };
        assert!(VerifyMembers::parse(&body(0)).is_err());
        assert!(VerifyMembers::parse(&body(200)).is_ok());
        assert!(VerifyMembers::parse(&body(201)).is_err());
        assert!(VerifyMembers::parse(r#"{"tenantId":"team","userIds":["user","user"]}"#).is_err());
        assert!(VerifyMembers::parse(r#"{"tenantId":"team","userIds":["bad/id"]}"#).is_err());
        assert!(
            VerifyMembers::parse(r#"{"tenantId":"team","userIds":["user"],"all":true}"#).is_err()
        );
    }
}
