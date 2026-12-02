<script setup lang="ts">
import "./platform-primitives.css";
import { useDebouncedSearch } from "../../shared/composables/use-debounced-search.ts";
import { useAccountContext } from "../../shared/api/account-context.ts";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AuthError } from "../../shared/api/account-client.ts";
import { cursorCollection } from "../../shared/api/cursor-collection.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";

declare const __AUTH_PLATFORM_CAPABILITIES__: readonly string[];
const { client, submitWrite } = useAccountContext();
const props = defineProps<{
  capabilities: string[];
}>();
const emit = defineEmits<{ expired: [error: unknown] }>();

interface User {
  userId: string;
  displayName: string;
  email: string | null;
  status: string;
  version: number;
}
interface Grant {
  capability: string;
  status: string;
  version: number;
}
type AuditAction = { user: User } & (
  | { kind: "email"; email: string }
  | { kind: "status"; disabling: boolean }
  | { kind: "permission"; capability: string; grant?: Grant }
);

const capabilityCopy: Record<string, readonly [string, string]> = {
  USER_READ: ["查看用户", "查看平台用户列表与基础资料"],
  USER_STATUS: ["管理账号状态", "停用或恢复平台用户账号状态"],
  USER_EMAIL_WRITE: ["更改用户邮箱", "维护用户邮箱并强制撤销全端会话"],
  PLATFORM_PERMISSION_WRITE: ["管理平台权限", "授予或撤销平台级管理权限"],
  APPLICATION_READ: ["查看应用", "查看已登记的业务应用"],
  APPLICATION_WRITE: ["管理应用", "创建或修改业务应用状态"],
  CLIENT_READ: ["查看登录客户端", "查看应用下的登录客户端配置"],
  CLIENT_WRITE: ["管理登录客户端", "登记或修改客户端回调与来源白名单"],
  TENANT_CREATE: ["创建团队", "代表平台创建并分配新的团队空间"],
  TENANT_READ: ["查看团队", "查看平台内所有团队空间与成员概览"],
  TENANT_STATUS: ["管理团队状态", "停用或恢复团队空间的启用状态"],
  AUDIT_READ: ["查看审计日志", "查看平台审计日志与安全变更记录"],
};
const capabilities = __AUTH_PLATFORM_CAPABILITIES__;
const canSetStatus = computed(() => props.capabilities.includes("USER_STATUS"));
const canEditEmail = computed(() => props.capabilities.includes("USER_EMAIL_WRITE"));
const canManagePermissions = computed(() => props.capabilities.includes("PLATFORM_PERMISSION_WRITE"));
const directory = cursorCollection<User>(client);
const { items: users, nextCursor } = directory;
const initialLoading = ref(true);
const usersLoading = computed(() => initialLoading.value || directory.loading.value);
const permissionsLoading = ref(false);
const permissionsReady = ref(false);
let selectionVersion = 0;
const selected = ref<User>();
const grants = ref<Grant[]>([]);
const search = ref("");
const { applied } = useDebouncedSearch(search);
const emailDraft = ref("");
const busy = ref(false);
const message = ref("");
const auditDialog = ref<HTMLDialogElement>();
const audit = ref<AuditAction>();
const reason = ref("");
const auditError = ref("");
let active = true;

const grantsByCapability = computed(() => new Map(grants.value.map(grant => [grant.capability, grant])));
const cards = computed(() => capabilities.map(capability => {
  const grant = grantsByCapability.value.get(capability);
  const [label, description] = capabilityCopy[capability]!;
  return { capability, grant, granted: grant?.status === "ACTIVE", label, description };
}));
const grantedCount = computed(() => grants.value.filter(grant => grant.status === "ACTIVE").length);
const auditTitle = computed(() => {
  const action = audit.value;
  if (!action) return "";
  if (action.kind === "email") return "填写操作原因并变更邮箱";
  if (action.kind === "status") return (action.disabling ? "停用 " : "恢复 ") + action.user.displayName + "？";
  return action.grant?.status === "ACTIVE" ? "撤销平台权限？" : "授予平台权限？";
});
const auditDanger = computed(() => {
  const action = audit.value;
  return (action?.kind === "status" && action.disabling) ||
    (action?.kind === "permission" && action.grant?.status === "ACTIVE");
});

async function run(task: () => Promise<void>, errorMessage = message) {
  if (busy.value) return;
  busy.value = true;
  errorMessage.value = "";
  try {
    await task();
  } catch (error) {
    if (!active || (error instanceof AuthError && error.code === "CANCELLED")) return;
    errorMessage.value = accountErrorMessage(error);
    emit("expired", error);
  } finally {
    if (active) busy.value = false;
  }
}


function userPath(user: User) {
  return "/platform/users/" + encodeURIComponent(user.userId);
}

let selection: AbortController | undefined;
async function select(user: User) {
  selection?.abort();
  const request = new AbortController();
  selection = request;
  const version = ++selectionVersion;
  selected.value = user;
  emailDraft.value = user.email ?? "";
  grants.value = [];
  permissionsReady.value = false;
  permissionsLoading.value = canManagePermissions.value;
  if (!canManagePermissions.value) return;
  const path = userPath(user) + "?include=permissions";
  type Detail = User & { permissions: Grant[] };
  const cached = client.peekRead<Detail>(path);
  if (cached) {
    grants.value = cached.permissions;
    permissionsLoading.value = false;
    client.invalidateReads(path);
  }
  try {
    const data = await client.request<Detail>(path, undefined, "GET", undefined, request.signal);
    if (!active || version !== selectionVersion) return;
    selected.value = data;
    if (emailDraft.value === (user.email ?? "")) emailDraft.value = data.email ?? "";
    grants.value = data.permissions;
    permissionsReady.value = true;
  } catch (error) {
    if (request.signal.aborted || !active) return;
    grants.value = [];
    message.value = accountErrorMessage(error);
    emit("expired", error);
  } finally {
    if (version === selectionVersion) permissionsLoading.value = false;
  }
}

async function load(append = false) {
  message.value = "";
  try {
    if (append) {
      await directory.more();
      return;
    }
    const q = applied.value;
    const query = q ? "?" + new URLSearchParams({q}) : "";
    const reading = directory.first("/platform/users" + query, 30, { revalidate: true });
    const cached = users.value.find(row => row.userId === selected.value?.userId) ?? users.value[0];
    if (cached && !selected.value) void select(cached);
    if (!(await reading) || !active) return;
    const current = users.value.find(row => row.userId === selected.value?.userId) ?? users.value[0];
    if (current && current.userId !== selected.value?.userId) await select(current);
    else if (!current) {
      selection?.abort();
      selectionVersion++;
      selected.value = undefined;
      grants.value = [];
    }
  } catch (error) {
    if (!active || (error instanceof AuthError && error.code === "CANCELLED")) return;
    if (error instanceof AuthError && (error.status === 401 || error.status === 403)) {
      selection?.abort();
      selected.value = undefined;
      grants.value = [];
    }
    message.value = accountErrorMessage(error);
    emit("expired", error);
  } finally { initialLoading.value = false; }
}
async function refresh() {
  const id = selected.value?.userId;
  await load();
  if (id && selected.value?.userId === id) await select(selected.value);
}
watch(applied, () => void load());

async function openAudit(action: AuditAction) {
  if (busy.value || audit.value) return;
  audit.value = action;
  auditError.value = "";
  reason.value = "";
  await nextTick();
  if (active) auditDialog.value?.showModal();
}

function closeAudit() {
  auditDialog.value?.close();
  audit.value = undefined;
  auditError.value = "";
  reason.value = "";
}

function cancelAudit() {
  if (!busy.value) closeAudit();
}

function confirmAudit() {
  return run(submitAudit, auditError);
}

async function submitAudit() {
  const action = audit.value;
  const auditReason = reason.value.trim();
  if (!action || !auditReason) return;
  const path = userPath(action.user);

  if (action.kind === "permission") {
    const enabled = action.grant?.status !== "ACTIVE";
    await submitWrite<Grant>(path + "/permissions/" + encodeURIComponent(action.capability), {
      enabled,
      expectedVersion: action.grant?.version ?? null,
      reason: auditReason,
    }, {
      method: "PATCH",
      success: enabled ? "已授予平台权限" : "已撤销平台权限",
      after: async updated => {
        if (!active) return;
        grants.value = [...grants.value.filter(grant => grant.capability !== updated.capability), updated];
        closeAudit();
      },
    });
    return;
  }

  const change = action.kind === "email"
    ? { email: action.email }
    : { status: action.disabling ? "DISABLED" : "ACTIVE" };
  await submitWrite<User>(path + "/" + action.kind, {
    ...change,
    expectedVersion: action.user.version,
    reason: auditReason,
  }, {
    method: "PATCH",
    success: action.kind === "email" ? "邮箱已更新，登录会话已撤销" : action.disabling ? "账号已停用" : "账号已恢复",
    after: async updated => {
      if (!active) return;
      directory.replace(user => user.userId === updated.userId, updated);
      selected.value = updated;
      if (action.kind === "email") emailDraft.value = updated.email ?? "";
      closeAudit();
    },
  });
}

onMounted(() => void load());
onBeforeUnmount(() => {
  active = false;
  selection?.abort();
  directory.clear();
  auditDialog.value?.close();
});
</script>

<template>
  <section class="platform-users-page" data-console-layout="rail">
    <div class="pu-shell pm-shell">
      <aside class="pu-rail pm-rail" aria-label="平台用户目录">
        <div class="pu-rail-head pm-rail-head">
          <h1>用户与权限</h1>
          <span class="pu-pill pu-rail-count pm-pill pm-rail-count">{{ users.length }}{{ nextCursor ? "+" : "" }}</span>
          <button type="button" class="pu-button is-small pm-button" :disabled="usersLoading" @click="refresh">刷新</button>
        </div>

        <input v-model="search" type="search" class="pu-search" aria-label="搜索平台用户" placeholder="搜索昵称或邮箱…" />

        <div class="pu-list">
          <button
            v-for="user in users"
            :key="user.userId"
            type="button"
            class="pu-user-item pm-user-item"
            :aria-current="selected?.userId === user.userId ? 'true' : undefined"
            :disabled="busy"
            @click="selected?.userId !== user.userId && select(user)"
          >
            <span class="pu-avatar" aria-hidden="true">{{ user.displayName.slice(0, 1) || "U" }}</span>
            <span class="pu-user-copy">
              <span class="pu-user-top">
                <span class="pu-user-name pm-user-name">{{ user.displayName }}</span>
                <span class="pu-dot" :class="{ 'is-danger': user.status !== 'ACTIVE' }" :title="user.status === 'ACTIVE' ? '正常启用' : '已停用'" />
              </span>
              <span class="pu-user-meta pm-user-meta">{{ user.email ?? "未绑定邮箱" }}</span>
            </span>
          </button>
          <LoadingSkeleton v-if="usersLoading && !users.length" class="sk-directory" variant="list" :rows="4" label="正在读取用户…" />
          <p v-else-if="search.trim() && !users.length" class="pu-list-hint pm-list-hint">没有匹配的用户</p>
          <button v-if="nextCursor" class="pu-button is-small pm-button" type="button" :disabled="usersLoading" @click="load(true)">加载更多用户</button>
        </div>

        <div v-if="canSetStatus || canEditEmail || canManagePermissions" class="pu-rail-note pm-rail-note">
          <strong>审计要求</strong>
          停用或恢复账号、变更邮箱或调整平台权限时，弹窗将要求填写审计原因并写入平台审计日志。
        </div>
      </aside>

      <div class="pu-detail pm-detail">
        <div class="pu-detail-inner pm-detail-inner">
          <div v-if="message" class="pu-alert pm-alert" role="alert">
            <span>{{ message }}</span>
            <button type="button" class="pu-button is-small pm-button" :disabled="busy" @click="refresh">重试</button>
          </div>

          <template v-if="selected">
            <header class="pu-selected-head pm-selected-head">
              <div class="pu-selected-left pm-selected-left">
                <span class="pu-avatar is-lg" aria-hidden="true">{{ selected.displayName.slice(0, 1) || "U" }}</span>
                <div class="pu-selected-copy pm-selected-copy">
                  <div class="pu-selected-row pm-selected-row">
                    <h2>{{ selected.displayName }}</h2>
                    <span class="pu-pill pm-pill" :class="selected.status === 'ACTIVE' ? 'is-success' : 'is-danger'">
                      <i class="pu-pill-dot" aria-hidden="true"></i>
                      {{ selected.status === "ACTIVE" ? "正常启用" : "已停用" }}
                    </span>
                  </div>
                  <p class="pu-selected-meta pm-selected-meta">{{ selected.userId }}{{ selected.email ? " · " + selected.email : "" }}</p>
                </div>
              </div>
              <button
                v-if="canSetStatus"
                type="button"
                class="pu-button pu-head-action pm-button"
                :class="selected.status === 'ACTIVE' ? 'is-danger-soft' : 'is-primary'"
                :disabled="busy"
                @click="openAudit({ kind: 'status', user: selected!, disabling: selected!.status === 'ACTIVE' })"
              >
                {{ selected.status === "ACTIVE" ? "停用账号" : "恢复账号" }}
              </button>
            </header>

            <section v-if="canEditEmail" class="pu-card">
              <header class="pu-card-head">
                <h3>维护登录邮箱</h3>
                <p>修改后该用户在所有产品与设备上的登录会话都会立即失效，请先核实归属</p>
              </header>
              <form class="pu-email-form" @submit.prevent="emailDraft.trim() !== (selected.email ?? '') && openAudit({ kind: 'email', user: selected, email: emailDraft.trim() })">
                <label class="pu-field pu-email-field">
                  邮箱地址
                  <input v-model="emailDraft" type="email" required maxlength="254" :disabled="busy" />
                </label>
                <button type="submit" class="pu-button is-primary pm-button" :disabled="busy || emailDraft.trim() === (selected.email ?? '')">保存邮箱并撤销登录</button>
              </form>
            </section>

            <section v-if="canManagePermissions" class="pu-card pu-cap-section">
              <header class="pu-card-head">
                <h3>平台管理权限</h3>
                <p v-if="permissionsLoading"><span class="sk-bone" style="width: 220px; height: 12px" /></p>
                <p v-else-if="permissionsReady || grants.length">已授予 {{ grantedCount }} / {{ capabilities.length }} 项平台能力（与团队内角色相互独立）</p>
              </header>
              <div v-if="permissionsLoading" class="pu-cap-grid" aria-label="正在读取权限" aria-busy="true">
                <div v-for="card in cards" :key="card.capability" class="pu-cap-card">
                  <span class="pu-cap-info"><strong>{{ card.label }}</strong><span class="pu-cap-desc">{{ card.description }}</span></span>
                  <span class="sk-bone" style="width:44px;height:28px" />
                </div>
              </div>
              <div v-else-if="permissionsReady || grants.length" class="pu-cap-grid">
                <div
                  v-for="{ capability, grant, granted, label, description } in cards"
                  :key="capability" :data-capability="capability"
                  class="pu-cap-card"
                  :class="{ 'is-granted': granted }"
                >
                  <span class="pu-cap-info">
                    <strong>{{ label }}</strong>
                    <span class="pu-cap-desc">{{ description }}</span>
                  </span>
                  <button
                    type="button"
                    class="pu-button is-small pm-button"
                    :class="granted ? 'is-danger-soft' : 'is-primary'"
                    :disabled="busy || !permissionsReady"
                    @click="openAudit({ kind: 'permission', user: selected!, capability, grant })"
                  >
                    {{ granted ? "撤销" : "授予" }}
                  </button>
                </div>
              </div>
            </section>
          </template>

          <LoadingSkeleton v-else-if="(usersLoading || busy) && !message" variant="users-detail" label="正在读取用户详情…" />
          <p v-else-if="!usersLoading && !users.length && !message" class="pu-card pu-empty">暂无平台用户 <button v-if="search" class="pu-button pm-button" @click="search = ''">清除搜索</button><button v-else class="pu-button pm-button" @click="refresh">刷新</button></p>
        </div>
      </div>
    </div>

    <dialog ref="auditDialog" class="pu-dialog pm-dialog" aria-labelledby="pu-audit-title" @cancel.prevent="cancelAudit">
      <form v-if="audit" @submit.prevent="confirmAudit">
        <header class="pu-dialog-head pm-dialog-head">
          <h3 id="pu-audit-title">{{ auditTitle }}</h3>
          <button type="button" class="pu-dialog-close pm-dialog-close" aria-label="关闭" :disabled="busy" @click="cancelAudit">×</button>
        </header>
        <div class="pu-dialog-body pm-dialog-body">
          <p v-if="audit.kind === 'email'" class="pu-email-warning">
            将把 <strong>{{ audit.user.displayName }}</strong> 的邮箱改为 <strong>{{ audit.email }}</strong>，并撤销其所有在线会话。
          </p>
          <p v-else-if="audit.kind === 'permission'" class="pu-permission-target">
            {{ audit.user.displayName }} · <strong>{{ capabilityCopy[audit.capability]?.[0] }}</strong>
          </p>
          <label class="pu-field">
            审计原因（必填）
            <input
              v-model="reason"
              required
              autofocus
              maxlength="500"
              :disabled="busy"
              :placeholder="audit.kind === 'email' ? '例如：工单 #4021 核验企业邮箱变更' : '请说明本次操作原因'"
            />
          </label>
          <p v-if="auditError" class="pu-dialog-error pm-dialog-error" role="alert">{{ auditError }}</p>
        </div>
        <footer class="pu-dialog-foot pm-dialog-foot">
          <button type="button" class="pu-button pm-button" :disabled="busy" @click="cancelAudit">取消</button>
          <button type="submit" class="pu-button pm-button" :class="auditDanger ? 'is-danger' : 'is-primary'" :disabled="busy || !reason.trim()">
            {{ busy ? "正在提交…" : audit.kind === "email" ? "确认保存" : "确认" }}
          </button>
        </footer>
      </form>
    </dialog>
  </section>
</template>

<style src="./platform-users.css"></style>
