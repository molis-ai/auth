<script setup lang="ts">
import { computed, onScopeDispose, ref } from "vue";
import { AuthError } from "../../shared/api/account-client.ts";
import { useAccountContext } from "../../shared/api/account-context.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import TablePagination from "../../shared/components/TablePagination.vue";
import RolePolicyMatrix from "./RolePolicyMatrix.vue";
import { platformPolicyPath, useRolePolicies } from "./role-policy-store.ts";
import { allowedGrants, policyDiff, lockReason, canEditPolicies, cloneGrants } from "./policy-rules.ts";
import { grantNames, policyRoles, roleNames, type Capability, type GrantMatrix, type PolicyScope, type Role } from "./types.ts";
import { matchesPermission, policyPageSizes, usePolicyPage } from "./use-policy-page.ts";

const props = defineProps<{ capabilities: readonly string[]; busy: boolean }>();
const canRead = computed(() => props.capabilities.includes("APPLICATION_READ"));
const canWrite = computed(() => canEditPolicies(props.capabilities));
const { client, submitBusyWrite: submitWrite, discard, expireAccount } = useAccountContext();
const { scopes, loading, error, load, retry, replace } = useRolePolicies(platformPolicyPath, () => canRead.value);

const selected = ref("team-management");
const drafts = ref<Record<string, { base: PolicyScope; grants: GrantMatrix }>>({});
const scope = computed(() => scopes.value.find(item => item.scopeId === selected.value));
const draft = computed(() => drafts.value[selected.value]);
const changes = computed(() => draft.value ? policyDiff(draft.value.base, draft.value.grants) : []);
const dialog = ref<HTMLDialogElement>();
const reason = ref("");
const notice = ref("");
const publishError = ref("");
const conflict = ref(false);
const saving = ref(false);
const action = (id: string) => "publish-role-policy:" + id;

const filters = [["all", "全部"], ["editable", "可调整"], ["protected", "含安全保护"], ["changed", "已修改"]] as const;
const filter = ref<(typeof filters)[number][0]>("all");
const search = ref("");
const filterItems = computed(() => {
  const items = scope.value?.capabilities ?? [];
  return {
    all: items,
    editable: items.filter(item => policyRoles.some(role => allowedGrants(item, role).length > 1)),
    protected: items.filter(item => Boolean(item.guards?.length)),
    changed: items.filter(item => changes.value.some(change => change.capability.code === item.code)),
  };
});
const filteredCapabilities = computed(() => filterItems.value[filter.value].filter(item => matchesPermission(item, search.value)));
const { page, size, pages, rows } = usePolicyPage(filteredCapabilities, [selected, search, filter]);

function clear() {
  search.value = "";
  filter.value = "all";
}

function pendingCount(id: string) {
  const entry = drafts.value[id];
  return entry ? policyDiff(entry.base, entry.grants).length : 0;
}

function select(id: string) {
  selected.value = id;
  notice.value = "";
}

function cycle(capability: Capability, role: Role) {
  const current = scope.value;
  if (!current || !canWrite.value || props.busy || saving.value) return;
  const options = allowedGrants(capability, role);
  if (options.length < 2) {
    notice.value = lockReason(capability, role);
    return;
  }
  notice.value = "";
  const entry = drafts.value[current.scopeId] ?? { base: current, grants: current.grants };
  const row = entry.grants[capability.code];
  const next = options[(options.indexOf(row[role]) + 1) % options.length];
  const grants = { ...entry.grants, [capability.code]: { ...row, [role]: next } };
  discard(action(current.scopeId));
  if (policyDiff(entry.base, grants).length) {
    drafts.value[current.scopeId] = { base: entry.base, grants };
  } else {
    delete drafts.value[current.scopeId];
  }
}

function reset() {
  discard(action(selected.value));
  delete drafts.value[selected.value];
  notice.value = "";
}

function review() {
  if (!changes.value.length || props.busy || saving.value || !canWrite.value) return;
  reason.value = "";
  publishError.value = "";
  conflict.value = false;
  dialog.value?.showModal();
}

async function reloadDraft() {
  const current = draft.value;
  if (!current || saving.value) return;
  saving.value = true;
  try {
    await load();
    const latest = scope.value;
    if (!latest) return;
    const next = cloneGrants(latest.grants);
    let unavailable = false;
    for (const change of policyDiff(current.base, current.grants)) {
      const capability = latest.capabilities.find(item => item.code === change.capability.code);
      if (capability && allowedGrants(capability, change.role).includes(change.after)) {
        next[capability.code][change.role] = change.after;
      } else {
        unavailable = true;
      }
    }
    reset();
    if (policyDiff(latest, next).length) {
      drafts.value[latest.scopeId] = { base: latest, grants: next };
    }
    conflict.value = false;
    publishError.value = unavailable ? "部分草稿已超出当前配置允许的范围，请重新检查。" : "";
    if (!changes.value.length) {
      dialog.value?.close();
      notice.value = publishError.value;
    }
  } catch (failure) {
    publishError.value = accountErrorMessage(failure);
  } finally {
    saving.value = false;
  }
}

async function publish() {
  const current = draft.value;
  if (!current || !canWrite.value || props.busy || saving.value || conflict.value || !changes.value.length) return;
  saving.value = true;
  publishError.value = "";
  const id = current.base.scopeId;
  const explanation = reason.value.trim();
  try {
    await submitWrite<PolicyScope>(platformPolicyPath + "/" + id, {
      expectedVersion: current.base.policyVersion,
      grants: current.grants,
      ...(explanation && { reason: explanation }),
    }, {
      action: action(id),
      method: "PATCH",
      success: "角色权限已发布",
      refreshMessage: "角色权限已发布，暂时无法刷新权限配置。",
      committed: saved => {
        replace(saved);
        delete drafts.value[id];
        dialog.value?.close();
      },
      after: async () => {
        client.invalidateReads(platformPolicyPath);
        await load();
      },
    });
  } catch (failure) {
    if (failure instanceof AuthError && failure.code === "CANCELLED" || expireAccount(failure)) return;
    conflict.value = failure instanceof AuthError && failure.code === "VERSION_CONFLICT";
    publishError.value = conflict.value
      ? "配置已被其他管理员发布。请载入最新配置后重新审阅草稿。"
      : failure instanceof AuthError && failure.code === "INVALID_REQUEST"
        ? "当前草稿包含无效授权，请检查固定权限和可用范围。" : accountErrorMessage(failure);
  } finally {
    saving.value = false;
  }
}

onScopeDispose(() => {
  dialog.value?.close();
  for (const id of Object.keys(drafts.value)) discard(action(id));
});
</script>

<template>
  <LoadingSkeleton v-if="loading" variant="rail-role-policies" label="正在加载角色权限…" />
  <section v-else class="platform-role-policies" data-console-layout="rail" data-console-flush>
    <p v-if="!canRead" class="role-policy-page-alert" role="alert">你没有查看平台角色权限的权限。</p>
    <p v-else-if="error && !scope" class="role-policy-page-alert" role="alert">{{ error }} <button type="button" @click="retry">重试</button></p>
    <template v-else-if="scope">
      <aside class="role-policy-rail" data-local-hover>
        <div class="role-policy-rail-title"><h1>角色权限</h1><span>{{ scopes.length }}</span></div>
        <p class="role-policy-rail-caption">功能模块</p>
        <nav aria-label="权限模块">
          <button v-for="item in scopes" :key="item.scopeId" type="button" class="role-policy-module"
            :aria-current="item.scopeId === selected ? 'true' : undefined" :disabled="saving"
            @click="select(item.scopeId)">
            <span class="role-policy-module-copy">
              <span class="role-policy-module-avatar" aria-hidden="true">{{ item.name.slice(0, 1) }}</span>
              <span><strong>{{ item.name }}</strong>
                <small>{{ pendingCount(item.scopeId) ? pendingCount(item.scopeId) + " 项待发布" : `${item.capabilities.length} 项权限 · v${item.policyVersion} 已同步` }}</small>
              </span>
            </span>
            <span class="role-policy-dot" :class="{ 'has-draft': pendingCount(item.scopeId) }" aria-hidden="true" />
          </button>
        </nav>
      </aside>
      <div class="role-policy-detail">
        <header class="tm-heading role-policy-header">
          <div class="role-policy-module-copy">
            <span class="role-policy-module-avatar" aria-hidden="true">{{ scope.name.slice(0, 1) }}</span>
            <div>
              <div class="role-policy-title">
                <h2>{{ scope.name }}</h2>
                <span class="role-policy-status" :class="{ 'has-draft': changes.length }"><i aria-hidden="true" />{{ changes.length ? changes.length + " 项待发布" : "已同步 v" + scope.policyVersion }}</span>
              </div>
              <p>{{ scope.description }}</p>
            </div>
          </div>
          <div v-if="canWrite" class="role-policy-actions">
            <button type="button" :disabled="!changes.length || busy || saving" @click="reset">撤销草稿</button>
            <button type="button" class="role-policy-primary" :disabled="!changes.length || busy || saving" @click="review">审阅并发布</button>
          </div>
        </header>
        <section class="tm-card role-policy-card role-policy-surface" aria-labelledby="role-policy-table-title">
          <div class="tm-card-topbar">
            <div class="role-policy-title"><h3 id="role-policy-table-title">权限配置表</h3><code>{{ scope.scopeId }}</code></div>
            <div class="tm-search-box">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
              <input v-model="search" type="search" placeholder="搜索功能权限名称或说明" aria-label="搜索功能权限名称或说明" />
            </div>
          </div>
          <div class="tm-filter-bar">
            <div class="tm-filter-pills" role="group" aria-label="筛选功能权限">
              <button v-for="[key, label] in filters" :key="key" type="button" class="tm-filter-pill"
                :class="{ 'is-active': filter === key }" :aria-pressed="filter === key" @click="filter = key">{{ label }} <span class="tm-filter-cnt">{{ filterItems[key].length }}</span></button>
            </div>
            <span class="tm-filter-hint">{{ canWrite ? "点击授权可切换可用范围" : "你可以查看当前生效的配置" }}</span>
          </div>
          <div v-if="changes.length" class="role-policy-draft"><span>{{ changes.length }} 项修改将在发布后生效。</span></div>
          <div v-if="notice || error" class="role-policy-notice" role="alert">
            {{ notice || error }}
            <button v-if="notice" type="button" aria-label="关闭安全保护提示" @click="notice = ''">×</button>
          </div>
          <RolePolicyMatrix :capabilities="rows" :roles="policyRoles" :grants="draft?.grants ?? scope.grants" disabled-column>
            <template #empty><button type="button" class="tm-clear-btn" @click="clear">清除筛选</button></template>
            <template v-if="canWrite" #grant="{ capability, role, grant }">
              <button type="button" class="role-policy-cell" :data-grant="grant" :data-changed="draft && draft.base.grants[capability.code][role] !== grant ? '' : undefined"
                :disabled="busy || saving" :aria-disabled="allowedGrants(capability, role).length < 2 || undefined"
                :data-permission-tip="lockReason(capability, role) || roleNames[role] + ' · ' + grantNames[grant]"
                :aria-label="capability.name + ' · ' + roleNames[role] + ' · ' + grantNames[grant]" @click="cycle(capability, role)">
                <svg v-if="allowedGrants(capability, role).length < 2" class="role-policy-lock" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
                  <rect x="4" y="7" width="8" height="6" rx="1.5" /><path d="M6 7V5a2 2 0 0 1 4 0v2" />
                </svg>
                <span>{{ grant === "ALL" ? "✓ 允许" : grant === "SELF" ? "仅本人" : "—" }}</span>
              </button>
            </template>
          </RolePolicyMatrix>
          <TablePagination menu-id="platform-role-page-sizes" label="平台权限分页" unit="项" :count-text="`本页 ${rows.length} 项 · 共 ${filteredCapabilities.length} 项`"
            :sizes="policyPageSizes" :size="size" :page="page" :pages="pages" :has-next="page < pages"
            @resize="size = $event" @previous="page--" @next="page++" />
        </section>
      </div>
    </template>
    <dialog v-if="canWrite" ref="dialog" class="role-policy-review" aria-labelledby="role-policy-review-title" @cancel.prevent="!saving && dialog?.close()">
      <form @submit.prevent="publish">
        <header><h3 id="role-policy-review-title">审阅{{ scope?.name }}权限变更</h3></header>
        <div class="role-policy-review-body">
          <ul class="role-policy-diff">
            <li v-for="change in changes" :key="change.capability.code + change.role">
              <span>{{ change.capability.name }} · {{ roleNames[change.role] }}</span>
              <span>{{ grantNames[change.before] }} → {{ grantNames[change.after] }}</span>
            </li>
          </ul>
          <label>变更原因（可选）<textarea v-model="reason" rows="2" maxlength="500" :disabled="saving" @input="discard(action(selected))" /></label>
          <p v-if="publishError" class="role-policy-notice" role="alert">{{ publishError }}</p>
        </div>
        <footer>
          <button type="button" :disabled="saving" @click="dialog?.close()">取消</button>
          <button v-if="conflict" class="role-policy-primary" type="button" :disabled="saving" @click="reloadDraft">载入最新配置</button>
          <button v-else class="role-policy-primary" type="submit" :disabled="busy || saving || !changes.length">{{ saving ? "正在发布…" : "确认发布" }}</button>
        </footer>
      </form>
    </dialog>
  </section>
</template>
