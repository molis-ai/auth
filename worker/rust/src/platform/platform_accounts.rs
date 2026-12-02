//! User availability and explicit platform grants.
use crate::core::management_protocol::{PageFilters, PageOrder};
use crate::{
    auth::management_access::{Action, Change, Context, Service},
    auth::management_access::{Lookup, Read},
    core::http::*,
    core::identity::Auth,
    core::security::uuid,
};
use serde_json::{Value, json};
use worker::Method;
pub(super) const USERS: &str = "SELECT u.id,u.display_name,u.status,(SELECT canonical_email FROM auth_user_email WHERE user_id=u.id ORDER BY id LIMIT 1) email,u.account_version version,(SELECT count(*) FROM auth_platform_permission p WHERE p.user_id=u.id AND p.status='ACTIVE') active_permission_count FROM auth_user u";
fn user_view(r: &Value) -> Value {
    json!({"userId":r["id"],"displayName":r["display_name"],"email":r["email"],"status":r["status"],"version":r["version"],"activePermissionCount":r["active_permission_count"]})
}
pub(super) fn permission_view(r: &Value) -> Value {
    json!({"userId":r["user_id"],"capability":r["permission"],"status":r["status"],"version":r["version"]})
}
pub fn action(path: &str, method: Method) -> Result<Action> {
    let p: Vec<_> = path.trim_start_matches('/').split('/').collect();
    let mut id = String::new();
    let mut capability = None;
    let (op, schema) = match (&p[2..], method) {
        (["platform", "users"], Method::Get) => ("user.list", None),
        (["platform", "users", u], Method::Get) => {
            id = (*u).into();
            ("user.get", None)
        }
        (["platform", "users", u, "email"], Method::Patch) => {
            id = (*u).into();
            ("user.email", Some("UserEmailRequest"))
        }
        (["platform", "users", u, "status"], Method::Patch) => {
            id = (*u).into();
            ("user.status", Some("UserStatusRequest"))
        }
        (["platform", "users", u, "permissions"], Method::Get) => {
            id = (*u).into();
            ("permission.list", None)
        }
        (["platform", "users", u, "permissions", cap], Method::Patch) => {
            id = (*u).into();
            capability = Some((*cap).to_owned());
            crate::core::http::shape("PlatformCapability", &json!(cap))?;
            ("permission.set", Some("PlatformPermissionRequest"))
        }
        _ => {
            return Err(Failure {
                status: 404,
                code: "NOT_FOUND",
            });
        }
    };
    if !id.is_empty() {
        crate::core::http::shape("Id", &json!(id))?;
    }
    Ok(Action {
        op,
        schema,
        path: path.into(),
        tenant_id: String::new(),
        capability,
        id,
    })
}
pub fn permission(a: &Action) -> &'static str {
    match a.op {
        "user.list" | "user.get" => "USER_READ",
        "user.status" => "USER_STATUS",
        "user.email" => "USER_EMAIL_WRITE",
        "permission.list" | "permission.set" => "PLATFORM_PERMISSION_WRITE",
        _ => unreachable!("only current user and permission operations reach this owner"),
    }
}
pub(super) fn user_guard(s: &Service<'_>, row: &Value) -> Result<worker::D1PreparedStatement> {
    s.a.s.guard(
        "EXISTS(SELECT 1 FROM auth_user u
         WHERE u.id=? AND u.status=? AND u.account_version=?)",
        vec![
            row["id"].clone(),
            row["status"].clone(),
            row["version"].clone(),
        ],
    )
}

pub fn user_page(a: &Auth) -> Result<Read> {
    let mut filters = PageFilters::parse(a, &["status", "q", "hasPermission", "capability"])?;
    filters.status(&["ACTIVE", "DISABLED"])?;
    if let Some(value) = filters.values["hasPermission"].as_str() {
        ensure(matches!(value, "true" | "false"), 400, "INVALID_REQUEST")?;
        let predicate = if value == "true" {
            "EXISTS"
        } else {
            "NOT EXISTS"
        };
        filters.bind(format!("{predicate} (SELECT 1 FROM auth_platform_permission p WHERE p.user_id=u.id AND p.status='ACTIVE')"),[]);
    }
    if let Some(cap) = filters.values.get("capability").cloned() {
        shape("PlatformCapability", &cap)?;
        filters.bind("EXISTS(SELECT 1 FROM auth_platform_permission p WHERE p.user_id=u.id AND p.status='ACTIVE' AND p.permission=?)",[cap]);
    }
    if let Some(q) = filters.keyword()? {
        let args = vec![json!(q); 3];
        filters.bind("(instr(lower(u.display_name),lower(?))>0 OR instr(lower(u.id),lower(?))>0
            OR EXISTS(SELECT 1 FROM auth_user_email e WHERE e.user_id=u.id AND instr(lower(e.canonical_email),lower(?))>0))", args);
    }
    Ok(filters
        .source_page(USERS, |row| Ok(user_view(row)), PageOrder::IdAsc)
        .into())
}
pub(super) fn user_with_permissions(action: &Action) -> (Lookup, Read) {
    let mut filters = PageFilters::empty();
    filters.bind("user_id=?", [json!(action.id)]);
    let section = crate::auth::management_access::Section {
        key: "permissions",
        size: 12,
        path: None,
        page: filters.source_page(
            "SELECT *,permission id FROM auth_platform_permission",
            |row| Ok(permission_view(row)),
            PageOrder::IdAsc,
        ),
    };
    (
        Lookup {
            sql: format!("{USERS} WHERE u.id=?"),
            id: action.id.clone(),
        },
        Read::Expanded(|ctx| Ok(user_view(&ctx.record)), vec![section]),
    )
}
pub fn read(action: &Action) -> (&'static str, Option<Lookup>, Read) {
    let user = || Lookup {
        sql: format!("{USERS} WHERE u.id=?"),
        id: action.id.clone(),
    };
    let (lookup, plan) = match action.op {
        "user.get" => (Some(user()), Read::Detail(|ctx| Ok(user_view(&ctx.record)))),
        "permission.list" => (
            Some(user()),
            Read::page(
                "SELECT *,permission id FROM auth_platform_permission WHERE user_id=?",
                vec![action.id.clone().into()],
                |row| Ok(permission_view(row)),
            ),
        ),
        _ => unreachable!("only current user and permission reads reach this owner"),
    };
    (permission(action), lookup, plan)
}
pub async fn change(s: &Service<'_>, a: &Action, c: &Context, b: &Value) -> Result<Change> {
    let n = now();
    let mut row = c.record.clone();
    let mut w = vec![];
    if a.op == "user.email" {
        ensure(
            b["expectedVersion"] == row["version"],
            409,
            "VERSION_CONFLICT",
        )?;
        let target = email(&b["email"])?;
        ensure(c.record["email_conflict"].is_null(), 409, "IDENTITY_IN_USE")?;
        w.push(s.a.s.statement(
            "DELETE FROM auth_user_email WHERE user_id=?",
            vec![a.id.clone().into()],
        )?);
        w.push(s.a.s.statement(
            "INSERT INTO auth_user_email(id,user_id,canonical_email,verified_at,created_at) VALUES (?,?,?,?,?)",
            vec![
                uuid().into(),
                a.id.clone().into(),
                target.clone().into(),
                n.into(),
                n.into(),
            ],
        )?);
        w.extend(crate::account::management::revoke_password(
            s.a, &a.id, None,
        )?);
        row["email"] = target.into();
        row["version"] = (number(&row, "version") + 1).into();
        return Ok(Change::new(user_view(&row), w));
    }
    if a.op == "user.status" {
        ensure(
            b["expectedVersion"] == row["version"],
            409,
            "VERSION_CONFLICT",
        )?;
        ensure(a.id != text(&s.s, "user_id"), 403, "FORBIDDEN")?;
        ensure(row["status"] != b["status"], 409, "VERSION_CONFLICT")?;
        if b["status"] == "DISABLED" {
            w.push(s.a.s.authorization_guard("NOT EXISTS(SELECT 1 FROM auth_platform_permission WHERE user_id=? AND permission='PLATFORM_PERMISSION_WRITE' AND status='ACTIVE') OR EXISTS(SELECT 1 FROM auth_platform_permission p JOIN auth_user u ON u.id=p.user_id WHERE p.user_id<>? AND p.permission='PLATFORM_PERMISSION_WRITE' AND p.status='ACTIVE' AND u.status='ACTIVE')",vec![a.id.clone().into(),a.id.clone().into()])?);
            w.extend(crate::account::management::revoke_with_status(
                s.a,
                &a.id,
                None,
                Some("DISABLED"),
            )?);
        } else {
            w.push(s.a.s.statement("UPDATE auth_user SET status=?,account_version=account_version+1,updated_at=? WHERE id=?",vec![b["status"].clone(),n.into(),a.id.clone().into()])?);
        }
        row["status"] = b["status"].clone();
        row["version"] = (number(&row, "version") + 1).into();
        return Ok(Change::new(user_view(&row), w));
    }
    if a.op == "permission.set" {
        let capability = a
            .capability
            .as_deref()
            .ok_or_else(Failure::invalid_request)?;
        ensure(
            b["expectedVersion"] == c.target_permission["version"],
            409,
            "VERSION_CONFLICT",
        )?;
        ensure(
            b["enabled"] != false || c.target_permission["status"] == "ACTIVE",
            409,
            "VERSION_CONFLICT",
        )?;
        if c.target_permission.is_null() {
            w.push(s.a.s.guard("NOT EXISTS(SELECT 1 FROM auth_platform_permission WHERE user_id=? AND permission=?)",vec![a.id.clone().into(),capability.into()])?);
        } else {
            w.push(s.a.s.guard("EXISTS(SELECT 1 FROM auth_platform_permission WHERE user_id=? AND permission=? AND version=?)",vec![a.id.clone().into(),capability.into(),c.target_permission["version"].clone()])?);
        }
        if b["enabled"] == true {
            ensure(row["status"] == "ACTIVE", 403, "FORBIDDEN")?;
        }
        if capability == "PLATFORM_PERMISSION_WRITE" && b["enabled"] == false {
            w.push(s.a.s.authorization_guard("EXISTS(SELECT 1 FROM auth_platform_permission p JOIN auth_user u ON u.id=p.user_id WHERE p.user_id<>? AND p.permission='PLATFORM_PERMISSION_WRITE' AND p.status='ACTIVE' AND u.status='ACTIVE')",vec![a.id.clone().into()])?);
        }
        let status = if b["enabled"] == true {
            "ACTIVE"
        } else {
            "REVOKED"
        };
        let version = if c.target_permission.is_null() {
            0
        } else {
            number(&c.target_permission, "version") + 1
        };
        w.push(s.a.s.statement("INSERT INTO auth_platform_permission(user_id,permission,status,granted_by,granted_at,revoked_at) VALUES (?,?,?,?,?,?) ON CONFLICT(user_id,permission) DO UPDATE SET status=excluded.status,granted_by=CASE WHEN excluded.status='ACTIVE' THEN excluded.granted_by ELSE auth_platform_permission.granted_by END,granted_at=CASE WHEN excluded.status='ACTIVE' THEN excluded.granted_at ELSE auth_platform_permission.granted_at END,revoked_at=excluded.revoked_at,version=auth_platform_permission.version+1",vec![a.id.clone().into(),capability.into(),status.into(),s.user(),n.into(),if status=="REVOKED"{n.into()}else{Value::Null}])?);
        return Ok(Change::new(
            json!({"userId":a.id,"capability":capability,"status":status,"version":version}),
            w,
        ));
    }

    unreachable!("only current user and permission changes reach this owner")
}
