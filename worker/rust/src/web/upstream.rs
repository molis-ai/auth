//! Same-origin mounts for authenticated upstream requests.
use crate::core::{http::*, identity::Auth};
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;
use worker::{Response, web_sys};

#[wasm_bindgen(module = "/src/runtime/internal-transport.js")]
extern "C" {
    #[wasm_bindgen(catch, js_name = upstreamFetch)]
    async fn upstream_fetch(
        env: &JsValue,
        input: &JsValue,
    ) -> std::result::Result<web_sys::Response, JsValue>;
}

pub(crate) struct Mount {
    prefix: &'static str,
    service: &'static str,
    pub(crate) log_route: &'static str,
    unavailable: &'static str,
    unavailable_message: &'static str,
    admin: bool,
}

const MOUNTS: &[Mount] = &[
    Mount {
        prefix: "/api/account/work",
        service: "WORK_SUBSCRIPTION",
        log_route: "/api/account/work/subscription/lifecycle",
        unavailable: "WORK_UNAVAILABLE",
        unavailable_message: "Work service unavailable",
        admin: false,
    },
    Mount {
        prefix: "/api/account/billing",
        service: "BILLING",
        log_route: "/api/account/billing/*",
        unavailable: "BILLING_UNAVAILABLE",
        unavailable_message: "Billing service unavailable",
        admin: false,
    },
    Mount {
        prefix: "/api/account/platform/billing",
        service: "BILLING",
        log_route: "/api/account/platform/billing/*",
        unavailable: "BILLING_UNAVAILABLE",
        unavailable_message: "Billing service unavailable",
        admin: true,
    },
];

impl Mount {
    fn suffix<'a>(&self, path: &'a str) -> Option<&'a str> {
        path.strip_prefix(self.prefix)
            .filter(|suffix| suffix.is_empty() || suffix.starts_with('/'))
    }

    fn unavailable(&self) -> Failure {
        Failure {
            status: 503,
            code: self.unavailable,
        }
    }

    pub(crate) fn error_response(
        &self,
        mut failure: Failure,
        id: &str,
    ) -> worker::Result<Response> {
        let message = match failure.code {
            "LOGIN_REQUIRED" | "INVALID_CREDENTIALS" | "UNAUTHENTICATED" => {
                failure.code = "UNAUTHENTICATED";
                "Authentication required"
            }
            "UNIFIED_CONFIGURATION_INVALID" => {
                failure.code = "AUTH_UNAVAILABLE";
                "Identity service unavailable"
            }
            "AUTH_UNAVAILABLE" => "Identity service unavailable",
            "INVALID_REQUEST" => "Invalid request",
            "SESSION_EXPIRED" => "Session expired",
            "FORBIDDEN" => "Access denied",
            "NOT_FOUND" => "Resource not found",
            "METHOD_NOT_ALLOWED" => "Method not allowed",
            "VERSION_CONFLICT" => "Concurrent update",
            code if code == self.unavailable => self.unavailable_message,
            _ => "Request failed",
        };
        json_response(
            json!({"error":{"code":failure.code,"message":message},"requestId":id}),
            failure.status,
        )
    }
}

pub(crate) fn mount(path: &str) -> Option<&'static Mount> {
    MOUNTS.iter().find(|mount| mount.suffix(path).is_some())
}

pub(super) struct Target<'a> {
    mount: &'static Mount,
    suffix: &'a str,
    method: String,
    admin_route: Option<&'static str>,
}

impl<'a> Target<'a> {
    pub(super) fn parse(path: &'a str, method: impl FnOnce() -> String) -> Result<Option<Self>> {
        let Some((mount, suffix)) = MOUNTS.iter().find_map(|m| m.suffix(path).map(|s| (m, s)))
        else {
            return Ok(None);
        };
        ensure(
            suffix.len() > 1
                && !suffix.contains("//")
                && suffix
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"/-._~".contains(&c))
                && !suffix.split('/').any(|part| matches!(part, "." | "..")),
            404,
            "NOT_FOUND",
        )?;
        let method = method();
        let admin_route = if mount.service == "WORK_SUBSCRIPTION" {
            let allowed = match suffix {
                "/subscription/lifecycle" => "GET",
                "/subscription/lifecycle/ack" => "POST",
                _ => {
                    return Err(Failure {
                        status: 404,
                        code: "NOT_FOUND",
                    });
                }
            };
            ensure(method == allowed, 405, "METHOD_NOT_ALLOWED")?;
            None
        } else if mount.admin {
            let (allowed, route) = admin_route(suffix).ok_or(Failure {
                status: 404,
                code: "NOT_FOUND",
            })?;
            ensure(method == allowed, 405, "METHOD_NOT_ALLOWED")?;
            Some(route)
        } else {
            ensure(
                matches!(method.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE"),
                405,
                "METHOD_NOT_ALLOWED",
            )?;
            None
        };
        Ok(Some(Self {
            mount,
            suffix,
            method,
            admin_route,
        }))
    }

    pub(super) async fn body(a: &mut Auth) -> Result<Option<String>> {
        if a.http()?.inner().body().is_none() {
            return Ok(None);
        }
        let body = bounded(a.http_mut()?, 16 * 1024).await?;
        if body.is_empty() {
            return Ok(None);
        }
        ensure(is_json_content_type(a), 400, "INVALID_REQUEST")?;
        // Keep the original JSON, including duplicate keys, for the upstream parser.
        serde_json::from_str::<Value>(&body)?;
        Ok(Some(body))
    }

    pub(super) async fn call(&self, a: &Auth, access: &str, body: Option<&str>) -> Result<Reply> {
        let started = now();
        let result = self.call_inner(a, access, body).await;
        let (status, error_code) = match &result {
            Ok(reply) => (reply.status, reply.error_code().unwrap_or("none")),
            Err(failure) => (failure.status, failure.code),
        };
        log_event(
            "auth.upstream.request",
            log_env(&a.env),
            &a.request_id,
            [
                (
                    "upstream",
                    json!(if self.mount.service == "WORK_SUBSCRIPTION" {
                        "molis-work"
                    } else {
                        "molis-billing"
                    }),
                ),
                (
                    "route",
                    json!(if self.mount.service == "WORK_SUBSCRIPTION" {
                        self.mount.log_route
                    } else {
                        self.admin_route
                            .unwrap_or_else(|| billing_route(self.suffix))
                    }),
                ),
                ("method", json!(self.method)),
                ("status", json!(status)),
                ("error_code", json!(error_code)),
                (
                    "outcome",
                    json!(if status < 400 { "success" } else { "failed" }),
                ),
                ("duration_ms", json!((now() - started).max(0))),
            ],
            status >= 500,
        );
        result
    }

    async fn call_inner(&self, a: &Auth, access: &str, body: Option<&str>) -> Result<Reply> {
        let key = a.http()?.headers().get("Idempotency-Key")?;
        ensure(key.as_deref().is_none_or(valid_id), 400, "INVALID_REQUEST")?;
        ensure(token(access), 401, "SESSION_EXPIRED")?;
        if self.mount.service == "WORK_SUBSCRIPTION" {
            return super::work_subscription::forward(a, access, body, self.method == "POST").await;
        }
        let path = if let Some(route) = self.admin_route {
            let write = self.method != "GET";
            ensure(!write || key.is_some(), 400, "INVALID_REQUEST")?;
            ensure(
                write || a.http()?.inner().body().is_none(),
                400,
                "INVALID_REQUEST",
            )?;
            let identity = crate::internal::bridge::authorize_billing(a, access).await?;
            if write {
                // Billing rechecks the session and records the actual mutation with
                // its own transaction. Record the authorized forwarding attempt here.
                log_event(
                    "auth.billing.admin.authorized",
                    log_env(&a.env),
                    &a.request_id,
                    [
                        ("actor_user_id", identity["userId"].clone()),
                        ("route", json!(route)),
                        ("target", json!(self.suffix)),
                        ("method", json!(self.method)),
                    ],
                    false,
                );
            }
            format!("/internal/v1/admin{}", self.suffix)
        } else {
            format!("/api/v1{}", self.suffix)
        };
        let mut input = json!({
            "service": self.mount.service, "path": path,
            "method": self.method, "requestId": a.request_id, "accessToken": access,
        });
        if let Some(query) = a.http()?.url()?.query() {
            input["query"] = json!(query);
        }
        if let Some(body) = body {
            input["body"] = json!(body);
            input["contentType"] = json!(a.header("Content-Type"));
        }
        if let Some(key) = key {
            input["idempotencyKey"] = json!(key);
        }
        let unavailable = || self.mount.unavailable();
        let input = js_sys::JSON::parse(&input.to_string()).map_err(|_| unavailable())?;
        let mut response = Response::from(
            upstream_fetch(a.env.as_ref(), &input)
                .await
                .map_err(|_| unavailable())?,
        );
        let status = response.status_code();
        let stream = response.stream().map_err(|_| unavailable())?;
        let raw = bounded_stream(stream, 256 * 1024)
            .await
            .map_err(|_| unavailable())?;
        let mut data: Value = serde_json::from_str(&raw).map_err(|_| unavailable())?;
        let shared = a
            .env
            .secret("MOLIS_INTERNAL_SECRET")
            .ok()
            .map(|s| s.to_string());
        let contains_credentials = |value: &str| {
            value.contains(access)
                || shared
                    .as_deref()
                    .is_some_and(|secret| !secret.is_empty() && value.contains(secret))
        };
        fn contains_value(value: &Value, contains: &impl Fn(&str) -> bool) -> bool {
            match value {
                Value::Object(map) => map
                    .iter()
                    .any(|(key, value)| contains(key) || contains_value(value, contains)),
                Value::Array(items) => items.iter().any(|item| contains_value(item, contains)),
                Value::String(text) => contains(text),
                Value::Number(number) => contains(&number.to_string()),
                _ => false,
            }
        }
        let envelope = match status {
            200..=299 if data["data"].is_object() && data.get("error").is_none() => {
                let data = data["data"].take();
                ensure(
                    !contains_value(&data, &contains_credentials),
                    503,
                    self.mount.unavailable,
                )?;
                json!({"data":data,"requestId":a.request_id})
            }
            400..=599 if data.get("data").is_none() => {
                let code = data["error"]["code"]
                    .as_str()
                    .filter(|code| valid_code(code) && !contains_credentials(code))
                    .ok_or_else(unavailable)?;
                if status == 503 && code == "UPSTREAM_UNAVAILABLE" {
                    return Err(unavailable());
                }
                let message: String = data["error"]["message"]
                    .as_str()
                    .filter(|message| {
                        !contains_credentials(message) && !message.contains("Bearer ")
                    })
                    .unwrap_or_default()
                    .chars()
                    .filter(|c| !c.is_control() && !matches!(c, '<' | '>'))
                    .take(256)
                    .collect();
                let message = message.trim();
                json!({"error":{"code":code,"message":if message.is_empty() { "Request failed" } else { message }},"requestId":a.request_id})
            }
            _ => return Err(unavailable()),
        };
        Ok(Reply { status, envelope })
    }
}

fn admin_route(suffix: &str) -> Option<(&'static str, &'static str)> {
    let id = |value: &str| valid_id(value) && !matches!(value, "." | "..");
    let month = |value: &str| {
        value.len() == 7
            && value.as_bytes()[4] == b'-'
            && value[..4].bytes().all(|b| b.is_ascii_digit())
            && &value[..4] != "0000"
            && matches!(
                &value[5..],
                "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09" | "10" | "11" | "12"
            )
    };
    Some(match suffix.split('/').collect::<Vec<_>>().as_slice() {
        ["", "overview"] => ("GET", "/internal/v1/admin/overview"),
        ["", "statements", value] if month(value) => {
            ("PUT", "/internal/v1/admin/statements/{month}")
        }
        ["", "pricing"] => ("GET", "/internal/v1/admin/pricing"),
        ["", "orders"] => ("GET", "/internal/v1/admin/orders"),
        ["", "orders", value] if id(value) => ("GET", "/internal/v1/admin/orders/{id}"),
        ["", "orders", value, "refund"] if id(value) => {
            ("POST", "/internal/v1/admin/orders/{id}/refund")
        }
        ["", "calls"] => ("GET", "/internal/v1/admin/calls"),
        ["", "calls", value] if id(value) => ("GET", "/internal/v1/admin/calls/{attemptId}"),
        ["", "abuse"] => ("GET", "/internal/v1/admin/abuse"),
        ["", "abuse", value, "release"] if id(value) => {
            ("POST", "/internal/v1/admin/abuse/{id}/release")
        }
        _ => return None,
    })
}

fn billing_route(suffix: &str) -> &'static str {
    const ROLES: &[(&str, &str)] = &[
        ("/catalog/plans", "/api/v1/catalog/plans"),
        ("/seats", "/api/v1/seats"),
        ("/seats/{id}/revoke", "/api/v1/seats/{id}/revoke"),
        ("/subscriptions", "/api/v1/subscriptions"),
        ("/orders", "/api/v1/orders"),
        ("/orders/{id}", "/api/v1/orders/{id}"),
        ("/orders/{id}/mock-pay", "/api/v1/orders/{id}/mock-pay"),
        ("/orders/{id}/refund", "/api/v1/orders/{id}/refund"),
        ("/credits/balance", "/api/v1/credits/balance"),
        ("/credits/ledger", "/api/v1/credits/ledger"),
        ("/entitlements/check", "/api/v1/entitlements/check"),
    ];
    ROLES
        .iter()
        .find_map(|(pattern, route)| matches_route_template(suffix, pattern).then_some(*route))
        .unwrap_or("unmatched")
}

fn valid_code(code: &str) -> bool {
    (2..=64).contains(&code.len())
        && code.as_bytes()[0].is_ascii_uppercase()
        && code
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

pub(super) struct Reply {
    pub(super) status: u16,
    pub(super) envelope: Value,
}
impl Reply {
    pub(super) fn error_code(&self) -> Option<&str> {
        self.envelope["error"]["code"].as_str()
    }

    pub(super) fn response(self) -> Result<Response> {
        Ok(json_response(self.envelope, self.status)?)
    }
}
