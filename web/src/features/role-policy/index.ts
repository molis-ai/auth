export { default as RolePolicyMatrix } from "./RolePolicyMatrix.vue";
export { userPolicyPath, useRolePolicies } from "./role-policy-store.ts";
export type { TeamRole } from "./types.ts";
export const loadTeamRolePermissions = () => import("./TeamRolePermissions.vue");
