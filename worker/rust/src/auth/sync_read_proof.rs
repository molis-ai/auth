use crate::{auth::login_sessions, core::http::*, core::identity::Auth};
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;
use worker::{Env, Method, Response};

#[wasm_bindgen(module = "/src/runtime/sync-read-proof.js")]
extern "C" {
    #[wasm_bindgen(catch, js_name = signSyncReadProof)]
    async fn sign(
        key: &str,
        payload: &str,
        previous: Option<String>,
    ) -> std::result::Result<JsValue, JsValue>;
    #[wasm_bindgen(catch, js_name = syncReadJwks)]
    async fn public_jwks(
        key: &str,
        previous: Option<String>,
    ) -> std::result::Result<JsValue, JsValue>;
}

fn configuration() -> Failure {
    Failure {
        status: 503,
        code: "SYNC_SIGNING_UNAVAILABLE",
    }
}

struct Keys {
    current: String,
    previous: Option<String>,
}

impl Keys {
    fn load(env: &Env) -> Result<Option<Self>> {
        let previous = env
            .secret("SYNC_READ_PREVIOUS_PUBLIC_JWK")
            .ok()
            .map(|v| v.to_string());
        let required = env
            .var("SYNC_READ_SIGNING_ENABLED")
            .is_ok_and(|v| v.to_string() == "true")
            || previous.is_some();
        match env.secret("SYNC_READ_SIGNING_JWK") {
            Ok(key) => Ok(Some(Self {
                current: key.to_string(),
                previous,
            })),
            Err(_) if required => Err(configuration()),
            Err(_) => Ok(None),
        }
    }

    async fn jwks(self) -> Result<Value> {
        let json = public_jwks(&self.current, self.previous)
            .await
            .map_err(|_| configuration())?
            .as_string()
            .ok_or_else(configuration)?;
        serde_json::from_str(&json).map_err(|_| configuration())
    }
}

pub(crate) async fn check_readiness(env: &Env) -> Result<()> {
    if let Some(keys) = Keys::load(env)? {
        keys.jwks().await?;
    }
    Ok(())
}

pub(crate) fn matches(path: &str) -> bool {
    matches!(
        path,
        "/.well-known/molis-sync-jwks.json" | "/api/v1/auth/sync-read-proof"
    )
}

pub(crate) async fn route(a: &Auth, path: &str, method: Method) -> Result<Response> {
    ensure(method == Method::Get, 405, "METHOD_NOT_ALLOWED")?;
    let keys = Keys::load(&a.env)?.ok_or(Failure {
        status: 404,
        code: "NOT_FOUND",
    })?;
    if path == "/.well-known/molis-sync-jwks.json" {
        let mut response = json_response(keys.jwks().await?, 200)?;
        response
            .headers_mut()
            .set("Cache-Control", "public, max-age=60")?;
        return Ok(response);
    }
    a.rate_ip("auth:sync-read-proof", 120).await?;
    issue(a, keys).await
}

pub(crate) async fn issue_internal(a: &Auth) -> Result<Response> {
    let keys = Keys::load(&a.env)?.ok_or_else(configuration)?;
    issue(a, keys).await
}

async fn issue(a: &Auth, keys: Keys) -> Result<Response> {
    let (session, client) = login_sessions::active(a).await?;
    let issued = now() / 1000;
    let expires = (issued + 30).min(number(&session, "access_expires_at") / 1000);
    ensure(expires > issued, 401, "SESSION_EXPIRED")?;
    let payload = json!({
        "iss": a.origin, "aud": client["application_id"], "sub": session["user_id"],
        "iat": issued, "exp": expires, "token_sha256": session["access_hash"],
        "scope": "molis-sync:read"
    });
    let proof = sign(&keys.current, &payload.to_string(), keys.previous)
        .await
        .map_err(|_| configuration())?
        .as_string()
        .ok_or_else(configuration)?;
    Ok(json_response(json!({"data":{"proof":proof}}), 200)?)
}
