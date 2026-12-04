//! Route typed Auth operations and decode public JSON requests at the HTTP boundary.
use crate::{
    account, audit, auth,
    core::{http::*, identity::Auth},
    platform, role_policy, team,
};
use serde_json::{Value, json};
use worker::{Method, Response};

pub(super) struct CallInput<'a> {
    pub path: &'a str,
    pub method: Method,
    pub body: Value,
}

const WRITE_ROUTES: &[(Method, &str)] =
    include!(concat!(env!("OUT_DIR"), "/central_json_routes.rs"));

pub(crate) async fn route(a: &mut Auth, path: &str, method: Method) -> Result<Response> {
    if auth::external_route(path) {
        return auth::external_login::browser(a, path, method).await;
    }
    if path == "/api/v1/role-policies" && method == Method::Get {
        return a.user_role_policies().await;
    }
    let body = if WRITE_ROUTES
        .iter()
        .any(|(verb, route)| *verb == method && matches_route_template(path, route))
    {
        let status = if platform::matches(path) || team::matches(path) || role_policy::matches(path)
        {
            400
        } else {
            415
        };
        ensure(is_json_content_type(a), status, "INVALID_REQUEST")?;
        let limit = if path == "/api/v1/users/me/profile" {
            200_000
        } else {
            16_384
        };
        serde_json::from_str(&bounded(a.http_mut()?, limit).await?)?
    } else {
        json!({})
    };
    let result = execute(a, CallInput { path, method, body }).await?;
    let response = json_response(json!({"data":result,"requestId":a.request_id}), 200)?;
    role_policy::apply_etag(a, path, &result, response)
}

async fn current_session(a: &Auth) -> Result<Value> {
    use auth::login_sessions::{self, ACCESS_USER_ID};
    use auth::management_access::first;
    let (digest, credential) =
        login_sessions::active_lookup(a, login_sessions::bearer(&a.header("Authorization")))?;
    let profile = a.s.statement(
        &format!("SELECT display_name FROM auth_user WHERE id={ACCESS_USER_ID}"),
        vec![digest.clone().into()],
    )?;
    let mut rows = a.s.batch_read(vec![credential, profile]).await?.into_iter();
    let (session, _) =
        login_sessions::active_result(a, first(&mut rows)?, digest, &a.header("Origin"))?;
    let mut view = login_sessions::view(&session);
    view["userId"] = session["user_id"].clone();
    view["issuer"] = json!(a.origin);
    view["displayName"] = first(&mut rows)?["display_name"].take();
    Ok(view)
}

pub(super) async fn execute(a: &Auth, input: CallInput<'_>) -> Result<Value> {
    let CallInput { path, method, body } = input;
    if path == "/api/v1/sessions/current" && method == Method::Get {
        current_session(a).await
    } else if role_policy::matches(path) {
        role_policy::route(a, path, method, body).await
    } else if platform::matches(path) {
        platform::route(a, path, method, body).await
    } else if audit::matches(path) {
        audit::route(a, path, method).await
    } else if team::matches(path) {
        team::route(a, path, method, body).await
    } else if account::matches(path) {
        account::route(a, path, method, body).await
    } else {
        auth::route(a, path, method, body).await
    }
}
