//! Platform administration HTTP entry point.
mod applications;
mod clients;
mod permissions;
pub(crate) mod protocol;
mod tenants;
mod users;
use crate::core::{http::*, identity::Auth};
use serde_json::Value;
use worker::Method;

pub fn matches(path: &str) -> bool {
    [
        "/api/v1/platform/applications",
        "/api/v1/platform/clients",
        "/api/v1/platform/users",
        "/api/v1/platform/tenants",
        "/api/v1/platform/environments",
    ]
    .iter()
    .any(|p| path == *p || path.starts_with(&format!("{p}/")))
}

pub async fn route(a: &Auth, path: &str, method: Method, body: Value) -> Result<Value> {
    if path.starts_with("/api/v1/platform/tenants") {
        return tenants::route(a, path, method, body).await;
    }
    let parts: Vec<_> = path
        .trim_start_matches("/api/v1/platform/")
        .split('/')
        .collect();
    let action = match parts.as_slice() {
        ["users", _, "permissions", ..] => permissions::action(path, &parts, method)?,
        ["users", ..] => users::action(path, &parts, method)?,
        ["clients", ..] | ["applications", _, "clients", ..] => {
            clients::action(path, &parts, method)?
        }
        _ => applications::action(path, &parts, method)?,
    };
    protocol::validate_request(a, &action, &body)?;
    match action.op.split('.').next() {
        Some("application" | "environment") => applications::route(a, &action, &body).await,
        Some("client") => clients::route(a, &action, &body).await,
        Some("permission") => permissions::route(a, &action, &body).await,
        _ => users::route(a, &action, &body).await,
    }
}
