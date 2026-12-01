import { computed, onMounted, onScopeDispose, ref } from "vue";
import { AuthError } from "../../shared/api/account-client.ts";
import { useAccountContext } from "../../shared/api/account-context.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";

import type { PolicyScope } from "./types.ts";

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
