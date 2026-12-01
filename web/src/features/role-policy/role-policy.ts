import { computed, onMounted, onScopeDispose, ref } from "vue";
import { AuthError } from "../../shared/api/account-client.ts";
import { useAccountContext } from "../../shared/api/account-context.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";

export const teamRoles = ["OWNER", "ADMIN", "MEMBER"] as const;
export const policyRoles = [...teamRoles, "SELF"] as const;
export const grants = ["NONE", "SELF", "ALL"] as const;
export type TeamRole = (typeof teamRoles)[number];
export type Role = (typeof policyRoles)[number];
export type Grant = (typeof grants)[number];
export type GrantMatrix = Record<string, Record<Role, Grant>>;
export type Guard = "owner-only" | "no-member-manage" | "no-member-finance" | "no-member-finance-all" | "no-self";

export interface Capability {
  code: string;
  name: string;
  allowDisabled: boolean;
  supportsSelf: boolean;
  guards?: Guard[];
}
export interface PolicyScope {
  scopeId: string;
  name: string;
  capabilities: Capability[];
  policyVersion: number;
  grants: GrantMatrix;
  updatedAt?: string | null;
  updatedBy?: { userId: string; displayName: string | null } | null;
}

export const roleNames: Record<Role, string> = {
  OWNER: "所有者", ADMIN: "管理员", MEMBER: "普通成员", SELF: "个人空间",
};
export const grantNames: Record<Grant, string> = {
  NONE: "无权限", SELF: "仅本人", ALL: "全部范围",
};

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

export const userPolicyPath = "/role-policies";
export const platformPolicyPath = "/platform/role-policies";

export function useRolePolicies(path: string, enabled: () => boolean = () => true) {
  const { client, expireAccount } = useAccountContext();
  const data = ref(client.peekRead<{ scopes: PolicyScope[] }>(path));
  const scopes = computed(() => data.value?.scopes ?? []);
  const loading = ref(enabled() && !data.value);
  const error = ref("");
  const lifetime = new AbortController();

  async function load() {
    if (!enabled() || lifetime.signal.aborted) return;
    loading.value = !data.value;
    error.value = "";
    try {
      const result = await client.request<{ scopes: PolicyScope[] }>(path, undefined, "GET", undefined, lifetime.signal);
      if (!lifetime.signal.aborted) data.value = result;
    } catch (failure) {
      if (lifetime.signal.aborted || failure instanceof AuthError && failure.code === "CANCELLED") return;
      if (!expireAccount(failure)) error.value = accountErrorMessage(failure);
      throw failure;
    } finally {
      loading.value = false;
    }
  }

  function retry() {
    void load().catch(() => undefined);
  }

  function replace(scope: PolicyScope) {
    if (!data.value) return;
    data.value = { scopes: data.value.scopes.map(item => item.scopeId === scope.scopeId ? scope : item) };
  }

  onMounted(retry);
  onScopeDispose(() => lifetime.abort());
  return { scopes, loading, error, load, retry, replace };
}
