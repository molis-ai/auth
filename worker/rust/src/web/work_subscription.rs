//! A narrow Auth console bridge. The session, tenant and current management role
//! are resolved here. Neither browser credentials nor caller headers reach Work.
use super::upstream::Reply;
use crate::core::http::{Failure, Result, bounded_stream, ensure, valid_id};
use crate::core::identity::Auth;
use serde::Deserialize;
use serde_json::{Value, json};
use worker::{Headers, Method, Request, RequestInit, RequestRedirect};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Acknowledgement {
    notice_id: String,
}

pub(super) async fn forward(
    a: &Auth,
    access: &str,
    body: Option<&str>,
    ack: bool,
) -> Result<Reply> {
    let url = a.http()?.url()?;
    let mut kind = None;
    let mut id = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "ownerKind" if kind.is_none() => kind = Some(value),
            "ownerId" if id.is_none() => id = Some(value),
            _ => return Err(Failure::invalid_request()),
        }
    }
    let kind = kind.as_deref().ok_or_else(Failure::invalid_request)?;
    let id = id.as_deref().ok_or_else(Failure::invalid_request)?;
    ensure(
        matches!(kind, "USER" | "TENANT") && valid_id(id),
        400,
        "INVALID_REQUEST",
    )?;
    let mut message = json!({"ownerKind":kind,"ownerId":id});
    if ack {
        let notice: Acknowledgement =
            serde_json::from_str(body.ok_or_else(Failure::invalid_request)?)?;
        ensure(
            !notice.notice_id.is_empty() && notice.notice_id.len() <= 256,
            400,
            "INVALID_REQUEST",
        )?;
        message["noticeId"] = json!(notice.notice_id);
    } else {
        ensure(body.is_none(), 400, "INVALID_REQUEST")?;
    }
    crate::internal::bridge::authorize_subscription(a, access, kind, id).await?;
    let unavailable = || Failure {
        status: 503,
        code: "WORK_UNAVAILABLE",
    };
    let key = a
        .env
        .secret("MOLIS_INTERNAL_SECRET")
        .map_err(|_| unavailable())?
        .to_string();
    ensure(!key.is_empty(), 503, "WORK_UNAVAILABLE")?;
    let headers = Headers::new();
    headers.set("Content-Type", "application/json")?;
    headers.set("X-Molis-Internal-Secret", &key)?;
    let mut init = RequestInit::new();
    init.with_headers(headers)
        .with_method(Method::Post)
        .with_redirect(RequestRedirect::Manual)
        .with_body(Some(message.to_string().into()));
    let request = Request::new_with_init(
        "https://work.internal/internal/subscription/lifecycle",
        &init,
    )?;
    let mut res = a
        .env
        .service("WORK_SUBSCRIPTION")
        .map_err(|_| unavailable())?
        .fetch_request(request)
        .await
        .map_err(|_| unavailable())?;
    ensure(res.status_code() == 200, 503, "WORK_UNAVAILABLE")?;
    let raw = bounded_stream(res.stream()?, 16384).await?;
    ensure(
        !raw.contains(&key) && !raw.contains(access),
        503,
        "WORK_UNAVAILABLE",
    )?;
    let data: Value = serde_json::from_str(&raw).map_err(|_| unavailable())?;
    ensure(
        data.is_object() && data.get("error").is_none(),
        503,
        "WORK_UNAVAILABLE",
    )?;
    Ok(Reply {
        status: 200,
        envelope: json!({"requestId":a.request_id,"data":data}),
    })
}
