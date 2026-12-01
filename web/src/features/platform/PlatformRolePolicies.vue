<script setup lang="ts">
import { computed, onScopeDispose, ref } from "vue";
import { AuthError } from "../../shared/api/account-client.ts";
import { useAccountContext } from "../../shared/api/account-context.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import {
  RolePolicyMatrix, allowedGrants, grantNames, platformPolicyPath, policyDiff, policyRoles,
  roleNames, useRolePolicies, type Capability, type GrantMatrix, type PolicyScope, type Role,
} from "../role-policy/index.ts";
import "./platform-role-policies.css";

const props = defineProps<{ capabilities: readonly string[]; busy: boolean }>();
const canRead = computed(() => props.capabilities.includes("APPLICATION_READ"));
const canWrite = computed(() => canRead.value && props.capabilities.includes("APPLICATION_WRITE"));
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

function select(id: string) {
  selected.value = id;
  notice.value = "";
}

function cloneGrants(grants: GrantMatrix): GrantMatrix {
  return Object.fromEntries(Object.entries(grants).map(([code, row]) => [code, { ...row }]));
}

function cycle(capability: Capability, role: Role) {
  const current = scope.value;
  if (!current || !canWrite.value || props.busy || saving.value) return;
  const options = allowedGrants(capability, role);
  if (options.length < 2) {
    const guards = capability.guards ?? [];
    if (guards.includes("owner-only")) notice.value = "「" + capability.name + "」只能由团队所有者执行。";
    else if (role === "OWNER") notice.value = "团队所有者必须保留「" + capability.name + "」权限。";
    else if (role === "SELF") notice.value = "「" + capability.name + "」只适用于团队。";
    else notice.value = "普通成员不能使用「" + capability.name + "」。";
    return;
  }
  notice.value = "";
  const entry = drafts.value[current.scopeId] ??= { base: current, grants: cloneGrants(current.grants) };
  const row = entry.grants[capability.code];
  row[role] = options[(options.indexOf(row[role]) + 1) % options.length];
  discard(action(current.scopeId));
  if (!policyDiff(entry.base, entry.grants).length) delete drafts.value[current.scopeId];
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
  <section v-else class="platform-role-policies" data-console-flush>
    <p v-if="!canRead" class="role-policy-page-alert" role="alert">你没有查看平台角色权限的权限。</p>
    <p v-else-if="error && !scope" class="role-policy-page-alert" role="alert">{{ error }} <button type="button" @click="retry">重试</button></p>
    <template v-else-if="scope">
      <aside class="role-policy-rail" data-local-hover>
        <h1>角色权限</h1>
        <nav aria-label="权限模块">
          <button v-for="item in scopes" :key="item.scopeId" type="button" class="role-policy-module"
            :aria-current="item.scopeId === selected ? 'true' : undefined" :disabled="saving"
            @click="select(item.scopeId)">
            {{ item.name }}
            <span v-if="drafts[item.scopeId]" class="role-policy-dot" aria-label="有未发布草稿" title="有未发布草稿" />
          </button>
        </nav>
      </aside>
      <div class="role-policy-detail">
        <header class="role-policy-header">
          <div>
            <h2>{{ scope.name }}</h2>
            <div class="role-policy-meta">
              <code>{{ scope.scopeId }}</code>
              <span class="role-policy-status" :class="{ 'has-draft': changes.length }">{{ changes.length ? changes.length + " 项待发布" : "已同步" }}</span>
            </div>
          </div>
          <button v-if="canWrite" type="button" class="role-policy-primary" :disabled="!changes.length || busy || saving" @click="review">审阅并发布</button>
        </header>
        <div v-if="changes.length" class="role-policy-draft">
          <span>存在 {{ changes.length }} 项未发布修改</span>
          <button type="button" :disabled="busy || saving" @click="reset">撤销草稿</button>
        </div>
        <p v-if="notice || error" class="role-policy-notice" role="alert">{{ notice || error }}</p>
        <section class="role-policy-card" aria-labelledby="role-policy-matrix-title">
          <h3 id="role-policy-matrix-title">角色权限配置表</h3>
          <p v-if="scope.scopeId === 'molis-work'" class="console-muted">Molis Work 接入后应用此配置。</p>
          <RolePolicyMatrix :capabilities="scope.capabilities" :roles="policyRoles" :grants="draft?.grants ?? scope.grants" disabled-column>
            <template v-if="canWrite" #grant="{ capability, role, grant }">
              <button type="button" class="role-policy-cell" :data-changed="draft && draft.base.grants[capability.code][role] !== grant ? '' : undefined"
                :disabled="busy || saving" :aria-disabled="allowedGrants(capability, role).length < 2 || undefined"
                :aria-label="capability.name + ' · ' + roleNames[role] + ' · ' + grantNames[grant]" @click="cycle(capability, role)">
                <span class="role-grant" :data-grant="grant">{{ grant === "ALL" ? "✓" : grant === "SELF" ? "仅本人" : "—" }}</span>
              </button>
            </template>
          </RolePolicyMatrix>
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
