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
const APPLICATIONS: &str = "SELECT app.*,(SELECT count(*) FROM auth_client c WHERE c.application_id=app.id) client_count FROM auth_application app";
fn application_view(v: &Value) -> Value {
    json!({"applicationId":v["id"],"clientCount":v["client_count"],"name":v["name"],"status":v["status"],"version":v["version"]})
}
pub(super) fn action(path: &str, parts: &[&str], method: Method) -> Result<Action> {
    let (id, op, schema) = match (parts, method) {
        (["environments"], Method::Get) => ("", "environment.list", None),
        (["applications"], Method::Get) => ("", "application.list", None),
        (["applications"], Method::Post) => {
            ("", "application.create", Some("ApplicationCreateRequest"))
        }
        (["applications", id], Method::Get) => (*id, "application.get", None),
        (["applications", id], Method::Patch) => {
            (*id, "application.update", Some("ApplicationUpdateRequest"))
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
pub(super) fn application_guard(
    s: &Service<'_>,
    row: &Value,
) -> Result<worker::D1PreparedStatement> {
    s.a.s.guard(
        "EXISTS(SELECT 1 FROM auth_application WHERE id=? AND version=?)",
        vec![row["id"].clone(), row["version"].clone()],
    )
}

pub(super) fn lookup(id: &str) -> Lookup {
    Lookup {
        sql: format!("{APPLICATIONS} WHERE id=?"),
        id: id.into(),
    }
}
pub(super) fn target(a: &Auth, id: &str) -> Result<D1PreparedStatement> {
    let target = lookup(id);
    a.s.statement(&target.sql, vec![target.id.into()])
}
pub(super) async fn route(a: &Auth, action: &Action, body: &Value) -> Result<Value> {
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
    if action.op == "application.get" {
        return protocol::read(
            a,
            action,
            Access::Permission("APPLICATION_READ"),
            Some(lookup(&action.id)),
            Ok(Read::Detail(|ctx| Ok(application_view(&ctx.record)))),
        )
        .await;
    }
    mutate::<ApplicationMutationContext>(a, action, body, "APPLICATION_WRITE", "VERSION_CONFLICT")
        .await
}
struct ApplicationMutationContext {
    application: Value,
}
impl Mutation for ApplicationMutationContext {
    fn reads(a: &Auth, action: &Action, _body: &Value) -> Result<Vec<D1PreparedStatement>> {
        if action.op == "application.create" {
            Ok(vec![])
        } else {
            Ok(vec![target(a, &action.id)?])
        }
    }
    fn decode(
        snap: &mut Snapshot,
        action: &Action,
        guards: &mut Vec<D1PreparedStatement>,
    ) -> Result<Self> {
        let application = if action.op == "application.create" {
            Value::Null
        } else {
            let row = snap.required_row()?;
            guards.push(application_guard(&snap.service, &row)?);
            row
        };
        Ok(Self { application })
    }
    fn change(&self, s: &Service, a: &Action, b: &Value) -> Result<Change> {
        let title = name(&b["name"]).map_err(|_| Failure {
            status: 400,
            code: "INVALID_REQUEST",
        })?;
        let mut row = self.application.clone();
        let writes = if a.op == "application.create" {
            row = json!({"id":uuid(),"name":title,"status":"ACTIVE","version":0,"client_count":0});
            vec![s.a.s.statement(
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
                    || (row["id"] != s.c["application_id"] && number(&row, "is_console") == 0),
                403,
                "FORBIDDEN",
            )?;
            row["name"] = title.into();
            row["status"] = b["status"].clone();
            row["version"] = (number(&row, "version") + 1).into();
            vec![s.a.s.statement(
                "UPDATE auth_application SET name=?,status=?,version=version+1 WHERE id=?",
                vec![
                    row["name"].clone(),
                    row["status"].clone(),
                    row["id"].clone(),
                ],
            )?]
        };
        Ok(Change::new(application_view(&row), writes))
    }
    fn event(
        &self,
        service: &Service,
        action: &Action,
        body: &Value,
        change: &Change,
    ) -> Result<D1PreparedStatement> {
        let after = &change.result;
        let before = self.application.clone();
        let changes = crate::audit::diff(&before, after, &["name", "status"]);

        crate::audit::success(
            service,
            action,
            Value::Null,
            "APPLICATION",
            &after["applicationId"],
            &body["reason"],
            json!({"changes":changes}),
        )
    }
}
