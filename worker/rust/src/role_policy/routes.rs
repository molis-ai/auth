use std::{rc::Rc, sync::LazyLock};

use serde_json::{Value, json};
use worker::{Method, Response};

use super::repository::{SELECT, select_all, select_scope, version_guard};
use crate::core::role_policy::{
    Published, TEAM, WORK, cache_rows, insert,
    model::{Definition, Grants, ROLES, SUBSCRIPTION, definition, definitions, grant},
    snapshot,
};
use crate::{
    audit,
    auth::{
        login_sessions::{self, ACCESS_USER_ID, bearer},
        management_access::{self as protocol, Action, MutationRunner, PreparedMutation},
    },
    core::{http::*, identity::Auth, security::hash},
};

const USER: &str = "/api/v1/role-policies";
const PLATFORM: &str = "/api/v1/platform/role-policies";
pub(super) const INTERNAL: &str = "/internal/v1/role-policies/";
const UPDATE: &str = "role_policy.update";

pub(crate) fn matches(path: &str) -> bool {
    path == USER
        || path == PLATFORM
        || path
            .strip_prefix(PLATFORM)
            .is_some_and(|part| part.starts_with('/'))
}

fn view(scope: &Definition, policy: &Published, platform: bool) -> Value {
    let capabilities: Vec<_> = scope
        .capabilities
        .iter()
        .map(|capability| {
            if platform {
                json!(capability)
            } else {
                json!({
                    "code": capability.code,
                    "name": capability.name,
                    "description": capability.description,
                    "allowDisabled": capability.allow_disabled,
                    "supportsSelf": capability.supports_self,
                })
            }
        })
        .collect();
    let mut result = json!({
        "scopeId": scope.scope_id, "name": scope.name, "description": scope.description, "capabilities": capabilities,
        "policyVersion": policy.version, "grants": policy.grants,
    });
    if platform {
        result["updatedAt"] = if policy.metadata["updated_at"].is_null() {
            Value::Null
        } else {
            iso(&policy.metadata["updated_at"])
        };
        result["updatedBy"] = policy.metadata["updated_by"].as_str().map_or(
            Value::Null,
            |id| json!({"userId": id, "displayName": policy.metadata["updated_by_name"]}),
        );
    }
    result
}

fn permission(a: &Auth, digest: &str, capability: &str) -> Result<worker::D1PreparedStatement> {
    a.s.statement(
        &format!("SELECT p.*,u.display_name FROM auth_platform_permission p JOIN auth_user u ON u.id=p.user_id WHERE p.user_id={ACCESS_USER_ID} AND p.permission=? AND p.status='ACTIVE'"),
        vec![digest.into(), capability.into()],
    )
}

async fn policies(a: &Auth, platform: bool) -> Result<Vec<Rc<Published>>> {
    let raw = a.header("Authorization");
    let (digest, credential) = login_sessions::active_lookup(a, bearer(&raw))?;
    let mut statements: Vec<_> = a.s.read_fence()?.into_iter().collect();
    let has_fence = !statements.is_empty();
    statements.push(credential);
    let cached: Option<Vec<_>> = if platform {
        None
    } else {
        definitions()
            .iter()
            .map(|scope| snapshot(&scope.scope_id))
            .collect()
    };
    if platform {
        statements.push(permission(a, &digest, "APPLICATION_READ")?);
        statements.push(a.s.statement(
            &format!("{SELECT} WHERE p.scope_id IN (?,?,?)"),
            vec![TEAM.into(), SUBSCRIPTION.into(), WORK.into()],
        )?);
    } else if cached.is_none() {
        statements.push(select_all(a)?);
    }
    let mut rows = a.s.batch_read(statements).await?.into_iter();
    if has_fence {
        ensure(
            !protocol::first(&mut rows)?.is_null(),
            409,
            "VERSION_CONFLICT",
        )?;
    }
    login_sessions::active_result(a, protocol::first(&mut rows)?, digest, &a.header("Origin"))?;
    if platform {
        ensure(!protocol::first(&mut rows)?.is_null(), 403, "FORBIDDEN")?;
        let rows = rows.next().ok_or_else(Failure::unavailable)?;
        return definitions()
            .iter()
            .map(|scope| {
                let row = rows
                    .iter()
                    .find(|row| row["scope_id"] == scope.scope_id)
                    .unwrap_or(&Value::Null);
                Published::from_row(scope, row).map(Rc::new)
            })
            .collect();
    }
    if let Some(cached) = cached {
        // A local publication may have completed while the credential was checked.
        return Ok(definitions()
            .iter()
            .zip(cached)
            .map(|(scope, saved)| snapshot(&scope.scope_id).unwrap_or(saved))
            .collect());
    }
    cache_rows(&rows.next().ok_or_else(Failure::unavailable)?)
}

fn list_view(policies: &[Rc<Published>], platform: bool) -> Value {
    let scopes: Vec<_> = definitions()
        .iter()
        .zip(policies)
        .map(|(scope, policy)| view(scope, policy, platform))
        .collect();
    json!({"scopes": scopes})
}

impl Auth {
    pub(crate) async fn user_role_policies(&self) -> Result<Response> {
        let policies = policies(self, false).await?;
        // Definitions and defaults can change on deploy without a D1 publication.
        static DICTIONARY_HASH: LazyLock<String> = LazyLock::new(|| {
            hash(include_str!(
                "../../../../contracts/unified-account/role-policies.json"
            ))
        });
        let versions = policies
            .iter()
            .map(|policy| policy.version.to_string())
            .collect::<Vec<_>>()
            .join("-");
        let etag = format!("W/\"{}-{versions}\"", *DICTIONARY_HASH);
        conditional(self, &etag, || {
            json_response(
                json!({"data":list_view(&policies, false),"requestId":self.request_id}),
                200,
            )
        })
    }
}

fn changes(scope: &Definition, before: &Grants, after: &Grants) -> Vec<Value> {
    scope
        .capabilities
        .iter()
        .flat_map(|item| {
            ROLES.into_iter().filter_map(|role| {
                let from = grant(before, role, &item.code);
                let to = grant(after, role, &item.code);
                (from != to).then(|| {
                    json!({
                        "field": format!("{}.{}", item.code, role.as_str()),
                        "capability": item.code, "role": role, "before": from, "after": to,
                    })
                })
            })
        })
        .collect()
}

async fn publish(a: &Auth, path: &str, scope: &'static Definition, body: Value) -> Result<Value> {
    let runner = MutationRunner::new(a)?;
    let action = Action {
        op: UPDATE,
        path: path.into(),
        id: scope.scope_id.clone(),
        tenant_id: String::new(),
        schema: None,
        capability: None,
    };
    shape("RolePolicyUpdateRequest", &body)?;
    ensure(
        body.get("reason")
            .is_none_or(|reason| reason.as_str().is_some_and(|s| !s.trim().is_empty())),
        400,
        "INVALID_REQUEST",
    )?;
    let mut snap = crate::platform::protocol::load(
        a,
        &runner,
        &action,
        "APPLICATION_WRITE",
        vec![select_scope(a, &scope.scope_id)?],
    )
    .await?;
    snap.authorize(&action, &body).await?;
    let service = &snap.service;
    let authority = &snap.permission;
    let policy = protocol::first(&mut snap.rows)?;
    let grants: Grants = serde_json::from_value(body["grants"].clone())?;
    if !scope.valid(&grants) {
        return Err(snap
            .denial(
                &action,
                &body,
                Failure {
                    status: 400,
                    code: "ROLE_POLICY_UNSAFE",
                },
            )
            .await);
    }
    if let Some(mut reply) = MutationRunner::replay_data(&snap.receipt, &body)? {
        return Ok(reply["data"].take());
    }
    let current = Published::from_row(scope, &policy)?;
    let version = current.version + 1;
    ensure(version <= 9_007_199_254_740_991, 409, "VERSION_CONFLICT")?;
    let summary = changes(scope, &current.grants, &grants);
    let updated_at = now();
    let published = Rc::new(Published {
        version,
        grants,
        metadata: json!({
            "updated_at": updated_at, "updated_by": service.user(),
            "updated_by_name": authority["display_name"],
        }),
    });
    let result = runner.run(
        async {
            ensure(body["expectedVersion"] == current.version, 409, "VERSION_CONFLICT")?;
            ensure(!summary.is_empty(), 400, "ROLE_POLICY_UNCHANGED")?;
            let mut writes = protocol::base(service)?;
            writes.extend([
                service.permission_guard(authority)?,
                crate::platform::protocol::charge(service,"platform:write")?,
                version_guard(a, &scope.scope_id, current.version)?,
                a.s.statement(
                    "INSERT INTO auth_role_permission_policy(scope_id,policy_version,grants_json,updated_by,updated_at)
                     VALUES(?,?,?,?,?) ON CONFLICT(scope_id) DO UPDATE SET policy_version=excluded.policy_version,
                       grants_json=excluded.grants_json,updated_by=excluded.updated_by,updated_at=excluded.updated_at",
                    vec![scope.scope_id.clone().into(), version.into(),
                        serde_json::to_string(&published.grants).map_err(|_| Failure::unavailable())?.into(),
                        service.user(), updated_at.into()],
                )?,
            ]);
            let audit = audit::success(service, &action, Value::Null, "ROLE_POLICY", &json!(scope.scope_id),
                &body["reason"], json!({"changes":summary}))?;
            let result = view(scope, &published, true);
            let receipt = protocol::receipt(service, &action, &body, &runner.key, &result)?;
            Ok(PreparedMutation { result, writes, audit, receipt })
        },
        async || {
            let current=crate::platform::protocol::load(a,&runner,&action,"APPLICATION_WRITE",vec![]).await?;
            current.authorize(&action,&body).await?;
            Ok(MutationRunner::replay_data(&current.receipt,&body)?.map(|mut value|value["data"].take()))
        },
        "VERSION_CONFLICT",
    ).await?;
    // A concurrent replay may already have returned a different snapshot. Only
    // publish the policy we constructed when it is the committed response.
    if result["policyVersion"] == version && result["grants"] == json!(published.grants) {
        insert(&scope.scope_id, published);
    }
    Ok(result)
}

pub(crate) async fn route(a: &Auth, path: &str, method: Method, body: Value) -> Result<Value> {
    match (path, method) {
        (USER, Method::Get) => Ok(list_view(&policies(a, false).await?, false)),
        (PLATFORM, Method::Get) => Ok(list_view(&policies(a, true).await?, true)),
        (path, Method::Patch) => {
            let scope = path
                .strip_prefix("/api/v1/platform/role-policies/")
                .and_then(definition)
                .ok_or_else(Failure::invalid_request)?;
            publish(a, path, scope, body).await
        }
        _ => Err(Failure {
            status: 405,
            code: "METHOD_NOT_ALLOWED",
        }),
    }
}

pub(crate) fn apply_etag(
    a: &Auth,
    path: &str,
    data: &Value,
    response: Response,
) -> Result<Response> {
    if a.http()?.method() != Method::Get {
        return Ok(response);
    }
    let platform = path
        .strip_prefix("/api/v1/platform/")
        .or_else(|| path.strip_prefix("/api/account/platform/"));
    let detail = platform.is_some_and(|p| {
        p.split_once('/').is_some_and(|(kind, id)| {
            matches!(kind, "users" | "applications" | "clients" | "tenants")
                && !id.is_empty()
                && !id.contains('/')
        })
    });
    let historical = if platform == Some("audit-events") {
        let q = a.query_values()?;
        q["cursor"].as_str().is_some_and(|s| !s.is_empty())
            || q["to"]
                .as_str()
                .is_some_and(|s| js_sys::Date::parse(s) < now() as f64)
    } else {
        false
    };
    let tenant_detail = path
        .strip_prefix("/api/v1/tenants/")
        .is_some_and(|id| !id.is_empty() && !id.contains('/') && data["membershipId"].is_string());
    if !detail
        && !tenant_detail
        && !historical
        && !matches!(
            path,
            USER | PLATFORM | "/api/account/role-policies" | "/api/account/platform/role-policies"
        )
    {
        return Ok(response);
    }
    let etag = format!("W/\"{}\"", hash(&data.to_string()));
    conditional(a, &etag, || Ok(response))
}

fn conditional(
    a: &Auth,
    etag: &str,
    response: impl FnOnce() -> worker::Result<Response>,
) -> Result<Response> {
    let header = a.header("If-None-Match");
    let value = etag.strip_prefix("W/").unwrap_or(etag);
    let mut response = if header
        .split(',')
        .map(str::trim)
        .any(|tag| tag == "*" || tag.strip_prefix("W/").unwrap_or(tag) == value)
    {
        Response::empty()?.with_status(304)
    } else {
        response()?
    };
    response.headers_mut().set("ETag", etag)?;
    response
        .headers_mut()
        .set("Cache-Control", "private, no-cache")?;
    Ok(response)
}

pub(crate) async fn internal(a: &Auth, path: &str) -> Result<Response> {
    ensure(a.unified_config.is_some(), 503, "AUTH_UNAVAILABLE")?;
    ensure(
        a.header("Authorization").is_empty() && a.header("Cookie").is_empty(),
        400,
        "INVALID_REQUEST",
    )?;
    let scope = path
        .strip_prefix(INTERNAL)
        .and_then(definition)
        .ok_or(Failure {
            status: 404,
            code: "NOT_FOUND",
        })?;
    let policy = match snapshot(&scope.scope_id) {
        Some(policy) => policy,
        None => {
            let row = a.s.first(select_scope(a, &scope.scope_id)?).await?;
            insert(&scope.scope_id, Rc::new(Published::from_row(scope, &row)?))
        }
    };
    conditional(a, &format!("\"v{}\"", policy.version), || {
        json_response(
            json!({"data":{"scopeId":scope.scope_id,"policyVersion":policy.version,"grants":policy.grants}}),
            200,
        )
    })
}
