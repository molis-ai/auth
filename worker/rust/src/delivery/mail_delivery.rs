//! Verification and notification email delivery; code verification remains in Auth's shared challenge service.
use crate::{
    core::http::*,
    core::identity::Auth,
    delivery::{
        Message,
        mail_templates::{self, MailContent},
    },
};
use serde_json::json;
use wasm_bindgen::prelude::*;
#[wasm_bindgen(module = "/src/runtime/aliyun.js")]
extern "C" {
    #[wasm_bindgen(catch, js_name = aliyunRpc)]
    async fn rpc(
        id: &str,
        secret: &str,
        action: &str,
        input: &str,
        request_id: &str,
        env: &str,
    ) -> std::result::Result<String, JsValue>;
}
fn unavailable() -> Failure {
    Failure {
        status: 503,
        code: "UPSTREAM_UNAVAILABLE",
    }
}
pub(crate) fn configured(a: &Auth) -> bool {
    ["ALIYUN_ACCESS_KEY_ID", "ALIYUN_ACCESS_KEY_SECRET"]
        .iter()
        .all(|k| a.env.secret(k).is_ok_and(|v| !v.to_string().is_empty()))
        && a.env
            .var("ALIYUN_MAIL_REGION")
            .is_ok_and(|v| v.to_string() == "cn-hangzhou")
        && a.env
            .var("ALIYUN_MAIL_ACCOUNT_NAME")
            .is_ok_and(|v| !v.to_string().is_empty())
}
pub(crate) async fn send(a: &Auth, m: &Message<'_>) -> Result<()> {
    ensure(m.expires > now(), 503, "UPSTREAM_UNAVAILABLE")?;
    let content = mail_templates::render(m.template, m.credential, m.expires, now())
        .ok_or_else(unavailable)?;
    send_content(a, m.target, content).await
}

pub(crate) async fn send_content(a: &Auth, target: &str, content: MailContent) -> Result<()> {
    let id = a
        .env
        .secret("ALIYUN_ACCESS_KEY_ID")
        .map_err(|_| unavailable())?
        .to_string();
    let secret = a
        .env
        .secret("ALIYUN_ACCESS_KEY_SECRET")
        .map_err(|_| unavailable())?
        .to_string();
    let account = a
        .env
        .var("ALIYUN_MAIL_ACCOUNT_NAME")
        .map_err(|_| unavailable())?
        .to_string();
    let region = a
        .env
        .var("ALIYUN_MAIL_REGION")
        .map_err(|_| unavailable())?
        .to_string();
    ensure(
        !id.is_empty() && !secret.is_empty() && region == "cn-hangzhou" && !account.is_empty(),
        503,
        "UPSTREAM_UNAVAILABLE",
    )?;
    let body = json!({"AccountName":account,"AddressType":1,"ReplyToAddress":"false","ToAddress":target,"FromAlias":content.sender_name,"Subject":content.subject,"TextBody":content.text});
    let reply = rpc(
        &id,
        &secret,
        "SingleSendMail",
        &body.to_string(),
        &a.request_id,
        log_env(&a.env),
    )
    .await
    .map_err(|_| unavailable())?;
    ensure(reply != "rate_limited", 429, "RATE_LIMITED")?;
    ensure(reply == "accepted", 503, "UPSTREAM_UNAVAILABLE")
}
