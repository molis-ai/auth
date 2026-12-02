use crate::{core::http::*, core::security::uuid};
use js_sys::WeakSet;
use serde_json::Value;
use std::{cell::OnceCell, rc::Rc};
use wasm_bindgen::JsValue;
use worker::{D1Database, D1PreparedStatement, D1Result};

pub(crate) struct CommitFence {
    pub condition: &'static str,
    pub bindings: Vec<Value>,
}

pub struct Store {
    db: Rc<D1Database>,
    guards: Rc<OnceCell<WeakSet>>,
    pub(crate) commit_fence: Option<CommitFence>,
    log_env: &'static str,
    request_id: String,
    route: &'static str,
}
impl Store {
    pub fn new(db: D1Database, log: &RequestLog<'_>) -> Self {
        Self {
            db: Rc::new(db),
            guards: Rc::new(OnceCell::new()),
            commit_fence: None,
            log_env: log.env,
            request_id: log.id.to_owned(),
            route: log.route,
        }
    }
    pub(crate) fn for_operation(
        &self,
        route: &'static str,
        commit_fence: Option<CommitFence>,
    ) -> Self {
        Self {
            db: Rc::clone(&self.db),
            guards: Rc::clone(&self.guards),
            commit_fence,
            log_env: self.log_env,
            request_id: self.request_id.clone(),
            route,
        }
    }
    pub(crate) fn log_failure(&self, phase: &'static str, failure: &Failure, started: i64) {
        log_failure(
            self.log_env,
            &self.request_id,
            self.route,
            phase,
            failure,
            started,
        );
    }
    fn database_failure(&self, error: worker::Error, phase: &'static str, started: i64) -> Failure {
        let failure = Failure::from(error);
        self.log_failure(phase, &failure, started);
        failure
    }
    pub fn statement(&self, sql: &str, values: Vec<Value>) -> Result<D1PreparedStatement> {
        let args = values
            .into_iter()
            .map(|v| {
                Ok(match v {
                    Value::Null => JsValue::NULL,
                    Value::String(s) => JsValue::from(s),
                    Value::Number(n) => JsValue::from_f64(
                        n.as_f64()
                            .filter(|n| n.is_finite())
                            .ok_or_else(Failure::unavailable)?,
                    ),
                    Value::Bool(b) => JsValue::from_f64(if b { 1.0 } else { 0.0 }),
                    _ => JsValue::from(v.to_string()),
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let started = now();
        self.db
            .prepare(sql)
            .bind(&args)
            .map_err(|error| self.database_failure(error, "d1.bind", started))
    }
    pub async fn one(&self, sql: &str, values: Vec<Value>) -> Result<Value> {
        self.first(self.statement(sql, values)?).await
    }
    pub(crate) async fn first(&self, statement: D1PreparedStatement) -> Result<Value> {
        let started = now();
        let result = statement
            .first::<Value>(None)
            .await
            .map_err(|error| self.database_failure(error, "d1.first", started))?;
        Ok(result.unwrap_or(Value::Null))
    }
    pub async fn all(&self, sql: &str, values: Vec<Value>) -> Result<Vec<Value>> {
        let statement = self.statement(sql, values)?;
        let started = now();
        statement
            .all()
            .await
            .and_then(|result| result.results::<Value>())
            .map_err(|error| self.database_failure(error, "d1.all", started))
    }
    pub async fn run(&self, sql: &str, values: Vec<Value>) -> Result<()> {
        let statement = self.statement(sql, values)?;
        let started = now();
        statement
            .run()
            .await
            .map(|_| ())
            .map_err(|error| self.database_failure(error, "d1.run", started))
    }
    pub fn guard(&self, condition: &str, values: Vec<Value>) -> Result<D1PreparedStatement> {
        self.require(condition, values, 0)
    }
    pub(crate) fn authorization_guard(
        &self,
        condition: &str,
        values: Vec<Value>,
    ) -> Result<D1PreparedStatement> {
        self.require(condition, values, -1)
    }
    fn require(
        &self,
        condition: &str,
        mut values: Vec<Value>,
        denied: i32,
    ) -> Result<D1PreparedStatement> {
        values.insert(0, Value::String(uuid()));
        let guard = self.statement(
            &format!("INSERT INTO auth_write_guard(id,ok) VALUES (?,CASE WHEN ({condition}) THEN 1 ELSE {denied} END)"),
            values,
        )?;
        self.guards
            .get_or_init(WeakSet::new)
            .add(guard.inner().as_ref());
        Ok(guard)
    }
    pub async fn batch(
        &self,
        statements: Vec<D1PreparedStatement>,
        conflict: &'static str,
    ) -> Result<()> {
        self.write_batch(statements, conflict).await.map(|_| ())
    }
    pub(crate) fn read_fence(&self) -> Result<Option<D1PreparedStatement>> {
        self.commit_fence
            .as_ref()
            .map(|fence| {
                self.statement(
                    &format!("SELECT 1 WHERE {}", fence.condition),
                    fence.bindings.clone(),
                )
            })
            .transpose()
    }

    pub(crate) async fn batch_returning(
        &self,
        mut statements: Vec<D1PreparedStatement>,
        returning: D1PreparedStatement,
        conflict: &'static str,
    ) -> Result<Value> {
        let index = statements.len() + usize::from(self.commit_fence.is_some());
        statements.push(returning);
        let started = now();
        let results = self.write_batch(statements, conflict).await?;
        let result = results.get(index).ok_or_else(Failure::unavailable)?;
        self.result_rows(result, "d1.batch", started)?
            .into_iter()
            .next()
            .ok_or_else(Failure::unavailable)
    }
    pub(crate) async fn batch_read(
        &self,
        statements: Vec<D1PreparedStatement>,
    ) -> Result<Vec<Vec<Value>>> {
        let started = now();
        let size = statements.len();
        let results = self
            .db
            .batch(statements)
            .await
            .map_err(|error| self.database_failure(error, "d1.batch_read", started))?;
        if results.len() != size {
            let failure = Failure::unavailable();
            self.log_failure("d1.batch_read", &failure, started);
            return Err(failure);
        }
        results
            .iter()
            .map(|result| self.result_rows(result, "d1.batch_read", started))
            .collect()
    }
    fn result_rows(
        &self,
        result: &D1Result,
        phase: &'static str,
        started: i64,
    ) -> Result<Vec<Value>> {
        if !result.success() {
            let failure = Failure::unavailable();
            self.log_failure(phase, &failure, started);
            return Err(failure);
        }
        result
            .results::<Value>()
            .map_err(|error| self.database_failure(error, phase, started))
    }
    async fn write_batch(
        &self,
        mut statements: Vec<D1PreparedStatement>,
        conflict: &'static str,
    ) -> Result<Vec<D1Result>> {
        if let Some(fence) = &self.commit_fence {
            statements.insert(0, self.guard(fence.condition, fence.bindings.clone())?);
        }
        // Some request paths build unused guards before deciding to replay a result.
        // Only clean up a batch containing statements that can insert guard rows.
        if self.guards.get().is_some_and(|guards| {
            statements
                .iter()
                .any(|statement| guards.has(statement.inner().as_ref()))
        }) {
            statements.push(self.statement("DELETE FROM auth_write_guard", vec![])?);
        }
        let started = now();
        match self.db.batch(statements).await {
            Ok(results) => Ok(results),
            Err(e) => {
                let msg = e.to_string();
                Err(if msg.contains("CHECK constraint failed: hits > 0") {
                    Failure {
                        status: 429,
                        code: "RATE_LIMITED",
                    }
                } else if msg.contains("CHECK constraint failed: auth_write_authorized") {
                    Failure {
                        status: 403,
                        code: "FORBIDDEN",
                    }
                } else if msg.contains("CHECK constraint failed") {
                    Failure {
                        status: 409,
                        code: conflict,
                    }
                } else if msg.contains("UNIQUE constraint failed") {
                    Failure {
                        status: 409,
                        code: "ALREADY_EXISTS",
                    }
                } else {
                    self.database_failure(e, "d1.batch", started)
                })
            }
        }
    }
}
