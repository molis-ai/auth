//! Management request protocol: current authorization, scoped pagination and atomic retry receipts.
use crate::core::management_protocol::{PageOrder, PageQuery, PageRequest};
use crate::{auth::login_sessions, core::http::*, core::identity::Auth, core::security::hash};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use worker::D1PreparedStatement;

pub(crate) struct Service<'a> {
    pub a: &'a Auth,
    pub s: Value,
    pub c: Value,
}
pub(crate) struct Context {
    pub tenant: Value,
    pub member: Value,
    pub record: Value,
    pub from: Value,
    pub target_permission: Value,
    pub to: Value,
    pub permission: Value,
    pub guards: Vec<D1PreparedStatement>,
}
impl Context {
    pub(crate) fn new() -> Self {
        Self {
            tenant: Value::Null,
            member: Value::Null,
            record: Value::Null,
            from: Value::Null,
            target_permission: Value::Null,
            to: Value::Null,
            permission: Value::Null,
            guards: vec![],
        }
    }
}
pub(crate) struct Action {
    pub op: &'static str,
    pub path: String,
    pub tenant_id: String,
    pub capability: Option<String>,
    pub id: String,
    pub schema: Option<&'static str>,
}
pub(crate) struct Change {
    pub result: Value,
    pub writes: Vec<D1PreparedStatement>,
    pub target_user: Value,
}
impl Change {
    pub fn new(result: Value, writes: Vec<D1PreparedStatement>) -> Self {
        Self {
            result,
            writes,
            target_user: Value::Null,
        }
    }
}
pub(crate) fn expected(b: &Value, row: &Value) -> Result<()> {
    ensure(
        b["expectedVersion"] == row["version"],
        409,
        "VERSION_CONFLICT",
    )
}
pub(crate) const ACTIVE_MEMBER: &str = "tenant_id=? AND status='ACTIVE'";
pub(crate) const ACTIVE_PERMISSION: &str = "permission=? AND status='ACTIVE'";
pub(crate) const ALL_ROLES: &[&str] = &["OWNER", "ADMIN", "MEMBER"];

pub(crate) fn require_member(ctx: &Context, roles: &[&str]) -> Result<()> {
    require_member_with_status(ctx, roles, false)
}

pub(crate) fn require_member_with_status(
    ctx: &Context,
    roles: &[&str],
    allow_disabled: bool,
) -> Result<()> {
    ensure(
        !ctx.tenant.is_null() && !ctx.member.is_null(),
        404,
        "NOT_FOUND",
    )?;
    ensure(
        ctx.tenant["status"] == "ACTIVE" || (allow_disabled && ctx.tenant["status"] == "DISABLED"),
        403,
        "TENANT_DISABLED",
    )?;
    ensure(
        roles.contains(&text(&ctx.member, "role").as_str()),
        403,
        "FORBIDDEN",
    )
}

impl Service<'_> {
    pub fn user(&self) -> Value {
        self.s["user_id"].clone()
    }
    pub fn tenant_guard(&self, t: &Value, active: bool) -> Result<D1PreparedStatement> {
        self.a.s.guard("EXISTS(SELECT 1 FROM auth_tenant WHERE id=? AND version=? AND (?=0 OR status='ACTIVE'))",vec![t["id"].clone(),t["version"].clone(),active.into()])
    }
    pub fn member_guard(&self, m: &Value) -> Result<D1PreparedStatement> {
        self.a.s.guard("EXISTS(SELECT 1 FROM auth_tenant_membership WHERE id=? AND tenant_id=? AND user_id=? AND status='ACTIVE' AND role=? AND version=?)",vec![m["id"].clone(),m["tenant_id"].clone(),m["user_id"].clone(),m["role"].clone(),m["version"].clone()])
    }
    pub fn permission_guard(&self, permission: &Value) -> Result<D1PreparedStatement> {
        self.a.s.guard(
            &format!("EXISTS(SELECT 1 FROM auth_platform_permission WHERE user_id=? AND {ACTIVE_PERMISSION} AND version=?)"),
            vec![self.user(), permission["permission"].clone(), permission["version"].clone()],
        )
    }
}

pub fn ttl(name: &str) -> i64 {
    crate::core::contracts::unified_policy::default_integer(name) * 1000
}
pub fn base(s: &Service<'_>) -> Result<Vec<D1PreparedStatement>> {
    Ok(vec![
        login_sessions::client_guard(s.a, &s.c)?,
        login_sessions::active_guard(s.a, &s.s)?,
    ])
}
pub fn key(a: &Auth) -> Result<String> {
    let key = a.header("Idempotency-Key");
    ensure(
        (16..=128).contains(&key.chars().count()),
        400,
        "INVALID_REQUEST",
    )?;
    Ok(hash(&key))
}
pub async fn replay(
    s: &Service<'_>,
    action: &Action,
    b: &Value,
    key: &str,
) -> Result<Option<Value>> {
    let row=s.a.s.one("SELECT * FROM auth_management_result WHERE actor_user_id=? AND client_id=? AND operation=? AND target=? AND idempotency_key_hash=? AND expires_at>?",vec![s.s["user_id"].clone(),s.s["client_id"].clone(),action.op.into(),action.path.clone().into(),key.into(),now().into()]).await?;
    Ok(MutationRunner::replay_data(&row, b)?.map(|mut data| data["data"].take()))
}
pub fn receipt(
    s: &Service<'_>,
    action: &Action,
    b: &Value,
    key: &str,
    result: &Value,
) -> Result<Vec<D1PreparedStatement>> {
    let n = now();
    let args = vec![
        s.s["user_id"].clone(),
        s.s["client_id"].clone(),
        action.op.into(),
        action.path.clone().into(),
        key.into(),
        n.into(),
    ];
    Ok(vec![s.a.s.statement("DELETE FROM auth_management_result WHERE actor_user_id=? AND client_id=? AND operation=? AND target=? AND idempotency_key_hash=? AND expires_at<=?",args)?,
        s.a.s.statement("INSERT INTO auth_management_result(actor_user_id,client_id,operation,target,idempotency_key_hash,request_hash,response_json,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)",vec![s.s["user_id"].clone(),s.s["client_id"].clone(),action.op.into(),action.path.clone().into(),key.into(),hash(&b.to_string()).into(),json!({"data":result}).to_string().into(),n.into(),(n+ttl("idempotencyTtlSeconds")).into()])?])
}
pub(crate) struct PreparedMutation {
    pub result: Value,
    pub writes: Vec<D1PreparedStatement>,
    pub audit: D1PreparedStatement,
    pub receipt: Vec<D1PreparedStatement>,
}

pub(crate) struct MutationRunner<'a> {
    a: &'a Auth,
    pub key: String,
}

impl<'a> MutationRunner<'a> {
    pub(crate) fn new(a: &'a Auth) -> Result<Self> {
        Ok(Self { a, key: key(a)? })
    }

    pub(crate) async fn load(
        &self,
        op: &str,
        target: &str,
        current_account: bool,
        additional: Vec<D1PreparedStatement>,
    ) -> Result<(Service<'a>, Value, Vec<Vec<Value>>)> {
        let raw = self.a.header("Authorization");
        let (digest, credential) =
            login_sessions::active_lookup(self.a, login_sessions::bearer(&raw))?;
        let receipt = self.a.s.statement(
            "SELECT r.* FROM auth_management_result r
             JOIN auth_login_session s ON s.user_id=r.actor_user_id AND s.client_id=r.client_id
             JOIN auth_login_access_token t ON t.login_session_id=s.id
             WHERE t.token_hash=? AND r.operation=?
               AND r.target=CASE WHEN ? THEN s.user_id ELSE ? END
               AND r.idempotency_key_hash=? AND r.expires_at>?",
            vec![
                digest.clone().into(),
                op.into(),
                current_account.into(),
                target.into(),
                self.key.clone().into(),
                now().into(),
            ],
        )?;
        let mut statements = vec![credential, receipt];
        statements.extend(additional);
        let mut rows = self.a.s.batch_read(statements).await?.into_iter();
        let credentials = first(&mut rows)?;
        let (s, c) =
            login_sessions::active_result(self.a, credentials, digest, &self.a.header("Origin"))?;
        Ok((
            Service { a: self.a, s, c },
            first(&mut rows)?,
            rows.collect(),
        ))
    }

    pub(crate) fn replay_data(row: &Value, body: &Value) -> Result<Option<Value>> {
        if row.is_null() {
            return Ok(None);
        }
        ensure(
            row["request_hash"] == hash(&body.to_string()),
            409,
            "IDEMPOTENCY_CONFLICT",
        )?;
        Ok(Some(parsed(row, "response_json")?))
    }

    pub(crate) async fn run(
        &self,
        prepare: impl Future<Output = Result<PreparedMutation>>,
        replay_conflict: impl AsyncFnOnce() -> Result<Option<Value>>,
        duplicate_code: &'static str,
    ) -> Result<Value> {
        let result: Result<Value> = async {
            let PreparedMutation {
                result,
                mut writes,
                audit,
                receipt,
            } = prepare.await?;
            writes.push(audit);
            writes.extend(receipt);
            self.a.s.batch(writes, "VERSION_CONFLICT").await?;
            Ok(result)
        }
        .await;
        match result {
            Err(failure) if matches!(failure.code, "VERSION_CONFLICT" | "ALREADY_EXISTS") => {
                if let Some(replayed) = replay_conflict().await? {
                    Ok(replayed)
                } else {
                    Err(Failure {
                        status: 409,
                        code: if failure.code == "ALREADY_EXISTS" {
                            duplicate_code
                        } else {
                            failure.code
                        },
                    })
                }
            }
            result => result,
        }
    }
}
pub const ACTOR: &str = "(SELECT user_id FROM actor)";

#[derive(Clone, Copy)]
pub enum Access {
    Session,
    Permission(&'static str),
    Both(&'static str, &'static str),
    Either(&'static str, &'static str),
    Member([&'static str; 3], bool),
}

impl Access {
    fn grants(self) -> Option<(&'static str, Option<&'static str>)> {
        match self {
            Self::Permission(cap) => Some((cap, None)),
            Self::Both(cap, other) | Self::Either(cap, other) => Some((cap, Some(other))),
            _ => None,
        }
    }
}
pub struct Section {
    pub key: &'static str,
    pub page: PageQuery,
    pub size: usize,
    pub path: Option<String>,
}
pub struct Lookup {
    pub sql: String,
    pub id: String,
}

pub enum Read {
    Rows(PageQuery),
    Expanded(fn(&Context) -> Result<Value>, Vec<Section>),
    Detail(fn(&Context) -> Result<Value>),
    Page {
        sql: String,
        args: Vec<Value>,
        view: fn(&Value) -> Result<Value>,
        filters: Value,
        order: PageOrder,
    },
}
impl Read {
    pub fn page(
        sql: impl Into<String>,
        args: Vec<Value>,
        view: fn(&Value) -> Result<Value>,
    ) -> Self {
        Self::Page {
            sql: sql.into(),
            args,
            view,
            filters: json!({}),
            order: PageOrder::IdAsc,
        }
    }
}

impl From<PageQuery> for Read {
    fn from(page: PageQuery) -> Self {
        Self::Page {
            sql: page.sql,
            args: page.args,
            view: page.view,
            filters: page.filters,
            order: page.order,
        }
    }
}

const CURSOR_TTL_MS: i64 = 15 * 60_000;
const CURSOR_DOMAIN: &[u8] = b"molis-auth/management-cursor/v1\0";

fn invalid_cursor() -> Failure {
    Failure {
        status: 400,
        code: "INVALID_REQUEST",
    }
}

fn cursor_mac(a: &Auth, payload: &str) -> Result<Hmac<Sha256>> {
    let key = a.env.secret("AUTH_WEB_SESSION_KEY")?.to_string();
    let key = URL_SAFE_NO_PAD
        .decode(key)
        .map_err(|_| Failure::unavailable())?;
    ensure(key.len() == 32, 503, "AUTH_UNAVAILABLE")?;
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).map_err(|_| Failure::unavailable())?;
    mac.update(CURSOR_DOMAIN);
    mac.update(payload.as_bytes());
    Ok(mac)
}

fn open_cursor(a: &Auth, cursor: &str, request_scope: &str) -> Result<Value> {
    let (payload, signature) = cursor.split_once('.').ok_or_else(invalid_cursor)?;
    let signature = URL_SAFE_NO_PAD
        .decode(signature)
        .map_err(|_| invalid_cursor())?;
    cursor_mac(a, payload)?
        .verify_slice(&signature)
        .map_err(|_| invalid_cursor())?;
    let payload = URL_SAFE_NO_PAD
        .decode(payload)
        .map_err(|_| invalid_cursor())?;
    let value: Value = serde_json::from_slice(&payload).map_err(|_| invalid_cursor())?;
    ensure(
        value["requestScope"] == request_scope && number(&value, "exp") > now(),
        400,
        "INVALID_REQUEST",
    )?;
    Ok(value)
}

fn sign_cursor(a: &Auth, scope: &str, authority: &Value, anchor: Value) -> Result<Value> {
    let payload = URL_SAFE_NO_PAD.encode(
        json!({
            "requestScope":scope,
            "scopeHash":hash(&authority.to_string()),
            "authority":authority,
            "anchor":anchor,
            "exp":now()/60_000*60_000+CURSOR_TTL_MS,
        })
        .to_string(),
    );
    let signature = URL_SAFE_NO_PAD.encode(cursor_mac(a, &payload)?.finalize().into_bytes());
    Ok(format!("{payload}.{signature}").into())
}

struct Snapshot<'a> {
    service: Service<'a>,
    ctx: Context,
}
impl Snapshot<'_> {
    fn authority(&self) -> Value {
        let Snapshot { service, ctx } = self;
        json!({
            "user":service.s["user_id"],
            "client":service.s["client_id"],
            "environment":service.c["environment_id"],
            "membership":ctx.member["id"],
            "memberVersion":ctx.member["version"],
            "permissionVersion":ctx.permission["version"],
            "tenantVersion":ctx.tenant["version"],
        })
    }
}

struct ReadQuery<'a> {
    a: &'a Auth,
    action: &'a Action,
    access: Access,
    lookup: Option<&'a Lookup>,
    digest: String,
    principal_sql: String,
    principal_args: Vec<Value>,
    search: bool,
}

pub(crate) fn first(rows: &mut impl Iterator<Item = Vec<Value>>) -> Result<Value> {
    Ok(rows
        .next()
        .ok_or_else(Failure::unavailable)?
        .into_iter()
        .next()
        .unwrap_or(Value::Null))
}

impl<'a> ReadQuery<'a> {
    fn prerequisites(&self, credential: D1PreparedStatement) -> Result<Vec<D1PreparedStatement>> {
        let who = login_sessions::ACCESS_USER_ID;
        let mut statements = vec![credential];
        match self.access {
            Access::Session => {}
            Access::Permission(_) | Access::Either(..) | Access::Both(..) => {},
            Access::Member(..) => statements.extend([
                self.a.s.statement(
                    "SELECT id,status,version FROM auth_tenant WHERE id=?",
                    vec![self.action.tenant_id.clone().into()],
                )?,
                self.a.s.statement(
                    &format!("SELECT * FROM auth_tenant_membership WHERE user_id={who} AND {ACTIVE_MEMBER}"),
                    vec![self.digest.clone().into(), self.action.tenant_id.clone().into()],
                )?,
            ]),
        }
        Ok(statements)
    }

    fn context(
        &self,
        rows: &mut impl Iterator<Item = Vec<Value>>,
        include_lookup: bool,
    ) -> Result<Snapshot<'a>> {
        let (s, c) = login_sessions::active_result(
            self.a,
            first(rows)?,
            self.digest.clone(),
            &self.a.header("Origin"),
        )?;
        let service = Service { a: self.a, s, c };
        let mut ctx = Context::new();
        match self.access {
            Access::Session => {}
            access @ (Access::Permission(_) | Access::Both(..) | Access::Either(..)) => {
                let version = &service.c["primary_grant_version"];
                let other = &service.c["other_grant_version"];
                let permitted = match access {
                    Access::Both(..) => !version.is_null() && !other.is_null(),
                    Access::Either(..) => !version.is_null() || !other.is_null(),
                    _ => !version.is_null(),
                };
                ensure(permitted, 403, "FORBIDDEN")?;
                ctx.permission = json!({"version":version});
            }
            Access::Member(roles, allow_disabled) => {
                ctx.tenant = first(rows)?;
                ctx.member = first(rows)?;
                let can_read_disabled = allow_disabled
                    && serde_json::from_value::<crate::core::role_policy::model::Role>(
                        ctx.member["role"].clone(),
                    )
                    .is_ok_and(|role| role.can_read_disabled_tenant());
                require_member_with_status(&ctx, &roles, can_read_disabled)?;
            }
        }
        if include_lookup && self.lookup.is_some() {
            ctx.record = first(rows)?;
            ensure(!ctx.record.is_null(), 404, "NOT_FOUND")?;
        }
        Ok(Snapshot { service, ctx })
    }

    fn actor(&self, expected: Option<&Value>) -> (String, Vec<Value>) {
        let mut values = self.principal_args.clone();
        let mut required = Vec::new();
        if let Some(authority) = expected {
            required.push("principal.user_id=? AND principal.client_id=?".to_owned());
            values.extend([authority["user"].clone(), authority["client"].clone()]);
        }
        match self.access {
            Access::Session => {}
            Access::Permission(permission) => {
                values.push(permission.into());
                let mut sql = format!(
                    "EXISTS(SELECT 1 FROM auth_platform_permission WHERE user_id=principal.user_id AND {ACTIVE_PERMISSION}"
                );
                if let Some(authority) = expected {
                    sql.push_str(" AND version=?");
                    values.push(authority["permissionVersion"].clone());
                }
                required.push(sql + ")");
            }
            access @ (Access::Both(primary, other) | Access::Either(primary, other)) => {
                let operator = if matches!(access, Access::Both(..)) {
                    "AND"
                } else {
                    "OR"
                };
                let gate = "EXISTS(SELECT 1 FROM auth_platform_permission WHERE user_id=principal.user_id AND permission=? AND status='ACTIVE')";
                required.push(format!("({gate} {operator} {gate})"));
                values.extend([primary.into(), other.into()]);
            }
            Access::Member(roles, allow_disabled) => {
                values.extend([self.action.tenant_id.clone().into(), json!(roles)]);
                let mut sql = format!(
                    "EXISTS(SELECT 1 FROM auth_tenant_membership
                     WHERE user_id=principal.user_id AND {ACTIVE_MEMBER}
                     AND role IN (SELECT value FROM json_each(?))"
                );
                if let Some(authority) = expected {
                    sql.push_str(" AND id=? AND version=?");
                    values.extend([
                        authority["membership"].clone(),
                        authority["memberVersion"].clone(),
                    ]);
                }
                sql.push_str(" AND EXISTS(SELECT 1 FROM auth_tenant WHERE id=tenant_id AND ");
                sql.push_str(if allow_disabled {
                    "(status='ACTIVE' OR (status='DISABLED' AND auth_tenant_membership.role IN ('OWNER','ADMIN')))"
                } else {
                    "status='ACTIVE'"
                });
                if let Some(authority) = expected {
                    sql.push_str(" AND version=?");
                    values.push(authority["tenantVersion"].clone());
                }
                required.push(sql + "))");
            }
        }
        let clause = if required.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", required.join(" AND "))
        };
        (
            format!(
                "WITH actor AS (SELECT principal.* FROM ({}) principal{clause})",
                self.principal_sql
            ),
            values,
        )
    }

    fn lookup_statement(&self) -> Result<Option<D1PreparedStatement>> {
        self.lookup.as_ref().map(|target| {
            let (actor, mut values) = self.actor(None);
            values.push(target.id.clone().into());
            self.a.s.statement(
                &format!("{actor} SELECT * FROM ({}) LIMIT CASE WHEN EXISTS(SELECT 1 FROM actor) THEN 1 ELSE 0 END", target.sql),
                values,
            )
        }).transpose()
    }

    fn page(
        &self,
        size: usize,
        sql: &str,
        args: &[Value],
        order: PageOrder,
        cursor: Option<&Value>,
    ) -> Result<D1PreparedStatement> {
        let (actor, mut values) = self.actor(cursor.map(|saved| &saved["authority"]));
        values.extend_from_slice(args);
        let (anchor, sort) = if let Some(column) = order.time_column() {
            let sort = format!("{column} DESC, id DESC");
            let anchor = if let Some(saved) = cursor {
                ensure(
                    saved["anchor"]["time"].is_i64() && saved["anchor"]["id"].is_string(),
                    400,
                    "INVALID_REQUEST",
                )?;
                values.extend([
                    saved["anchor"]["time"].clone(),
                    saved["anchor"]["id"].clone(),
                ]);
                format!(" WHERE ({column},id)<(?,?)")
            } else {
                String::new()
            };
            (anchor, sort)
        } else {
            values.push(cursor.map_or_else(|| json!(""), |saved| saved["anchor"]["after"].clone()));
            (" WHERE id>?".into(), "id".into())
        };
        let gate = if self.search {
            values.extend([now().into(), crate::platform::protocol::LIMIT.into()]);
            "EXISTS(SELECT 1 FROM actor) AND NOT EXISTS(SELECT 1 FROM auth_rate_bucket WHERE bucket_hash='platform:search:'||(SELECT user_id FROM actor) AND expires_at>? AND hits>=?)"
        } else {
            "EXISTS(SELECT 1 FROM actor)"
        };

        values.push(size.into());
        // SQLite evaluates LIMIT first. A zero limit skips the protected
        // SELECT, even when its row projection or WHERE expression can fail.
        self.a.s.statement(
            &format!("{actor} SELECT * FROM ({sql}){anchor} ORDER BY {sort} LIMIT CASE WHEN {gate} THEN ? ELSE 0 END"),
            values,
        )
    }

    fn credential(&self) -> Result<D1PreparedStatement> {
        login_sessions::credential_with_grants(self.a, &self.digest, false, self.access.grants())
    }
}

pub async fn read(
    a: &Auth,
    action: &Action,
    access: Access,
    lookup: Option<Lookup>,
    plan: Result<Read>,
) -> Result<Value> {
    let digest = login_sessions::token_digest(login_sessions::bearer(&a.header("Authorization")))?;
    let (principal_sql, principal_args) = login_sessions::active_actor(a, &digest);
    let search = matches!(&plan,Ok(Read::Page{filters,..}) if action.path.starts_with("/api/v1/platform/") && filters["q"].as_str().is_some_and(|s|!s.trim().is_empty()));
    let query = ReadQuery {
        a,
        action,
        access,
        lookup: lookup.as_ref(),
        digest,
        principal_sql,
        principal_args,
        search,
    };
    let parsed_page = match &plan {
        Ok(Read::Page { filters, order, .. }) => Some((|| -> Result<_> {
            let page = PageRequest::parse(a, filters)?;
            let scope = hash(&json!({
                "path":action.path,"limit":page.limit,"filters":filters,"order":order.time_column()
            }).to_string());
            let cursor = page
                .cursor
                .as_deref()
                .map(|raw| open_cursor(a, raw, &scope))
                .transpose()?;
            Ok((page.limit, scope, cursor))
        })()),
        _ => None,
    };
    let browser = a.s.read_fence()?;
    let has_fence = browser.is_some();
    let mut statements = browser.into_iter().collect::<Vec<_>>();
    statements.extend(query.prerequisites(query.credential()?)?);
    statements.extend(query.lookup_statement()?);
    if let (
        Ok(Read::Page {
            sql, args, order, ..
        }),
        Some(Ok((limit, _, cursor))),
    ) = (&plan, &parsed_page)
    {
        statements.push(query.page(limit + 1, sql, args, *order, cursor.as_ref())?);
    }
    if let Ok(Read::Rows(page)) = &plan {
        let (actor, mut values) = query.actor(None);
        values.extend_from_slice(&page.args);
        statements.push(a.s.statement(&format!("{actor} SELECT * FROM ({}) ORDER BY id LIMIT CASE WHEN EXISTS(SELECT 1 FROM actor) THEN -1 ELSE 0 END",page.sql),values)?);
    }
    if let Ok(Read::Expanded(_, sections)) = &plan {
        for section in sections {
            statements.push(query.page(
                section.size + 1,
                &section.page.sql,
                &section.page.args,
                section.page.order,
                None,
            )?);
        }
    }

    if search {
        statements.push(crate::platform::protocol::rate_read(
            a,
            &query.digest,
            "platform:search",
        )?);
    }
    let mut rows = match a.s.batch_read(statements).await {
        Ok(rows) => rows.into_iter(),
        Err(error) => {
            // SQL compilation can fail before SQLite evaluates the authorization gate.
            let principal = query.prerequisites(query.credential()?)?;
            query.context(&mut a.s.batch_read(principal).await?.into_iter(), false)?;
            return Err(error);
        }
    };
    if has_fence {
        ensure(!first(&mut rows)?.is_null(), 409, "VERSION_CONFLICT")?;
    }
    let snapshot = query.context(&mut rows, true)?;
    match plan? {
        Read::Detail(view) => view(&snapshot.ctx),
        Read::Rows(page) => Ok(json!(
            rows.next()
                .ok_or_else(Failure::unavailable)?
                .iter()
                .map(page.view)
                .collect::<Result<Vec<_>>>()?
        )),
        Read::Expanded(view, sections) => {
            let mut data = view(&snapshot.ctx)?;
            for section in sections {
                let records = rows.next().ok_or_else(Failure::unavailable)?;
                let items = records
                    .iter()
                    .take(section.size)
                    .map(section.page.view)
                    .collect::<Result<Vec<_>>>()?;
                data[section.key] = if let Some(path) = section.path {
                    let next = if records.len() > section.size {
                        let scope=hash(&json!({"path":path,"limit":section.size,"filters":section.page.filters,"order":section.page.order.time_column()}).to_string());
                        sign_cursor(
                            a,
                            &scope,
                            &snapshot.authority(),
                            section.page.order.anchor(&records[section.size - 1]),
                        )?
                    } else {
                        Value::Null
                    };
                    json!({"items":items,"nextCursor":next})
                } else {
                    json!(items)
                };
            }
            Ok(data)
        }
        Read::Page { view, order, .. } => {
            let (limit, scope, cursor) = parsed_page.ok_or_else(Failure::unavailable)??;
            let authority = snapshot.authority();
            if let Some(cursor) = cursor {
                ensure(
                    cursor["scopeHash"] == hash(&authority.to_string()),
                    400,
                    "INVALID_REQUEST",
                )?;
            }
            if search {
                let bucket = rows
                    .next_back()
                    .ok_or_else(Failure::unavailable)?
                    .into_iter()
                    .next()
                    .unwrap_or_default();
                crate::platform::protocol::check_rate(a, &bucket)?;
                let mut writes = base(&snapshot.service)?;
                writes.push(crate::platform::protocol::charge(
                    &snapshot.service,
                    "platform:search",
                )?);
                a.s.batch(writes, "VERSION_CONFLICT").await?;
            }
            let rows = rows.next().ok_or_else(Failure::unavailable)?;
            let items = rows
                .iter()
                .take(limit)
                .map(view)
                .collect::<Result<Vec<_>>>()?;
            let next = if rows.len() > limit {
                sign_cursor(a, &scope, &authority, order.anchor(&rows[limit - 1]))?
            } else {
                Value::Null
            };
            Ok(json!({"items":items,"nextCursor":next}))
        }
    }
}
