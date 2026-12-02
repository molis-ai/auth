use super::protocol::{Mutation, Snapshot, mutate};
use super::users;
use crate::{
    auth::management_access::{self as protocol, Access, Action, Change, Read, Service},
    core::{http::*, identity::Auth},
};
use serde_json::{Value, json};
use worker::{D1PreparedStatement, Method};
pub(super) fn permission_view(r: &Value) -> Value {
    json!({"userId":r["user_id"],"capability":r["permission"],"status":r["status"],"version":r["version"]})
}
pub(super) async fn route(a: &Auth, action: &Action, body: &Value) -> Result<Value> {
    if action.op == "permission.list" {
        let page = Read::page(
            "SELECT *,permission id FROM auth_platform_permission WHERE user_id=?",
            vec![action.id.clone().into()],
            |row| Ok(permission_view(row)),
        );
        return protocol::read(
            a,
            action,
            Access::Permission("PLATFORM_PERMISSION_WRITE"),
            Some(users::lookup(&action.id)),
            Ok(page),
        )
        .await;
    }
    mutate::<PermissionMutationContext>(
        a,
        action,
        body,
        "PLATFORM_PERMISSION_WRITE",
        "VERSION_CONFLICT",
    )
    .await
}
struct PermissionMutationContext {
    user: Value,
    current_permission: Value,
}
impl Mutation for PermissionMutationContext {
    fn reads(a: &Auth, action: &Action, _body: &Value) -> Result<Vec<D1PreparedStatement>> {
        Ok(vec![
            users::target(a, &action.id)?,
            a.s.statement(
                "SELECT * FROM auth_platform_permission WHERE user_id=? AND permission=?",
                vec![action.id.clone().into(), action.capability.clone().into()],
            )?,
        ])
    }
    fn decode(
        snap: &mut Snapshot,
        _action: &Action,
        guards: &mut Vec<D1PreparedStatement>,
    ) -> Result<Self> {
        Ok(Self {
            user: users::guarded_user(snap, guards)?,
            current_permission: protocol::first(&mut snap.rows)?,
        })
    }
    fn change(&self, s: &Service, a: &Action, b: &Value) -> Result<Change> {
        let n = now();
        let row = &self.user;
        let mut w = vec![];
        let capability = a
            .capability
            .as_deref()
            .ok_or_else(Failure::invalid_request)?;
        ensure(
            b["expectedVersion"] == self.current_permission["version"],
            409,
            "VERSION_CONFLICT",
        )?;
        ensure(
            b["enabled"] != false || self.current_permission["status"] == "ACTIVE",
            409,
            "VERSION_CONFLICT",
        )?;
        if self.current_permission.is_null() {
            w.push(s.a.s.guard("NOT EXISTS(SELECT 1 FROM auth_platform_permission WHERE user_id=? AND permission=?)",vec![a.id.clone().into(),capability.into()])?);
        } else {
            w.push(s.a.s.guard("EXISTS(SELECT 1 FROM auth_platform_permission WHERE user_id=? AND permission=? AND version=?)",vec![a.id.clone().into(),capability.into(),self.current_permission["version"].clone()])?);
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
        let version = if self.current_permission.is_null() {
            0
        } else {
            number(&self.current_permission, "version") + 1
        };
        w.push(s.a.s.statement("INSERT INTO auth_platform_permission(user_id,permission,status,granted_by,granted_at,revoked_at) VALUES (?,?,?,?,?,?) ON CONFLICT(user_id,permission) DO UPDATE SET status=excluded.status,granted_by=CASE WHEN excluded.status='ACTIVE' THEN excluded.granted_by ELSE auth_platform_permission.granted_by END,granted_at=CASE WHEN excluded.status='ACTIVE' THEN excluded.granted_at ELSE auth_platform_permission.granted_at END,revoked_at=excluded.revoked_at,version=auth_platform_permission.version+1",vec![a.id.clone().into(),capability.into(),status.into(),s.user(),n.into(),if status=="REVOKED"{n.into()}else{Value::Null}])?);
        Ok(Change::new(
            json!({"userId":a.id,"capability":capability,"status":status,"version":version}),
            w,
        ))
    }
    fn event(
        &self,
        service: &Service,
        action: &Action,
        body: &Value,
        change: &Change,
    ) -> Result<D1PreparedStatement> {
        let after = &change.result;
        let before = json!({"capability":self.current_permission["permission"],"status":self.current_permission["status"]});
        let mut changes = crate::audit::diff(&before, after, &["capability", "status"]);
        if before["capability"] == after["capability"] {
            changes.insert(
            0,
            json!({"field":"capability","before":before["capability"],"after":after["capability"]}),
        );
        }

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
pub(super) fn action(path: &str, parts: &[&str], method: Method) -> Result<Action> {
    let (id, op, schema, capability) = match (parts, method) {
        (["users", id, "permissions"], Method::Get) => (*id, "permission.list", None, None),
        (["users", id, "permissions", cap], Method::Patch) => (
            *id,
            "permission.set",
            Some("PlatformPermissionRequest"),
            Some(*cap),
        ),
        _ => {
            return Err(Failure {
                status: 404,
                code: "NOT_FOUND",
            });
        }
    };
    super::protocol::resource_action(path, id, op, schema, capability)
}
