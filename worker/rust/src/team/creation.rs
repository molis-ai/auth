//! Trusted deployment policy controls new self-service tenants, never existing membership.
use crate::core::http::*;
use crate::core::security::uuid;
use serde_json::{Value, json};
use worker::Env;

pub fn parse(value: Option<&str>) -> Result<&'static str> {
    match value {
        None | Some("SELF_SERVICE") => Ok("SELF_SERVICE"),
        Some("PLATFORM_ONLY") => Ok("PLATFORM_ONLY"),
        _ => Err(Failure {
            status: 503,
            code: "UNIFIED_CONFIGURATION_INVALID",
        }),
    }
}

pub fn policy(env: &Env) -> Result<&'static str> {
    let value = env
        .var("TENANT_CREATION_POLICY")
        .ok()
        .map(|v| v.to_string());
    parse(value.as_deref())
}

pub(crate) fn create(
    s: &crate::auth::management_access::Service,
    b: &Value,
    owner: &Value,
) -> Result<crate::auth::management_access::Change> {
    ensure(!owner.is_null(), 404, "NOT_FOUND")?;
    let id = uuid();
    let member = uuid();
    let n = now();
    let name = name(&b["name"]).map_err(|_| Failure {
        status: 400,
        code: "INVALID_REQUEST",
    })?;
    let mut result =
        json!({"id":id,"name":name,"status":"ACTIVE","version":0,"owner_user_id":owner["id"]});
    let writes=vec![s.a.s.guard("EXISTS(SELECT 1 FROM auth_user WHERE id=? AND status='ACTIVE')",vec![owner["id"].clone()])?,s.a.s.statement("INSERT INTO auth_tenant(id,name,created_at,status,managed_by,managed_at,updated_at) VALUES (?,?,?,'ACTIVE',?,?,?)",vec![id.clone().into(),result["name"].clone(),n.into(),s.user(),n.into(),n.into()])?,s.a.s.statement("INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at) VALUES (?,?,?,'OWNER','ACTIVE',?)",vec![member.clone().into(),id.into(),owner["id"].clone(),n.into()])?];
    result["role"] = "OWNER".into();
    result["membership_id"] = member.into();
    result["membership_version"] = 0.into();
    result["created_at"] = n.into();
    result["updated_at"] = n.into();
    result["member_count"] = 1.into();
    result["owner_display_name"] = owner["display_name"].clone();
    result["owner_email"] = owner["email"].clone();
    Ok(crate::auth::management_access::Change {
        result,
        writes,
        target_user: owner["id"].clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_u_09_creation_defaults_to_self_service_and_rejects_unknown_policy() {
        assert_eq!(parse(None).unwrap(), "SELF_SERVICE");
        assert_eq!(parse(Some("SELF_SERVICE")).unwrap(), "SELF_SERVICE");
        assert_eq!(parse(Some("PLATFORM_ONLY")).unwrap(), "PLATFORM_ONLY");
        for value in ["", "self_service", "OPEN", " PLATFORM_ONLY"] {
            assert!(parse(Some(value)).is_err());
        }
    }
}
