//! Application and client administration. Every commit rechecks the session and explicit permission.
use crate::{
    auth::management_access::{self as protocol, Access, Lookup, Read},
    auth::management_access::{Action, Change, Context, Service},
    core::http::*,
    core::identity::Auth,
    core::management_protocol::{PageFilters, PageOrder},
    core::security::uuid,
    platform::protocol as platform_write,
};
use serde_json::{Value, json};
use worker::Method;

pub fn matches(path: &str) -> bool {
    [
        "/api/v1/platform/applications",
        "/api/v1/platform/clients",
        "/api/v1/platform/users",
        "/api/v1/platform/environments",
    ]
    .iter()
    .any(|p| path == *p || path.starts_with(&format!("{p}/")))
}
const APPLICATIONS: &str = "SELECT app.*,(SELECT count(*) FROM auth_client c WHERE c.application_id=app.id) client_count FROM auth_application app";
const CLIENTS: &str = "SELECT c.* FROM auth_client c";
fn application_view(v: &Value) -> Value {
    json!({"applicationId":v["id"],"clientCount":v["client_count"],"name":v["name"],"status":v["status"],"version":v["version"]})
}
fn client_view(v: &Value) -> Result<Value> {
    let origins: Vec<String> = stored_json(v, "allowed_origins")?;
    let redirects: Vec<String> = stored_json(v, "redirects")?;
    Ok(
        json!({"clientId":v["client_id"],"applicationId":v["application_id"],"clientType":v["client_type"],"status":v["status"],"version":v["version"],"environmentId":v["environment_id"],"policyVersion":v["policy_version"],"allowedOrigins":origins,"redirectAllowlist":redirects}),
    )
}
fn action(path: &str, method: Method) -> Result<Action> {
    let p: Vec<_> = path.trim_start_matches('/').split('/').collect();
    let mut id = String::new();
    let (op, schema) = match (&p[2..], method.clone()) {
        (["platform", "environments"], Method::Get) => ("environment.list", None),
        (["platform", "applications"], Method::Get) => ("application.list", None),
        (["platform", "applications"], Method::Post) => {
            ("application.create", Some("ApplicationCreateRequest"))
        }
        (["platform", "applications", v], Method::Get) => {
            id = (*v).into();
            ("application.get", None)
        }
        (["platform", "applications", v], Method::Patch) => {
            id = (*v).into();
            ("application.update", Some("ApplicationUpdateRequest"))
        }
        (["platform", "applications", v, "clients"], Method::Get) => {
            id = (*v).into();
            ("client.list", None)
        }
        (["platform", "applications", v, "clients"], Method::Post) => {
            id = (*v).into();
            ("client.create", Some("LoginClientCreateRequest"))
        }
        (["platform", "clients", v], Method::Get) => {
            id = (*v).into();
            ("client.get", None)
        }
        (["platform", "clients", v], Method::Patch) => {
            id = (*v).into();
            ("client.update", Some("LoginClientUpdateRequest"))
        }
        _ => return crate::platform::platform_accounts::action(path, method),
    };
    if !id.is_empty() {
        shape("Id", &json!(id))?;
    }
    Ok(Action {
        op,
        schema,
        path: path.into(),
        tenant_id: String::new(),
        id,
        capability: None,
    })
}
fn write_permission(action: &Action) -> &'static str {
    match action.op {
        "application.create" | "application.update" => "APPLICATION_WRITE",
        "client.create" | "client.update" => "CLIENT_WRITE",
        _ => super::platform_accounts::permission(action),
    }
}

async fn write_snapshot<'a>(
    a: &'a Auth,
    runner: &protocol::MutationRunner<'a>,
    action: &Action,
    body: &Value,
) -> Result<(platform_write::Snapshot<'a>, Context)> {
    use super::platform_accounts::{USERS, user_guard};
    let id = || vec![action.id.clone().into()];
    let mut reads = vec![];
    match action.op {
        "application.create" => {}
        "application.update" | "client.create" => {
            reads.push(a.s.statement(&format!("{APPLICATIONS} WHERE id=?"), id())?)
        }
        "client.update" => {
            reads.push(a.s.statement(&format!("{CLIENTS} WHERE c.client_id=?"), id())?)
        }
        _ => reads.push(a.s.statement(&format!("{USERS} WHERE u.id=?"), id())?),
    }
    match action.op {
        "client.create" => {
            reads.push(a.s.statement(
                "SELECT id,version FROM auth_environment WHERE id=? AND status='ACTIVE'",
                vec![body["environmentId"].clone()],
            )?);
            reads.push(a.s.statement(
                "SELECT id FROM auth_client WHERE client_id=?",
                vec![body["clientId"].clone()],
            )?);
        }
        "permission.set" => reads.push(a.s.statement(
            "SELECT * FROM auth_platform_permission WHERE user_id=? AND permission=?",
            vec![action.id.clone().into(), action.capability.clone().into()],
        )?),
        "user.email" => reads.push(a.s.statement(
            "SELECT id FROM auth_user_email WHERE canonical_email=? AND user_id<>?",
            vec![email(&body["email"])?.into(), action.id.clone().into()],
        )?),
        _ => {}
    }
    let mut snap = platform_write::load(a, runner, action, write_permission(action), reads).await?;
    snap.authorize(action, body).await?;
    let mut ctx = Context::new();
    ctx.guards
        .push(snap.service.permission_guard(&snap.permission)?);
    if action.op != "application.create" {
        ctx.record = protocol::first(&mut snap.rows)?;
        ensure(!ctx.record.is_null(), 404, "NOT_FOUND")?;
        ctx.guards.push(match action.op {
            "application.update"|"client.create" => application_guard(&snap.service,&ctx.record)?,
            "client.update" => a.s.guard("EXISTS(SELECT 1 FROM auth_client WHERE client_id=? AND version=? AND policy_version=?)",vec![ctx.record["client_id"].clone(),ctx.record["version"].clone(),ctx.record["policy_version"].clone()])?,
            _ => user_guard(&snap.service,&ctx.record)?,
        });
    }
    match action.op {
        "client.create" => {
            ctx.record["environment"] = protocol::first(&mut snap.rows)?;
            ctx.record["existing_client"] = protocol::first(&mut snap.rows)?;
        }
        "user.email" => ctx.record["email_conflict"] = protocol::first(&mut snap.rows)?,
        "permission.set" => ctx.target_permission = protocol::first(&mut snap.rows)?,
        _ => {}
    }
    Ok((snap, ctx))
}

impl Service<'_> {
    async fn administration_change(
        &self,
        action: &Action,
        ctx: &Context,
        b: &Value,
    ) -> Result<Change> {
        if !action.op.starts_with("application.") && !action.op.starts_with("client.") {
            return crate::platform::platform_accounts::change(self, action, ctx, b).await;
        }
        if action.op.starts_with("application.") {
            let title = name(&b["name"]).map_err(|_| Failure {
                status: 400,
                code: "INVALID_REQUEST",
            })?;
            let mut row = ctx.record.clone();
            let writes = if action.op == "application.create" {
                row = json!({"id":uuid(),"name":title,"status":"ACTIVE","version":0,"client_count":0});
                vec![self.a.s.statement(
                    "INSERT INTO auth_application(id,name) VALUES (?,?)",
                    vec![row["id"].clone(), row["name"].clone()],
                )?]
            } else {
                ensure(
                    b["expectedVersion"] == row["version"],
                    409,
                    "VERSION_CONFLICT",
                )?;
                ensure(
                    b["status"] != "DISABLED"
                        || (row["id"] != self.c["application_id"]
                            && number(&row, "is_console") == 0),
                    403,
                    "FORBIDDEN",
                )?;
                row["name"] = title.into();
                row["status"] = b["status"].clone();
                row["version"] = (number(&row, "version") + 1).into();
                vec![self.a.s.statement(
                    "UPDATE auth_application SET name=?,status=?,version=version+1 WHERE id=?",
                    vec![
                        row["name"].clone(),
                        row["status"].clone(),
                        row["id"].clone(),
                    ],
                )?]
            };
            return Ok(Change::new(application_view(&row), writes));
        }
        validate_redirects(b)?;
        let mut row = ctx.record.clone();
        let mut writes = vec![];
        if action.op == "client.create" {
            ensure(row["status"] == "ACTIVE", 403, "FORBIDDEN")?;
            let client = text(b, "clientId");
            ensure(!client.starts_with("svc_"), 400, "INVALID_REQUEST")?;
            ensure(row["existing_client"].is_null(), 409, "ALREADY_EXISTS")?;
            let env = &row["environment"];
            ensure(!env.is_null(), 400, "INVALID_REQUEST")?;
            writes.push(self.a.s.guard("EXISTS(SELECT 1 FROM auth_environment WHERE id=? AND version=? AND status='ACTIVE')",vec![env["id"].clone(),env["version"].clone()])?);
            row = json!({"id":uuid(),"client_id":client,"application_id":action.id,"client_type":b["clientType"],"status":"ACTIVE","version":0,"environment_id":env["id"],"policy_version":0,"allowed_origins":b["allowedOrigins"].to_string(),"redirects":b["redirectAllowlist"].to_string()});
            writes.push(self.a.s.statement(
                "INSERT INTO auth_client(id,client_id,application_id,client_type,redirects,environment_id,allowed_origins)
                 VALUES (?,?,?,?,?,?,?)",
                ["id", "client_id", "application_id", "client_type", "redirects", "environment_id", "allowed_origins"]
                    .map(|field| row[field].clone()).to_vec(),
            )?);
        } else {
            ensure(
                b["expectedVersion"] == row["version"]
                    && b["expectedPolicyVersion"] == row["policy_version"],
                409,
                "VERSION_CONFLICT",
            )?;
            // Administration cannot lock out its own current client.
            ensure(row["client_id"] != self.c["client_id"], 403, "FORBIDDEN")?;
            row["status"] = b["status"].clone();
            row["redirects"] = b["redirectAllowlist"].to_string().into();
            row["allowed_origins"] = b["allowedOrigins"].to_string().into();
            row["version"] = (number(&row, "version") + 1).into();
            row["policy_version"] = (number(&row, "policy_version") + 1).into();
            writes.push(self.a.s.statement(
                "UPDATE auth_client SET status=?,redirects=?,allowed_origins=?,version=version+1,
                 policy_version=policy_version+1 WHERE client_id=?",
                ["status", "redirects", "allowed_origins", "client_id"].map(|field| row[field].clone()).to_vec(),
            )?);
        }
        Ok(Change::new(client_view(&row)?, writes))
    }
}
fn audit(
    service: &Service<'_>,
    action: &Action,
    ctx: &Context,
    body: &Value,
    after: &Value,
) -> Result<worker::D1PreparedStatement> {
    use crate::audit::{diff, success};
    let (kind, key, before, fields): (_, _, _, &[_]) = match action.op {
        "application.create" | "application.update" => (
            "APPLICATION",
            "applicationId",
            ctx.record.clone(),
            &["name", "status"],
        ),
        "client.create" | "client.update" => {
            let before = if action.op == "client.update" {
                client_view(&ctx.record)?
            } else {
                Value::Null
            };
            (
                "CLIENT",
                "clientId",
                before,
                &[
                    "applicationId",
                    "clientType",
                    "status",
                    "environmentId",
                    "allowedOrigins",
                    "redirectAllowlist",
                ],
            )
        }
        "permission.set" => {
            let before = json!({"capability":ctx.target_permission["permission"],"status":ctx.target_permission["status"]});
            ("USER", "userId", before, &["capability", "status"])
        }
        "user.status" => ("USER", "userId", ctx.record.clone(), &["status"]),
        "user.email" => ("USER", "userId", ctx.record.clone(), &["email"]),
        _ => return Err(Failure::unavailable()),
    };
    let mut changes = diff(&before, after, fields);
    if action.op == "permission.set" && before["capability"] == after["capability"] {
        changes.insert(
            0,
            json!({"field":"capability","before":before["capability"],"after":after["capability"]}),
        );
    }
    success(
        service,
        action,
        Value::Null,
        kind,
        &after[key],
        &body["reason"],
        json!({"changes": changes}),
    )
}

fn validate_redirects(b: &Value) -> Result<()> {
    for redirect in b["redirectAllowlist"]
        .as_array()
        .ok_or_else(Failure::invalid_request)?
    {
        let raw = redirect.as_str().ok_or_else(Failure::invalid_request)?;
        let url = worker::Url::parse(raw).map_err(|_| Failure {
            status: 400,
            code: "INVALID_REQUEST",
        })?;
        let local = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
        ensure(
            url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && !raw.contains('*')
                && contains(
                    &b["allowedOrigins"],
                    &json!(url.origin().ascii_serialization()),
                )
                && (url.scheme() == "https" || (url.scheme() == "http" && local)),
            400,
            "INVALID_REQUEST",
        )?;
    }
    Ok(())
}

fn application_guard(s: &Service<'_>, row: &Value) -> Result<worker::D1PreparedStatement> {
    s.a.s.guard(
        "EXISTS(SELECT 1 FROM auth_application WHERE id=? AND version=?)",
        vec![row["id"].clone(), row["version"].clone()],
    )
}

async fn read(a: &Auth, action: &Action) -> Result<Value> {
    if action.op == "user.get" && a.query_values()?.get("include").is_some() {
        ensure(
            a.query_values()?["include"] == "permissions",
            400,
            "INVALID_REQUEST",
        )?;
        let (target, read) = super::platform_accounts::user_with_permissions(action);
        return protocol::read(
            a,
            action,
            Access::Both("USER_READ", "PLATFORM_PERMISSION_WRITE"),
            Some(target),
            Ok(read),
        )
        .await;
    }
    if action.op == "environment.list" {
        let page=PageFilters::empty().source_page("SELECT id,kind,status FROM auth_environment", |r|Ok(json!({"environmentId":r["id"],"name":r["id"],"kind":r["kind"],"status":r["status"]})),PageOrder::IdAsc);
        return protocol::read(
            a,
            action,
            Access::Either("CLIENT_READ", "APPLICATION_READ"),
            None,
            Ok(Read::Rows(page)),
        )
        .await;
    }
    if action.op == "application.list" {
        let mut filters = PageFilters::parse(a, &["q", "status"])?;
        filters.status(&["ACTIVE", "DISABLED"])?;
        filters.search(&["id", "name"])?;
        return protocol::read(
            a,
            action,
            Access::Permission("APPLICATION_READ"),
            None,
            Ok(filters
                .page(APPLICATIONS, |r| Ok(application_view(r)), PageOrder::IdAsc)
                .into()),
        )
        .await;
    }
    if action.op == "user.list" {
        return protocol::read(
            a,
            action,
            Access::Permission("USER_READ"),
            None,
            crate::platform::platform_accounts::user_page(a),
        )
        .await;
    }
    let application = || Lookup {
        sql: format!("{APPLICATIONS} WHERE id=?"),
        id: action.id.clone(),
    };
    let (permission, lookup, plan) = match action.op {
        "application.get" => (
            "APPLICATION_READ",
            Some(application()),
            Read::Detail(|ctx| Ok(application_view(&ctx.record))),
        ),
        "client.get" => (
            "CLIENT_READ",
            Some(Lookup {
                sql: format!("{CLIENTS} WHERE c.client_id=?"),
                id: action.id.clone(),
            }),
            Read::Detail(|ctx| client_view(&ctx.record)),
        ),
        "client.list" => (
            "CLIENT_READ",
            Some(application()),
            Read::page(
                format!("{CLIENTS} WHERE c.application_id=?"),
                vec![action.id.clone().into()],
                client_view,
            ),
        ),
        _ => crate::platform::platform_accounts::read(action),
    };
    protocol::read(a, action, Access::Permission(permission), lookup, Ok(plan)).await
}

pub async fn route(a: &Auth, path: &str, method: Method, body: Value) -> Result<Value> {
    let action = action(path, method)?;
    if let Some(schema) = action.schema {
        shape(schema, &body)?;
        if body.get("reason").is_some() {
            ensure(
                !text(&body, "reason").trim().is_empty(),
                400,
                "INVALID_REQUEST",
            )?;
        }
    }
    let q = a.query_values()?;
    fields(
        q,
        &[],
        match action.op {
            "user.list" => &[
                "limit",
                "cursor",
                "status",
                "q",
                "hasPermission",
                "capability",
            ],
            "application.list" => &["limit", "cursor", "q", "status"],
            "user.get" => &["include"],
            "environment.list" => &[],
            op if op.ends_with(".list") => &["limit", "cursor"],
            _ => &[],
        },
    )?;
    if action.schema.is_none() {
        return read(a, &action).await;
    }
    let runner = protocol::MutationRunner::new(a)?;
    let (snap, mut ctx) = write_snapshot(a, &runner, &action, &body).await?;
    if let Some(mut reply) = protocol::MutationRunner::replay_data(&snap.receipt, &body)? {
        return Ok(reply["data"].take());
    }
    let service = &snap.service;
    let duplicate = match action.op {
        "client.create" => "ALREADY_EXISTS",
        "user.email" => "IDENTITY_IN_USE",
        _ => "VERSION_CONFLICT",
    };
    let rechecking = std::cell::Cell::new(false);
    let result = runner
        .run(
            async {
                let change = service.administration_change(&action, &ctx, &body).await?;
                let event = audit(service, &action, &ctx, &body, &change.result)?;
                let mut writes = protocol::base(service)?;
                writes.append(&mut ctx.guards);
                writes.push(platform_write::charge(service, "platform:write")?);
                writes.extend(change.writes);
                let receipt =
                    protocol::receipt(service, &action, &body, &runner.key, &change.result)?;
                Ok(protocol::PreparedMutation {
                    result: change.result,
                    writes,
                    audit: event,
                    receipt,
                })
            },
            async || {
                rechecking.set(true);
                let (current, _) = write_snapshot(a, &runner, &action, &body).await?;
                Ok(
                    protocol::MutationRunner::replay_data(&current.receipt, &body)?
                        .map(|mut result| result["data"].take()),
                )
            },
            duplicate,
        )
        .await;
    match result {
        Err(e) if e.code == "FORBIDDEN" && !rechecking.get() => {
            Err(snap.denial(&action, &body, e).await)
        }
        result => result,
    }
}
