use std::{collections::BTreeMap, sync::LazyLock};

use serde::{Deserialize, Serialize};

pub(crate) const SUBSCRIPTION: &str = "subscription-management";
pub(crate) const ROLES: [Role; 4] = [Role::Owner, Role::Admin, Role::Member, Role::Personal];

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub(crate) enum Role {
    Owner,
    Admin,
    Member,
    #[serde(rename = "SELF")]
    Personal,
}

impl Role {
    pub(crate) const fn can_read_disabled_tenant(self) -> bool {
        matches!(self, Self::Owner | Self::Admin)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub(crate) enum Grant {
    None,
    #[serde(rename = "SELF")]
    SelfOnly,
    All,
}

pub(crate) type Grants = BTreeMap<String, BTreeMap<Role, Grant>>;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Guard {
    OwnerOnly,
    NoMemberManage,
    NoMemberFinance,
    NoMemberFinanceAll,
    NoSelf,
    SelfAll,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Capability {
    pub(crate) code: String,
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) allow_disabled: bool,
    pub(crate) supports_self: bool,
    guards: Vec<Guard>,
    defaults: BTreeMap<Role, Grant>,
}

impl Capability {
    pub(crate) fn allows(&self, role: Role, grant: Grant) -> bool {
        (self.supports_self || grant != Grant::SelfOnly)
            && self.guards.iter().all(|guard| match guard {
                Guard::OwnerOnly => {
                    grant
                        == if role == Role::Owner {
                            Grant::All
                        } else {
                            Grant::None
                        }
                }
                Guard::NoMemberManage => match role {
                    Role::Owner => grant == Grant::All,
                    Role::Member => grant == Grant::None,
                    _ => true,
                },
                Guard::NoMemberFinance => role != Role::Member || grant == Grant::None,
                Guard::NoMemberFinanceAll => role != Role::Member || grant != Grant::All,
                Guard::SelfAll => role != Role::Personal || grant == Grant::All,
                Guard::NoSelf => role != Role::Personal || grant == Grant::None,
            })
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Definition {
    pub(crate) scope_id: String,
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) capabilities: Vec<Capability>,
}

impl Definition {
    pub(crate) fn default_grants(&self) -> Grants {
        self.capabilities
            .iter()
            .map(|item| (item.code.clone(), item.defaults.clone()))
            .collect()
    }

    pub(crate) fn capability(&self, code: &str) -> Option<&Capability> {
        self.capabilities.iter().find(|item| item.code == code)
    }

    pub(crate) fn valid(&self, grants: &Grants) -> bool {
        grants.len() == self.capabilities.len()
            && self.capabilities.iter().all(|item| {
                grants.get(&item.code).is_some_and(|values| {
                    ROLES.iter().all(|role| {
                        values
                            .get(role)
                            .is_some_and(|grant| item.allows(*role, *grant))
                    })
                })
            })
    }
}

pub(crate) fn definitions() -> &'static [Definition] {
    static DICTIONARY: LazyLock<Vec<Definition>> = LazyLock::new(|| {
        let scopes: Vec<Definition> = serde_json::from_str(include_str!("role-policies.json"))
            .unwrap_or_else(|error| unreachable!("invalid built-in role policies: {error}"));
        scopes
    });
    &DICTIONARY
}

pub(crate) fn definition(scope: &str) -> Option<&'static Definition> {
    definitions().iter().find(|item| {
        item.scope_id == scope && !item.name.is_empty() && !item.description.is_empty()
    })
}

pub(crate) fn grant(grants: &Grants, role: Role, code: &str) -> Grant {
    grants
        .get(code)
        .and_then(|values| values.get(&role))
        .copied()
        .unwrap_or(Grant::None)
}

#[cfg(test)]
mod role_policy_tests {
    use super::*;

    #[test]
    fn work_personal_grants_survive_team_edits() {
        let scope = definition("molis-work").unwrap();
        for code in [
            "work.project.create",
            "work.project.delete",
            "work.plugin.manage",
            "work.approval.decide",
            "work.memory.manage",
            "work.sync.use",
            "work.sync.restore",
            "work.sync.purge",
            "work.ai.invoke",
        ] {
            let mut grants = scope.default_grants();
            let row = grants.get_mut(code).unwrap();
            row.insert(Role::Admin, Grant::None);
            assert!(scope.valid(&grants), "{code}");
            for grant in [Grant::None, Grant::SelfOnly] {
                grants.get_mut(code).unwrap().insert(Role::Personal, grant);
                assert!(!scope.valid(&grants), "{code}");
            }
        }
        for code in [
            "work.im.read",
            "work.im.post",
            "work.im.share.manage",
            "work.ai.policy",
        ] {
            let item = scope.capability(code).unwrap();
            assert!(!item.allows(Role::Personal, Grant::All), "{code}");
        }
        for item in &scope.capabilities {
            assert_eq!(item.allow_disabled, item.code == "work.im.read");
        }
        for code in ["work.sync.purge", "work.im.share.manage"] {
            assert!(
                !scope
                    .capability(code)
                    .unwrap()
                    .allows(Role::Member, Grant::All)
            );
        }
    }

    #[test]
    fn defaults_are_complete_and_guards_reject_escalation() {
        assert_eq!(definitions().len(), 3);
        for scope in definitions() {
            assert!(scope.valid(&scope.default_grants()), "{}", scope.name);
            for item in &scope.capabilities {
                for role in ROLES {
                    for grant in [Grant::None, Grant::SelfOnly, Grant::All] {
                        let mut changed = scope.default_grants();
                        changed.get_mut(&item.code).unwrap().insert(role, grant);
                        assert_eq!(scope.valid(&changed), item.allows(role, grant));
                    }
                }
            }
        }
        for (scope, code, role, grant) in [
            (
                "team-management",
                "team.member.invite",
                Role::Member,
                Grant::All,
            ),
            (
                "team-management",
                "team.owner.transfer",
                Role::Owner,
                Grant::None,
            ),
            (
                "team-management",
                "team.member.read",
                Role::Personal,
                Grant::All,
            ),
            (SUBSCRIPTION, "order.manage", Role::Member, Grant::All),
            (SUBSCRIPTION, "order.manage", Role::Owner, Grant::None),
            (SUBSCRIPTION, "order.read", Role::Member, Grant::All),
            (SUBSCRIPTION, "credit.ledger.read", Role::Member, Grant::All),
            (SUBSCRIPTION, "seat.manage", Role::Member, Grant::All),
            (SUBSCRIPTION, "seat.manage", Role::Owner, Grant::None),
            (SUBSCRIPTION, "seat.read", Role::Personal, Grant::All),
            (
                "molis-work",
                "work.project.delete",
                Role::Member,
                Grant::All,
            ),
        ] {
            assert!(
                !definition(scope)
                    .unwrap()
                    .capability(code)
                    .unwrap()
                    .allows(role, grant)
            );
        }
        let scope = definition(SUBSCRIPTION).unwrap();
        let mut grants = scope.default_grants();
        let known = grants.remove("order.manage").unwrap();
        assert!(!scope.valid(&grants));
        grants.insert("unknown".into(), known);
        assert!(!scope.valid(&grants));
    }
}
