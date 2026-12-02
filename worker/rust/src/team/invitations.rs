//! Directed invitations: possession of an id is never proof of recipient identity.
use super::TeamMutationContext;
use crate::{
    auth::management_access::{self as protocol, ACTOR, Read},
    auth::management_access::{Action, Change, Service, expected},
    core::http::*,
    core::security::uuid,
    delivery::{
        self,
        invitation_mail::{self, Notification},
    },
    team::member_view,
};
use serde_json::{Value, json};
fn first_verified_email(user: &str) -> String {
    format!("SELECT canonical_email FROM auth_user_email WHERE user_id={user} AND verified_at IS NOT NULL
             ORDER BY created_at,id LIMIT 1")
}

fn target(user: &str) -> String {
    format!(
        "((i.target_kind='USER' AND i.target_user_id={user}) OR
        (i.target_kind='EMAIL' AND EXISTS(SELECT 1 FROM auth_user_email e WHERE e.user_id={user}
         AND e.canonical_email=i.target_email AND e.verified_at IS NOT NULL)) OR
        (i.target_kind='PHONE' AND EXISTS(SELECT 1 FROM auth_user_phone p WHERE p.user_id={user}
         AND p.canonical_phone=i.target_phone)))"
    )
}
pub fn list(action: &Action) -> Read {
    if action.op == "invitation.list-tenant" {
        Read::page(
            "SELECT i.* FROM auth_tenant_invitation i WHERE i.tenant_id=?",
            vec![action.tenant_id.clone().into()],
            |row| Ok(view(row)),
        )
    } else {
        let cutoff = json!(now());
        let visible = "t.status='ACTIVE' AND i.status='PENDING' AND i.expires_at>?";
        Read::page(
            format!(
                "SELECT i.* FROM auth_tenant_invitation i
                     JOIN auth_tenant t ON t.id=i.tenant_id
                     WHERE i.target_kind='USER' AND i.target_user_id={ACTOR} AND {visible}
                     UNION
                     SELECT i.* FROM auth_user_email email
                     JOIN auth_tenant_invitation i ON i.target_email=email.canonical_email
                     JOIN auth_tenant t ON t.id=i.tenant_id
                     WHERE i.target_kind='EMAIL' AND email.user_id={ACTOR}
                       AND email.verified_at IS NOT NULL AND {visible}
                     UNION
                     SELECT i.* FROM auth_user_phone phone
                     JOIN auth_tenant_invitation i ON i.target_phone=phone.canonical_phone
                     JOIN auth_tenant t ON t.id=i.tenant_id
                     WHERE i.target_kind='PHONE' AND phone.user_id={ACTOR} AND {visible}"
            ),
            vec![cutoff.clone(), cutoff.clone(), cutoff],
            |row| Ok(view(row)),
        )
    }
}
pub(super) fn view(i: &Value) -> Value {
    let target = match text(i, "target_kind").as_str() {
        "EMAIL" => format!(
            "***@{}",
            text(i, "target_email").split('@').nth(1).unwrap_or("***")
        ),
        "PHONE" => format!(
            "+86 **** {}",
            text(i, "target_phone")
                .chars()
                .rev()
                .take(4)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<String>()
        ),
        _ => "账号邀请".into(),
    };
    json!({"invitationId":i["id"],"tenantId":i["tenant_id"],"targetSummary":target.chars().take(254).collect::<String>(),"status":if i["status"]=="PENDING"&&number(i,"expires_at")<=now(){json!("EXPIRED")}else{i["status"].clone()},"expiresAt":iso(&i["expires_at"]),"version":i["version"]})
}
impl Service<'_> {
    pub async fn invitation_context(&self, ctx: &mut TeamMutationContext, id: &str) -> Result<()> {
        let args = vec![id.into(), self.user(), self.user(), self.user()];
        let target = target("?");
        let [record, tenant] = <[_; 2]>::try_from(self.a.s.batch_read(vec![
            self.a.s.statement(
                &format!("SELECT i.* FROM auth_tenant_invitation i WHERE i.id=? AND {target}"),
                args.clone(),
            )?,
            self.a.s.statement(
                &format!("{} WHERE t.id=(SELECT tenant_id FROM auth_tenant_invitation WHERE id=?)", super::TENANTS),
                vec![id.into()],
            )?,
        ]).await?).map_err(|_| Failure::unavailable())?
            .map(|rows| rows.into_iter().next().unwrap_or_default());
        ensure(!record.is_null() && !tenant.is_null(), 404, "NOT_FOUND")?;
        ctx.record = record;
        ctx.tenant = tenant;
        ensure(ctx.tenant["status"] == "ACTIVE", 403, "TENANT_DISABLED")?;
        ctx.guards.extend([
            self.tenant_guard(&ctx.tenant, true)?,
            self.a.s.guard(
                &format!(
                    "EXISTS(SELECT 1 FROM auth_tenant_invitation i WHERE i.id=? AND {target})"
                ),
                args,
            )?,
        ]);
        Ok(())
    }
    pub(super) async fn notify_invitation(&self, kind: &str, invitation: &Value) {
        let started = now();
        let (channel, result) = match kind {
            "PHONE" => (
                "SMS",
                Ok(Notification::Skipped("sms_notification_unsupported")),
            ),
            _ => ("EMAIL", self.notify_email(invitation).await),
        };
        invitation_mail::record(self.a, channel, started, result);
    }

    async fn notify_email(&self, invitation: &Value) -> Result<Notification> {
        let verified_email = first_verified_email("i.target_user_id");
        let row = self
            .a
            .s
            .one(
                &format!(
                    "SELECT COALESCE(i.target_email, ({verified_email})) email,
                        i.expires_at,t.name tenant_name,u.display_name inviter_name
                 FROM auth_tenant_invitation i
                 JOIN auth_tenant t ON t.id=i.tenant_id AND t.status='ACTIVE'
                 JOIN auth_tenant_membership m ON m.id=i.inviter_membership_id
                 JOIN auth_user u ON u.id=m.user_id
                 WHERE i.id=? AND i.status='PENDING'"
                ),
                vec![invitation["invitationId"].clone()],
            )
            .await?;
        if row.is_null() {
            return Ok(Notification::Skipped("invitation_unavailable"));
        }
        let Some(email) = row["email"].as_str() else {
            return Ok(Notification::Skipped("no_verified_email"));
        };
        invitation_mail::send_invitation_live(
            self.a,
            &self.c["kind"],
            email,
            &text(&row, "tenant_name"),
            &text(&row, "inviter_name"),
            number(&row, "expires_at"),
        )
        .await
    }

    pub async fn invitation_change(
        &self,
        action: &Action,
        ctx: &TeamMutationContext,
        b: &Value,
    ) -> Result<Change> {
        let n = now();
        if action.op == "invitation.create" {
            self.a.rate_ip("tenant:invite", 60).await?;
            let target = &b["target"];
            let kind = text(target, "kind");
            let value = if kind == "EMAIL" {
                email(&target["value"])?
            } else {
                text(target, "value")
            };
            let id = uuid();
            let expires = n + protocol::ttl("invitationTtlSeconds");
            let row = json!({"id":id,"tenant_id":ctx.tenant["id"],"target_kind":kind,"target_email":if kind=="EMAIL"{json!(value)}else{Value::Null},"target_phone":if kind=="PHONE"{json!(value)}else{Value::Null},"target_user_id":if kind=="USER"{json!(value)}else{Value::Null},"status":"PENDING","version":0,"expires_at":expires});
            let mut w = vec![];
            if kind == "USER" {
                ensure(
                    !self
                        .a
                        .s
                        .one(
                            "SELECT id FROM auth_user WHERE id=? AND status='ACTIVE'",
                            vec![value.clone().into()],
                        )
                        .await?
                        .is_null(),
                    404,
                    "NOT_FOUND",
                )?;
                w.push(self.a.s.guard(
                    "EXISTS(SELECT 1 FROM auth_user WHERE id=? AND status='ACTIVE')",
                    vec![value.clone().into()],
                )?);
            }
            w.push(self.a.s.statement("INSERT INTO auth_tenant_invitation(id,tenant_id,target_kind,target_email,target_phone,target_user_id,inviter_membership_id,status,created_at,expires_at) VALUES (?,?,?,?,?,?,?,'PENDING',?,?)",vec![id.clone().into(),ctx.tenant["id"].clone(),row["target_kind"].clone(),row["target_email"].clone(),row["target_phone"].clone(),row["target_user_id"].clone(),ctx.member["id"].clone(),n.into(),expires.into()])?);
            if delivery::supports_invitation_notifications(
                &self.c["kind"],
                &self.c["delivery_mode"],
            ) {
                let user_email = if kind == "USER" {
                    self.a
                        .s
                        .one(&first_verified_email("?"), vec![value.clone().into()])
                        .await?
                } else {
                    Value::Null
                };
                let destination = match kind.as_str() {
                    "EMAIL" => Some(("EMAIL", value.as_str())),
                    "PHONE" => Some(("SMS", value.as_str())),
                    _ => user_email["canonical_email"]
                        .as_str()
                        .map(|email| ("EMAIL", email)),
                };
                if let Some((channel, destination)) = destination {
                    w.push(delivery::invitation_notification(
                        self.a, &self.c, channel, destination,
                        &json!({"invitationId":id,"tenantName":ctx.tenant["name"],"expiresAt":iso(&json!(expires))}),
                        expires,
                    )?);
                }
            }
            return Ok(Change::new(view(&row), w));
        }
        let mut row = ctx.record.clone();
        expected(b, &row)?;
        ensure(
            row["status"] == "PENDING" && number(&row, "expires_at") > n,
            409,
            "VERSION_CONFLICT",
        )?;
        let mut w = vec![self.record_guard("auth_tenant_invitation", &row, true)?];
        let mut membership = Value::Null;
        if action.op == "invitation.accept" {
            let state = self.a.s.one(
                "SELECT (SELECT json_object('id',id,'tenant_id',tenant_id,'user_id',user_id,'role',role,'status',status,'version',version)
                   FROM auth_tenant_membership WHERE tenant_id=?1 AND user_id=?2 AND status='ACTIVE') AS membership,
                   (SELECT COALESCE(MAX(version)+1,0) FROM auth_tenant_membership WHERE tenant_id=?1 AND user_id=?2) AS next_version",
                vec![row["tenant_id"].clone(), self.user()],
            ).await?;
            if !state["membership"].is_null() {
                membership = parsed(&state, "membership")?;
            }
            if membership.is_null() {
                let id = uuid();
                // Keep optimistic versions distinct across membership incarnations so
                // a stale leave request cannot target a newly joined membership.
                let version = number(&state, "next_version");
                membership = json!({"id":id,"tenant_id":row["tenant_id"],"user_id":self.user(),"role":"MEMBER","status":"ACTIVE","version":version});
                w.push(self.a.s.guard("NOT EXISTS(SELECT 1 FROM auth_tenant_membership WHERE tenant_id=? AND user_id=? AND status='ACTIVE')",vec![row["tenant_id"].clone(),self.user()])?);
                w.push(self.a.s.guard("(SELECT COALESCE(MAX(version)+1,0) FROM auth_tenant_membership WHERE tenant_id=? AND user_id=?)=?",vec![row["tenant_id"].clone(),self.user(),version.into()])?);
                w.push(self.a.s.statement("INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,version,joined_at) VALUES (?,?,?,'MEMBER','ACTIVE',?,?)",vec![id.into(),row["tenant_id"].clone(),self.user(),version.into(),n.into()])?);
                w.push(self.a.s.statement(
                    "UPDATE auth_tenant SET version=version+1,updated_at=? WHERE id=?",
                    vec![n.into(), row["tenant_id"].clone()],
                )?);
            } else {
                w.push(self.member_guard(&membership)?);
            }
            row["status"] = "ACCEPTED".into();
        } else {
            row["status"] = if action.op == "invitation.decline" {
                "DECLINED"
            } else {
                "REVOKED"
            }
            .into();
        }
        row["version"] = (number(&row, "version") + 1).into();
        w.push(self.a.s.statement("UPDATE auth_tenant_invitation SET status=?,accepted_membership_id=?,resolved_at=?,version=version+1 WHERE id=?",vec![row["status"].clone(),membership["id"].clone(),n.into(),row["id"].clone()])?);
        Ok(Change {
            result: if action.op == "invitation.accept" {
                json!({"invitation":view(&row),"membership":member_view(&membership)})
            } else {
                view(&row)
            },
            writes: w,
            target_user: if action.op == "invitation.revoke" {
                Value::Null
            } else {
                self.user()
            },
        })
    }
}
