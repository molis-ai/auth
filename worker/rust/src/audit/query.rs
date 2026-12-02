use crate::core::management_protocol::{PageFilters, PageOrder};
use crate::{
    auth::login_sessions,
    auth::management_access::{self, Access, Action, Read},
    core::http::*,
    core::identity::Auth,
};
use serde_json::{Value, json};
use worker::Method;

pub(crate) const SOURCE: &str = "SELECT a.*, u.display_name actor_display_name, s.name tenant_name
         FROM auth_management_audit a
         LEFT JOIN auth_user u ON u.id=a.actor_user_id
         LEFT JOIN auth_tenant s ON s.id=a.tenant_id";
pub(crate) fn audit_view(r: &Value) -> Result<Value> {
    let changes = if r["change_summary"].is_null() {
        Value::Null
    } else {
        let summary: Value = stored_json(r, "change_summary")?;
        ensure(summary.is_object(), 503, "AUTH_UNAVAILABLE")?;
        if r["outcome"] == "DENIED" && summary["code"].is_string() {
            json!([])
        } else {
            summary["changes"].clone()
        }
    };
    Ok(
        json!({"auditEventId":r["id"],"actorUserId":r["actor_user_id"],"operation":r["operation"],"target":{"kind":r["target_type"],"id":r["target_id"]},"tenantId":r["tenant_id"],"occurredAt":iso(&r["occurred_at"]),"result":if r["outcome"]=="SUCCESS"{"SUCCEEDED"}else{"DENIED"},"changes":changes,"reason":r["reason"],"requestId":r["request_id"],"actorDisplayName":r["actor_display_name"],"tenantName":r["tenant_name"]}),
    )
}
fn audit_timestamp(value: &str) -> Result<i64> {
    use std::sync::LazyLock;
    static RFC3339: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"^([0-9]{4}-[0-9]{2}-[0-9]{2}[Tt][0-9]{2}:[0-9]{2}:[0-9]{2})(?:\.[0-9]+)?(?:[Zz]|[+-][0-9]{2}:[0-9]{2})$")
            .expect("audit timestamp pattern")
    });
    let captures = RFC3339
        .captures(value)
        .ok_or_else(Failure::invalid_request)?;
    shape(
        "Timestamp",
        &json!(format!("{}Z", captures[1].to_ascii_uppercase())),
    )?;
    let timestamp = js_sys::Date::parse(value);
    ensure(timestamp.is_finite(), 400, "INVALID_REQUEST")?;
    Ok(timestamp as i64)
}

fn audit_page(a: &Auth, action: &Action) -> Result<Read> {
    let platform = action.op == "audit.platform-list";
    let keys: &[&str] = if platform {
        &[
            "tenantId",
            "category",
            "operation",
            "actorUserId",
            "targetId",
            "result",
            "from",
            "to",
            "q",
        ]
    } else {
        &[]
    };
    let mut filters = PageFilters::parse(a, keys)?;
    if !platform {
        filters.bind("a.tenant_id=?", [json!(action.tenant_id)]);
    }
    if let Some(tenant) = filters.values["tenantId"].as_str() {
        let tenant = json!(tenant);
        shape("Id", &tenant)?;
        filters.bind("a.tenant_id=?", [tenant]);
    }
    for (key, column) in [
        ("operation", "a.operation"),
        ("actorUserId", "a.actor_user_id"),
        ("targetId", "a.target_id"),
    ] {
        if let Some(value) = filters
            .values
            .get(key)
            .filter(|value| !value.is_null())
            .cloned()
        {
            shape("Id", &value)?;
            filters.bind(format!("{column}=?"), [value]);
        }
    }
    if let Some(category) = filters.values["category"].as_str() {
        let predicate = match category {
            "account" => "a.target_type = 'USER'",
            "tenant" => "a.target_type IN ('TENANT','MEMBERSHIP','INVITATION','TRANSFER')",
            "app" => "a.target_type IN ('APPLICATION','CLIENT','ROLE_POLICY')",
            _ => return Err(Failure::invalid_request()),
        };
        filters.bind(predicate, []);
    }
    if let Some(result) = filters.values["result"].as_str() {
        let outcome = match result {
            "SUCCEEDED" => "SUCCESS",
            "DENIED" => "DENIED",
            _ => return Err(Failure::invalid_request()),
        };
        filters.bind("a.outcome=?", [json!(outcome)]);
    }
    filters.bind(
        "a.target_type NOT IN ('ACCOUNT_SECURITY','LOCAL_BOOTSTRAP')",
        [],
    );
    let date = |key| {
        filters.values[key]
            .as_str()
            .map(audit_timestamp)
            .transpose()
    };
    let (from, to) = (date("from")?, date("to")?);
    if let Some(from) = from {
        ensure(to.is_none_or(|to| from <= to), 400, "INVALID_REQUEST")?;
        filters.bind("a.occurred_at>=?", [json!(from)]);
    }
    if let Some(to) = to {
        filters.bind("a.occurred_at<=?", [json!(to)]);
    }
    filters.search(&[
        "a.id",
        "a.operation",
        "a.actor_user_id",
        "a.target_id",
        "a.tenant_id",
        "a.reason",
        "u.display_name",
        "s.name",
    ])?;
    let source = if filters.values["category"].is_string()
        && filters.values["tenantId"].is_null()
        && filters.values["operation"].is_null()
    {
        SOURCE.replace(
            "auth_management_audit a",
            "auth_management_audit a INDEXED BY ix_management_audit_mgmt_target_type_time",
        )
    } else {
        SOURCE.to_owned()
    };
    Ok(filters
        .source_page(&source, audit_view, PageOrder::TimeDesc("occurred_at"))
        .into())
}

pub fn matches(path: &str) -> bool {
    path == "/api/v1/platform/audit-events"
        || path.starts_with("/api/v1/platform/audit-events/")
        || (path.starts_with("/api/v1/tenants/") && path.ends_with("/audit-events"))
}

pub async fn route(a: &Auth, path: &str, method: Method) -> Result<Value> {
    let parts: Vec<_> = path.trim_start_matches('/').split('/').collect();
    let (op, tenant_id, access) = match (parts.as_slice(), method) {
        (["api", "v1", "platform", "audit-events"], Method::Get) => {
            ("audit.platform-list", "", Access::Permission("AUDIT_READ"))
        }
        (["api", "v1", "tenants", tenant, "audit-events"], Method::Get) => (
            "audit.tenant-list",
            *tenant,
            crate::role_policy::team_access(a, "team.audit.read").await?,
        ),
        _ if path.starts_with("/api/v1/platform/audit-events/") => {
            return Err(Failure {
                status: 404,
                code: "NOT_FOUND",
            });
        }
        _ => {
            login_sessions::active(a).await?;
            return Err(Failure {
                status: 501,
                code: "UNIFIED_ACCOUNT_NOT_IMPLEMENTED",
            });
        }
    };
    let action = Action {
        op,
        path: path.into(),
        tenant_id: tenant_id.into(),
        id: String::new(),
        schema: None,
        capability: None,
    };
    management_access::read(a, &action, access, None, audit_page(a, &action)).await
}
