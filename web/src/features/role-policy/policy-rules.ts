import { grants, policyRoles, type Capability, type Grant, type GrantMatrix, type PolicyScope, type Role } from "./types.ts";

export function allowedGrants(capability: Capability, role: Role): Grant[] {
  return grants.filter(grant =>
    (capability.supportsSelf || grant !== "SELF") &&
    (capability.guards ?? []).every(guard => {
      switch (guard) {
        case "owner-only": return grant === (role === "OWNER" ? "ALL" : "NONE");
        case "no-member-manage":
          if (role === "OWNER") return grant === "ALL";
          return role !== "MEMBER" || grant === "NONE";
        case "no-member-finance": return role !== "MEMBER" || grant === "NONE";
        case "no-member-finance-all": return role !== "MEMBER" || grant !== "ALL";
        case "self-all": return role !== "SELF" || grant === "ALL";
        case "no-self": return role !== "SELF" || grant === "NONE";
      }
    }),
  );
}

export function policyDiff(scope: PolicyScope, draft: GrantMatrix) {
  return scope.capabilities.flatMap(capability => policyRoles.flatMap(role => {
    const before = scope.grants[capability.code][role];
    const after = draft[capability.code][role];
    return before === after ? [] : [{ capability, role, before, after }];
  }));
}

export function canEditPolicies(capabilities: readonly string[]) {
  return capabilities.includes("APPLICATION_READ") && capabilities.includes("APPLICATION_WRITE");
}

export function lockReason(capability: Capability, role: Role) {
  if (allowedGrants(capability, role).length > 1) return "";
  const guards = capability.guards ?? [];
  if (guards.includes("owner-only")) return "「" + capability.name + "」只能由团队所有者执行。";
  if (role === "OWNER") return "团队所有者必须保留「" + capability.name + "」权限。";
  if (role === "SELF" && guards.includes("self-all")) return "个人云空间必须保留「" + capability.name + "」权限。";
  if (role === "SELF") return "「" + capability.name + "」只适用于团队。";
  return "普通成员不能使用「" + capability.name + "」。";
}

export function cloneGrants(grants: GrantMatrix): GrantMatrix {
  return Object.fromEntries(Object.entries(grants).map(([code, row]) => [code, { ...row }]));
}
