use super::permissions::permission_view;
use super::protocol::{Mutation, Snapshot, mutate};
use crate::core::{
    management_protocol::{PageFilters, PageOrder},
    security::uuid,
};
use crate::{
    auth::management_access::{self as protocol, Access, Action, Change, Lookup, Read, Service},
    core::{http::*, identity::Auth},
};
use serde_json::{Value, json};
use worker::D1PreparedStatement;
use worker::Method;
pub(super) const USERS: &str = "SELECT u.id,u.display_name,u.status,(SELECT canonical_email FROM auth_user_email WHERE user_id=u.id ORDER BY id LIMIT 1) email,u.account_version version,(SELECT count(*) FROM auth_platform_permission p WHERE p.user_id=u.id AND p.status='ACTIVE') active_permission_count FROM auth_user u";
fn user_view(r: &Value) -> Value {
    json!({"userId":r["id"],"displayName":r["display_name"],"email":r["email"],"status":r["status"],"version":r["version"],"activePermissionCount":r["active_permission_count"]})
}
pub(super) fn action(path: &str, parts: &[&str], method: Method) -> Result<Action> {
    let (id, op, schema) = match (parts, method) {
        (["users"], Method::Get) => ("", "user.list", None),
        (["users", id], Method::Get) => (*id, "user.get", None),
        (["users", id, "email"], Method::Patch) => (*id, "user.email", Some("UserEmailRequest")),
        (["users", id, "status"], Method::Patch) => (*id, "user.status", Some("UserStatusRequest")),
        _ => {
            return Err(Failure {
                status: 404,
                code: "NOT_FOUND",
            });
        }
    };
    super::protocol::resource_action(path, id, op, schema, None)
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
        lookup(&action.id),
        Read::Expanded(|ctx| Ok(user_view(&ctx.record)), vec![section]),
    )
}
pub(super) fn lookup(id: &str) -> Lookup {
    Lookup {
        sql: format!("{USERS} WHERE u.id=?"),
        id: id.into(),
    }
}
pub(super) fn target(a: &Auth, id: &str) -> Result<D1PreparedStatement> {
    let target = lookup(id);
    a.s.statement(&target.sql, vec![target.id.into()])
}
pub(super) fn guarded_user(
    snap: &mut Snapshot,
    guards: &mut Vec<D1PreparedStatement>,
) -> Result<Value> {
    let user = snap.required_row()?;
    guards.push(user_guard(&snap.service, &user)?);
    Ok(user)
}
pub(super) async fn route(a: &Auth, action: &Action, body: &Value) -> Result<Value> {
    if action.op == "user.get" && a.query_values()?.get("include").is_some() {
        ensure(
            a.query_values()?["include"] == "permissions",
            400,
            "INVALID_REQUEST",
        )?;
        let (target, read) = user_with_permissions(action);
        return protocol::read(
            a,
            action,
            Access::Both("USER_READ", "PLATFORM_PERMISSION_WRITE"),
            Some(target),
            Ok(read),
        )
        .await;
    }
    if action.op == "user.list" {
        return protocol::read(
            a,
            action,
            Access::Permission("USER_READ"),
            None,
            user_page(a),
        )
        .await;
    }
    if action.op == "user.get" {
        return protocol::read(
            a,
            action,
            Access::Permission("USER_READ"),
            Some(lookup(&action.id)),
            Ok(Read::Detail(|ctx| Ok(user_view(&ctx.record)))),
        )
        .await;
    }
    let (permission, duplicate) = if action.op == "user.email" {
        ("USER_EMAIL_WRITE", "IDENTITY_IN_USE")
    } else {
        ("USER_STATUS", "VERSION_CONFLICT")
    };
    mutate::<UserMutationContext>(a, action, body, permission, duplicate).await
}
struct UserMutationContext {
    user: Value,
    email_conflict: Value,
}
impl Mutation for UserMutationContext {
    fn reads(a: &Auth, action: &Action, body: &Value) -> Result<Vec<D1PreparedStatement>> {
        let mut reads = vec![target(a, &action.id)?];
        if action.op == "user.email" {
            reads.push(a.s.statement(
                "SELECT id FROM auth_user_email WHERE canonical_email=? AND user_id<>?",
                vec![email(&body["email"])?.into(), action.id.clone().into()],
            )?);
        }
        Ok(reads)
    }
    fn decode(
        snap: &mut Snapshot,
        action: &Action,
        guards: &mut Vec<D1PreparedStatement>,
    ) -> Result<Self> {
        let user = guarded_user(snap, guards)?;
        let email_conflict = if action.op == "user.email" {
            protocol::first(&mut snap.rows)?
        } else {
            Value::Null
        };
        Ok(Self {
            user,
            email_conflict,
        })
    }
    fn change(&self, s: &Service, a: &Action, b: &Value) -> Result<Change> {
        let n = now();
        let mut row = self.user.clone();
        let mut w = vec![];
        if a.op == "user.email" {
            ensure(
                b["expectedVersion"] == row["version"],
                409,
                "VERSION_CONFLICT",
            )?;
            let target = email(&b["email"])?;
            ensure(self.email_conflict.is_null(), 409, "IDENTITY_IN_USE")?;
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
        Ok(Change::new(user_view(&row), w))
    }
    fn event(
        &self,
        service: &Service,
        action: &Action,
        body: &Value,
        change: &Change,
    ) -> Result<D1PreparedStatement> {
        let after = &change.result;
        let before = self.user.clone();
        let changes = crate::audit::diff(
            &before,
            after,
            if action.op == "user.status" {
                &["status"]
            } else {
                &["email"]
            },
        );

        crate::audit::success(
            service,
            action,
            Value::Null,
            "USER",
            &after["userId"],
            &body["reason"],
            json!({"changes":changes}),
        )
    }
}
