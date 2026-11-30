//! Post-commit team invitation email delivery and operational outcomes.
use serde_json::{Value, json};

use crate::core::{
    http::{Failure, Result, log_env, log_event, now},
    identity::Auth,
};

use super::{live_recipient_allowed, mail_delivery, mail_templates};

pub(crate) enum Notification {
    Sent,
    Skipped(&'static str),
}

pub(crate) async fn send_invitation_live(
    a: &Auth,
    kind: &Value,
    email: &str,
    tenant_name: &str,
    inviter_name: &str,
    expires_at: i64,
) -> Result<Notification> {
    let Some(content) =
        mail_templates::render_invitation(tenant_name, inviter_name, &a.origin, expires_at, now())
    else {
        return Ok(Notification::Skipped("expired"));
    };
    if !live_recipient_allowed(a, kind, "EMAIL", email)? {
        return Ok(Notification::Skipped("recipient_not_allowed"));
    }
    match a.rate("invite_notify", email, 10, 3_600_000).await {
        Ok(()) => {}
        Err(error) if error.code == "RATE_LIMITED" => {
            return Ok(Notification::Skipped("rate_limited"));
        }
        Err(error) => return Err(error),
    }
    mail_delivery::send_content(a, email, content).await?;
    Ok(Notification::Sent)
}

pub(crate) fn record(a: &Auth, channel: &'static str, started: i64, result: Result<Notification>) {
    let (outcome, reason, error_code) = match result {
        Ok(Notification::Sent) => ("sent", None, None),
        Ok(Notification::Skipped(reason)) => ("skipped", Some(reason), None),
        Err(Failure { code, .. }) => ("failed", None, Some(code)),
    };
    log_event(
        "auth.invitation.notify",
        log_env(&a.env),
        &a.request_id,
        [
            ("channel", json!(channel)),
            ("outcome", json!(outcome)),
            ("reason", json!(reason)),
            ("error_code", json!(error_code)),
            ("duration_ms", json!((now() - started).max(0))),
        ],
        error_code.is_some(),
    );
}
