import "./team-role-permissions.css";
export { default as RolePolicyMatrix } from "./RolePolicyMatrix.vue";
export {
  allowedGrants, grantNames, platformPolicyPath, policyDiff, policyRoles, roleNames,
  teamRoles, userPolicyPath, useRolePolicies,
} from "./role-policy.ts";
export type { Capability, Grant, GrantMatrix, PolicyScope, Role, TeamRole } from "./role-policy.ts";
export const loadTeamRolePermissions = () => import("./TeamRolePermissions.vue");
