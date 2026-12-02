use super::applications;
use super::protocol::{Mutation, Snapshot, mutate};
use crate::core::security::uuid;
use crate::{
    auth::management_access::{self as protocol, Access, Action, Change, Lookup, Read, Service},
    core::{http::*, identity::Auth},
};
use serde_json::{Value, json};
use worker::{D1PreparedStatement, Method};
const CLIENTS: &str = "SELECT c.* FROM auth_client c";
fn client_view(v: &Value) -> Result<Value> {
    let origins: Vec<String> = stored_json(v, "allowed_origins")?;
    let redirects: Vec<String> = stored_json(v, "redirects")?;
    Ok(
        json!({"clientId":v["client_id"],"applicationId":v["application_id"],"clientType":v["client_type"],"status":v["status"],"version":v["version"],"environmentId":v["environment_id"],"policyVersion":v["policy_version"],"allowedOrigins":origins,"redirectAllowlist":redirects}),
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

pub(super) async fn route(a: &Auth, action: &Action, body: &Value) -> Result<Value> {
    let plan = match action.op {
        "client.get" => (
            Some(Lookup {
                sql: format!("{CLIENTS} WHERE c.client_id=?"),
                id: action.id.clone(),
            }),
            Read::Detail(|ctx| client_view(&ctx.record)),
        ),
        "client.list" => (
            Some(applications::lookup(&action.id)),
            Read::page(
                format!("{CLIENTS} WHERE c.application_id=?"),
                vec![action.id.clone().into()],
                client_view,
            ),
        ),
        _ => {
            return mutate::<ClientMutationContext>(
                a,
                action,
                body,
                "CLIENT_WRITE",
                if action.op == "client.create" {
                    "ALREADY_EXISTS"
                } else {
                    "VERSION_CONFLICT"
                },
            )
            .await;
        }
    };
    protocol::read(
        a,
        action,
        Access::Permission("CLIENT_READ"),
        plan.0,
        Ok(plan.1),
    )
    .await
}
struct ClientMutationContext {
    target: Value,
    environment: Value,
    existing_client: Value,
}
impl Mutation for ClientMutationContext {
    fn reads(a: &Auth, action: &Action, body: &Value) -> Result<Vec<D1PreparedStatement>> {
        if action.op == "client.create" {
            let mut reads = vec![applications::target(a, &action.id)?];
            reads.push(a.s.statement(
                "SELECT id,version FROM auth_environment WHERE id=? AND status='ACTIVE'",
                vec![body["environmentId"].clone()],
            )?);
            reads.push(a.s.statement(
                "SELECT id FROM auth_client WHERE client_id=?",
                vec![body["clientId"].clone()],
            )?);
            Ok(reads)
        } else {
            Ok(vec![a.s.statement(
                &format!("{CLIENTS} WHERE c.client_id=?"),
                vec![action.id.clone().into()],
            )?])
        }
    }
    fn decode(
        snap: &mut Snapshot,
        action: &Action,
        guards: &mut Vec<D1PreparedStatement>,
    ) -> Result<Self> {
        let target = snap.required_row()?;
        let (environment, existing_client) = if action.op == "client.create" {
            guards.push(applications::application_guard(&snap.service, &target)?);
            (
                protocol::first(&mut snap.rows)?,
                protocol::first(&mut snap.rows)?,
            )
        } else {
            guards.push(snap.service.a.s.guard("EXISTS(SELECT 1 FROM auth_client WHERE client_id=? AND version=? AND policy_version=?)",vec![target["client_id"].clone(),target["version"].clone(),target["policy_version"].clone()])?);
            (Value::Null, Value::Null)
        };
        Ok(Self {
            target,
            environment,
            existing_client,
        })
    }
    fn change(&self, s: &Service, a: &Action, b: &Value) -> Result<Change> {
        validate_redirects(b)?;
        let mut row = self.target.clone();
        let mut writes = vec![];
        if a.op == "client.create" {
            ensure(row["status"] == "ACTIVE", 403, "FORBIDDEN")?;
            let client = text(b, "clientId");
            ensure(!client.starts_with("svc_"), 400, "INVALID_REQUEST")?;
            ensure(self.existing_client.is_null(), 409, "ALREADY_EXISTS")?;
            let env = &self.environment;
            ensure(!env.is_null(), 400, "INVALID_REQUEST")?;
            writes.push(s.a.s.guard("EXISTS(SELECT 1 FROM auth_environment WHERE id=? AND version=? AND status='ACTIVE')",vec![env["id"].clone(),env["version"].clone()])?);
            row = json!({"id":uuid(),"client_id":client,"application_id":a.id,"client_type":b["clientType"],"status":"ACTIVE","version":0,"environment_id":env["id"],"policy_version":0,"allowed_origins":b["allowedOrigins"].to_string(),"redirects":b["redirectAllowlist"].to_string()});
            writes.push(s.a.s.statement(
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
            ensure(row["client_id"] != s.c["client_id"], 403, "FORBIDDEN")?;
            row["status"] = b["status"].clone();
            row["redirects"] = b["redirectAllowlist"].to_string().into();
            row["allowed_origins"] = b["allowedOrigins"].to_string().into();
            row["version"] = (number(&row, "version") + 1).into();
            row["policy_version"] = (number(&row, "policy_version") + 1).into();
            writes.push(s.a.s.statement(
                "UPDATE auth_client SET status=?,redirects=?,allowed_origins=?,version=version+1,
                 policy_version=policy_version+1 WHERE client_id=?",
                ["status", "redirects", "allowed_origins", "client_id"].map(|field| row[field].clone()).to_vec(),
            )?);
        }
        Ok(Change::new(client_view(&row)?, writes))
    }
    fn event(
        &self,
        service: &Service,
        action: &Action,
        body: &Value,
        change: &Change,
    ) -> Result<D1PreparedStatement> {
        let after = &change.result;
        let before = if action.op == "client.update" {
            client_view(&self.target)?
        } else {
            Value::Null
        };
        let changes = crate::audit::diff(
            &before,
            after,
            &[
                "applicationId",
                "clientType",
                "status",
                "environmentId",
                "allowedOrigins",
                "redirectAllowlist",
            ],
        );

        crate::audit::success(
            service,
            action,
            Value::Null,
            "CLIENT",
            &after["clientId"],
            &body["reason"],
            json!({"changes":changes}),
        )
    }
}
pub(super) fn action(path: &str, parts: &[&str], method: Method) -> Result<Action> {
    let (id, op, schema) = match (parts, method) {
        (["applications", id, "clients"], Method::Get) => (*id, "client.list", None),
        (["applications", id, "clients"], Method::Post) => {
            (*id, "client.create", Some("LoginClientCreateRequest"))
        }
        (["clients", id], Method::Get) => (*id, "client.get", None),
        (["clients", id], Method::Patch) => {
            (*id, "client.update", Some("LoginClientUpdateRequest"))
        }
        _ => {
            return Err(Failure {
                status: 404,
                code: "NOT_FOUND",
            });
        }
    };
    super::protocol::resource_action(path, id, op, schema, None)
}
