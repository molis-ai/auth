//! Ownership transfer swaps roles atomically.
use crate::{
    auth::management_access::{self as protocol, ACTOR, Read},
    auth::management_access::{Action, Change, Context, Service, expected},
    core::http::*,
    core::security::uuid,
    team::{MEMBER_WITH_USER, TENANTS, member_view},
};
use serde_json::{Value, json};
pub(super) fn view(r: &Value) -> Value {
    json!({"transferId":r["id"],"tenantId":r["tenant_id"],"fromMembershipId":r["from_membership_id"],"toMembershipId":r["to_membership_id"],"status":if r["status"]=="PENDING"&&number(r,"expires_at")<=now(){json!("EXPIRED")}else{r["status"].clone()},"expiresAt":iso(&r["expires_at"]),"version":r["version"]})
}
pub fn list() -> Read {
    Read::page(
        format!(
            "SELECT x.*,t.name tenant_name,f.id my_membership_id FROM auth_tenant_membership f
                 JOIN auth_ownership_transfer x ON x.from_membership_id=f.id
                 JOIN auth_tenant t ON t.id=x.tenant_id
                 WHERE t.status='ACTIVE' AND f.user_id={ACTOR} AND f.status='ACTIVE'
             UNION
             SELECT x.*,t.name tenant_name,m.id my_membership_id FROM auth_tenant_membership m
                 JOIN auth_ownership_transfer x ON x.to_membership_id=m.id
                 JOIN auth_tenant t ON t.id=x.tenant_id
                 WHERE t.status='ACTIVE' AND m.user_id={ACTOR} AND m.status='ACTIVE'"
        ),
        vec![],
        |row| {
            let mut transfer = view(row);
            transfer["tenantName"] = row["tenant_name"].clone();
            transfer["myMembershipId"] = row["my_membership_id"].clone();
            Ok(transfer)
        },
    )
}
impl Service<'_> {
    pub async fn transfer_context(&self, ctx: &mut Context, action: &Action) -> Result<()> {
        let select = |sql: &str| self.a.s.statement(sql, vec![action.id.clone().into()]);
        let member = |column| {
            select(&format!(
                "{MEMBER_WITH_USER} WHERE (m.id,m.tenant_id) = (
                SELECT {column},tenant_id FROM auth_ownership_transfer WHERE id=?)"
            ))
        };
        let [record, from, to, tenant] = <[_; 4]>::try_from(self.a.s.batch_read(vec![
            select("SELECT * FROM auth_ownership_transfer WHERE id=?")?,
            member("from_membership_id")?,
            member("to_membership_id")?,
            select(&format!("{TENANTS} WHERE t.id=(SELECT tenant_id FROM auth_ownership_transfer WHERE id=?)"))?,
        ]).await?).map_err(|_| Failure::unavailable())?
            .map(|rows| rows.into_iter().next().unwrap_or_default());
        ensure(
            !record.is_null() && !from.is_null() && !to.is_null(),
            404,
            "NOT_FOUND",
        )?;
        ctx.record = record;
        ctx.from = from;
        ctx.to = to;
        let actor = if action.op == "transfer.accept" {
            &ctx.to
        } else {
            &ctx.from
        };
        ensure(
            actor["user_id"] == self.user() && actor["status"] == "ACTIVE",
            404,
            "NOT_FOUND",
        )?;
        if action.op == "transfer.cancel" {
            let policy = crate::role_policy::load_team(self.a).await?;
            let protocol::Access::Member(roles, _) = policy.access("team.owner.transfer")? else {
                return Err(Failure::unavailable());
            };
            ensure(
                actor["role"]
                    .as_str()
                    .is_some_and(|role| roles.contains(&role)),
                403,
                "FORBIDDEN",
            )?;
            ctx.guards
                .push(crate::role_policy::team_write_guard(self.a, &policy)?);
        }
        ctx.guards.push(self.member_guard(actor)?);
        ensure(!tenant.is_null(), 404, "NOT_FOUND")?;
        ctx.tenant = tenant;
        ensure(ctx.tenant["status"] == "ACTIVE", 403, "TENANT_DISABLED")?;
        ctx.guards.push(self.tenant_guard(&ctx.tenant, true)?);
        Ok(())
    }
    pub async fn transfer_change(
        &self,
        action: &Action,
        ctx: &Context,
        b: &Value,
    ) -> Result<Change> {
        let n = now();
        if action.op == "transfer.create" {
            expected(b, &ctx.tenant)?;
            let target = self
                .membership(&text(b, "targetMembershipId"), &text(&ctx.tenant, "id"))
                .await?;
            ensure(
                target["status"] == "ACTIVE"
                    && target["user_status"] == "ACTIVE"
                    && target["id"] != ctx.member["id"],
                400,
                "INVALID_REQUEST",
            )?;
            let id = uuid();
            let expires = n + protocol::ttl("transferTtlSeconds");
            let row = json!({"id":id,"tenant_id":ctx.tenant["id"],"from_membership_id":ctx.member["id"],"to_membership_id":target["id"],"status":"PENDING","version":0,"expires_at":expires});
            let w=vec![self.member_guard(&target)?,self.a.s.guard("EXISTS(SELECT 1 FROM auth_user WHERE id=? AND status='ACTIVE')",vec![target["user_id"].clone()])?,self.a.s.statement("UPDATE auth_ownership_transfer SET status='EXPIRED',version=version+1,resolved_at=? WHERE tenant_id=? AND status='PENDING' AND expires_at<=?",vec![n.into(),ctx.tenant["id"].clone(),n.into()])?,self.a.s.statement("INSERT INTO auth_ownership_transfer(id,tenant_id,from_membership_id,to_membership_id,status,created_at,expires_at) VALUES (?,?,?,?,'PENDING',?,?)",vec![id.into(),ctx.tenant["id"].clone(),ctx.member["id"].clone(),target["id"].clone(),n.into(),expires.into()])?];
            return Ok(Change {
                result: view(&row),
                writes: w,
                target_user: target["user_id"].clone(),
            });
        }
        let mut row = ctx.record.clone();
        expected(b, &row)?;
        ensure(
            row["status"] == "PENDING" && number(&row, "expires_at") > n,
            409,
            "VERSION_CONFLICT",
        )?;
        let mut w = vec![self.record_guard("auth_ownership_transfer", &row, true)?];
        row["version"] = (number(&row, "version") + 1).into();
        let result = if action.op == "transfer.cancel" {
            row["status"] = "CANCELLED".into();
            view(&row)
        } else {
            ensure(
                ctx.from["status"] == "ACTIVE"
                    && ctx.from["role"] == "OWNER"
                    && ctx.to["status"] == "ACTIVE"
                    && ctx.to["role"] != "OWNER"
                    && ctx.from["user_status"] == "ACTIVE"
                    && ctx.to["user_status"] == "ACTIVE",
                409,
                "VERSION_CONFLICT",
            )?;
            w.extend([
                self.member_guard(&ctx.from)?,
                self.member_guard(&ctx.to)?,
                self.a.s.guard(
                    "(SELECT count(*) FROM auth_user WHERE id IN (?,?) AND status='ACTIVE')=2",
                    vec![ctx.from["user_id"].clone(), ctx.to["user_id"].clone()],
                )?,
            ]);
            // The partial unique OWNER index requires demotion first; the D1 batch
            // is one transaction and its final guard requires exactly one owner.
            w.push(self.a.s.statement(
                "UPDATE auth_tenant_membership SET role='MEMBER',version=version+1 WHERE id=?",
                vec![ctx.from["id"].clone()],
            )?);
            w.push(self.a.s.statement(
                "UPDATE auth_tenant_membership SET role='OWNER',version=version+1 WHERE id=?",
                vec![ctx.to["id"].clone()],
            )?);
            w.push(self.a.s.statement(
                "UPDATE auth_tenant SET version=version+1,updated_at=? WHERE id=?",
                vec![n.into(), ctx.tenant["id"].clone()],
            )?);
            w.push(self.a.s.guard("(SELECT count(*) FROM auth_tenant_membership WHERE tenant_id=? AND status='ACTIVE' AND role='OWNER')=1",vec![ctx.tenant["id"].clone()])?);
            let mut from = ctx.from.clone();
            from["role"] = "MEMBER".into();
            from["version"] = (number(&from, "version") + 1).into();
            let mut to = ctx.to.clone();
            to["role"] = "OWNER".into();
            to["version"] = (number(&to, "version") + 1).into();
            row["status"] = "ACCEPTED".into();
            json!({"transfer":view(&row),"previousOwner":member_view(&from),"owner":member_view(&to),"tenantVersion":number(&ctx.tenant,"version")+1})
        };
        w.push(self.a.s.statement("UPDATE auth_ownership_transfer SET status=?,version=version+1,resolved_at=? WHERE id=?",vec![row["status"].clone(),n.into(),row["id"].clone()])?);
        Ok(Change {
            result,
            writes: w,
            target_user: ctx.to["user_id"].clone(),
        })
    }
}

impl Service<'_> {
    pub(super) async fn platform_transfer_owner(
        &self,
        ctx: &Context,
        body: &Value,
    ) -> Result<Change> {
        expected(body, &ctx.tenant)?;
        let tenant = &ctx.tenant["id"];
        let previous = &ctx.tenant["owner_user_id"];
        let target = &body["newOwnerUserId"];
        ensure(target != previous, 409, "VERSION_CONFLICT")?;

        let member = |user: &Value| {
            self.a.s.statement(
                "SELECT * FROM auth_tenant_membership WHERE tenant_id=? AND user_id=? AND status='ACTIVE'",
                vec![tenant.clone(), user.clone()],
            )
        };
        let [old_members, new_users, new_members]: [Vec<Value>; 3] = self
            .a
            .s
            .batch_read(vec![
                member(previous)?,
                self.a
                    .s
                    .statement(super::ACTIVE_OWNER_PROFILE, vec![target.clone()])?,
                member(target)?,
            ])
            .await?
            .try_into()
            .map_err(|_| Failure::unavailable())?;
        let owner = old_members
            .into_iter()
            .next()
            .filter(|m| m["role"] == "OWNER")
            .ok_or(Failure {
                status: 409,
                code: "VERSION_CONFLICT",
            })?;
        let new_user = new_users.into_iter().next().ok_or(Failure {
            status: 404,
            code: "NOT_FOUND",
        })?;
        let new_member = new_members.into_iter().next();
        let n = now();
        let mut writes = vec![
            self.member_guard(&owner)?,
            self.a.s.guard(
                "EXISTS(SELECT 1 FROM auth_user WHERE id=? AND status='ACTIVE')",
                vec![target.clone()],
            )?,
        ];
        writes.push(if let Some(member) = &new_member {
            self.member_guard(member)?
        } else {
            self.a.s.guard(
                "NOT EXISTS(SELECT 1 FROM auth_tenant_membership WHERE tenant_id=? AND user_id=? AND status='ACTIVE')",
                vec![tenant.clone(), target.clone()],
            )?
        });
        writes.push(self.a.s.statement(
            "UPDATE auth_tenant_membership SET role='ADMIN',version=version+1 WHERE id=?",
            vec![owner["id"].clone()],
        )?);
        writes.push(if let Some(member) = &new_member {
            self.a.s.statement(
                "UPDATE auth_tenant_membership SET role='OWNER',version=version+1 WHERE id=?",
                vec![member["id"].clone()],
            )?
        } else {
            self.a.s.statement(
                "INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at,version)
                 VALUES (?1,?2,?3,'OWNER','ACTIVE',?4,
                    (SELECT COALESCE(MAX(version)+1,0) FROM auth_tenant_membership WHERE tenant_id=?2 AND user_id=?3))",
                vec![uuid().into(), tenant.clone(), target.clone(), n.into()],
            )?
        });
        writes.push(self.a.s.statement(
            "UPDATE auth_ownership_transfer
             SET status=CASE WHEN expires_at<=? THEN 'EXPIRED' ELSE 'CANCELLED' END,
                 version=version+1,resolved_at=? WHERE tenant_id=? AND status='PENDING'",
            vec![n.into(), n.into(), tenant.clone()],
        )?);
        writes.push(self.a.s.statement(
            "UPDATE auth_tenant SET version=version+1,updated_at=? WHERE id=?",
            vec![n.into(), tenant.clone()],
        )?);
        let mut updated = ctx.tenant.clone();
        updated["owner_user_id"] = target.clone();
        updated["owner_display_name"] = new_user["display_name"].clone();
        updated["owner_email"] = new_user["email"].clone();
        updated["member_count"] =
            (number(&updated, "member_count") + i64::from(new_member.is_none())).into();
        updated["updated_at"] = n.into();
        updated["version"] = (number(&updated, "version") + 1).into();
        Ok(Change {
            result: super::platform_view(&updated),
            writes,
            target_user: target.clone(),
        })
    }
}
