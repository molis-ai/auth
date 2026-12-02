use crate::{
    auth::management_access::{Action, Service},
    core::security::uuid,
    core::{http::*, identity::Auth},
};
use serde_json::{Value, json};
use worker::D1PreparedStatement;

pub(crate) fn diff(before: &Value, after: &Value, fields: &[&str]) -> Vec<Value> {
    fn brief(value: &Value) -> Value {
        match value {
            Value::Null => Value::Null,
            Value::String(s) => json!(s.chars().take(1000).collect::<String>()),
            _ => json!(value.to_string().chars().take(1000).collect::<String>()),
        }
    }
    fields
        .iter()
        .filter(|&&key| before[key] != after[key])
        .map(|&key| json!({"field":key,"before":brief(&before[key]),"after":brief(&after[key])}))
        .collect()
}

pub(crate) fn success(
    service: &Service<'_>,
    action: &Action,
    tenant: Value,
    kind: &str,
    target: &Value,
    reason: &Value,
    summary: Value,
) -> Result<D1PreparedStatement> {
    ensure(
        target.is_string() && (kind != "TENANT" || tenant == *target),
        503,
        "AUTH_UNAVAILABLE",
    )?;
    service.a.s.statement(
        "INSERT INTO auth_management_audit(id,actor_user_id,client_id,tenant_id,operation,target_type,target_id,outcome,reason,change_summary,request_id,occurred_at)
         VALUES (?,?,?,?,?,?,?,'SUCCESS',?,?,?,?)",
        vec![
            uuid().into(), service.user(), service.s["client_id"].clone(), tenant,
            action.op.into(), kind.into(), target.clone(), reason.clone(),
            summary.to_string().into(), service.a.request_id.clone().into(), now().into(),
        ],
    )
}

// Account security events share the audit transaction with management events.
// Their contents are reserved for service diagnostics.
pub(crate) fn account(
    a: &Auth,
    operation: &str,
    user: Value,
    client: &Value,
    summary: Value,
) -> Result<D1PreparedStatement> {
    let summary = if summary.is_null() {
        Value::Null
    } else {
        summary.to_string().into()
    };
    a.s.statement(
        "INSERT INTO auth_management_audit(id,actor_user_id,client_id,operation,target_type,target_id,outcome,change_summary,request_id,occurred_at)
         VALUES (?,?,?,?,'ACCOUNT_SECURITY',?,'SUCCESS',?,?,?)",
        vec![uuid().into(), user.clone(), client.clone(), operation.into(), user, summary, a.request_id.clone().into(), now().into()],
    )
}

pub(crate) fn denied(
    s: &Service<'_>,
    action: &Action,
    body: &Value,
    code: &str,
) -> Result<D1PreparedStatement> {
    let (kind, target) = match action.op {
        "user.status" | "user.email" | "permission.set" => ("USER", action.id.as_str()),
        "role_policy.update" => ("ROLE_POLICY", action.id.as_str()),
        "application.create" => ("APPLICATION", s.a.request_id.as_str()),
        "application.update" => ("APPLICATION", action.id.as_str()),
        "client.create" => (
            "CLIENT",
            body["clientId"]
                .as_str()
                .ok_or_else(Failure::invalid_request)?,
        ),
        "client.update" => ("CLIENT", action.id.as_str()),
        "tenant.create" => ("TENANT", s.a.request_id.as_str()),
        "tenant.disable" | "tenant.enable" | "tenant.platform-transfer-owner" => {
            ("TENANT", action.tenant_id.as_str())
        }
        _ => return Err(Failure::unavailable()),
    };
    // A refused attempt can name a nonexistent tenant. Keep that target in
    // target_id and populate the optional FK only when the team exists.
    s.a.s.statement("INSERT INTO auth_management_audit(id,actor_user_id,client_id,tenant_id,operation,target_type,target_id,outcome,reason,change_summary,request_id,occurred_at)
        VALUES (?,?,?,(SELECT id FROM auth_tenant WHERE id=?),?,?,?,'DENIED',?,?,?,?)",
        vec![uuid().into(),s.user(),s.s["client_id"].clone(),action.tenant_id.clone().into(),action.op.into(),kind.into(),target.into(),
             body["reason"].as_str().map(|s|s.chars().take(500).collect::<String>()).into(),json!({"code":code}).to_string().into(),s.a.request_id.clone().into(),now().into()])
}
