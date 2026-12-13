export const teamRoles = ["OWNER", "ADMIN", "MEMBER"] as const;
export const policyRoles = [...teamRoles, "SELF"] as const;
export const grants = ["NONE", "SELF", "ALL"] as const;
export type TeamRole = (typeof teamRoles)[number];
export type Role = (typeof policyRoles)[number];
export type Grant = (typeof grants)[number];
export type GrantMatrix = Record<string, Record<Role, Grant>>;
export type Guard = "owner-only" | "no-member-manage" | "no-member-finance" | "no-member-finance-all" | "no-self" | "self-all";

export interface Capability {
  code: string;
  name: string;
  description: string;
  allowDisabled: boolean;
  supportsSelf: boolean;
  guards?: Guard[];
}
export interface PolicyScope {
  scopeId: string;
  name: string;
  description: string;
  capabilities: Capability[];
  policyVersion: number;
  grants: GrantMatrix;
  updatedAt?: string | null;
  updatedBy?: { userId: string; displayName: string | null } | null;
}

export const roleNames: Record<Role, string> = {
  OWNER: "所有者", ADMIN: "管理员", MEMBER: "普通成员", SELF: "个人云空间",
};
export const grantNames: Record<Grant, string> = {
  NONE: "无权限", SELF: "仅本人", ALL: "全部范围",
};
