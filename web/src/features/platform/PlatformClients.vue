<script setup lang="ts">
import TablePagination from "../../shared/components/TablePagination.vue";

import { cursorPagination } from "../../shared/api/cursor-collection.ts";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { AuthError, type AccountClient } from "../../shared/api/account-client.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";
import type { WriteOptions } from "../../shared/api/idempotent-submit.ts";

const props = defineProps<{
  client: AccountClient;
  applicationId: string;
  total?: number;
  capabilities: string[];
  submitWrite: <T>(path: string, body: unknown, options: WriteOptions<T>) => Promise<void>;
}>();
const emit = defineEmits<{ created: [applicationId: string]; expired: [error: unknown] }>();
interface LoginClient {
  clientId: string;
  clientType: string;
  status: string;
  version: number;
  policyVersion: number;
  allowedOrigins: string[];
  redirectAllowlist: string[];
  environmentId: string;
}

const canRead = computed(() => props.capabilities.includes("CLIENT_READ"));
const canWrite = computed(() => props.capabilities.includes("CLIENT_WRITE"));
const directory = cursorPagination<LoginClient>(props.client);
const { items: clients } = directory;
const busy = ref(false);
const loading = ref(true);
const environments = ref<{ environmentId: string; name: string; status: string }[]>([]);
const environmentError = ref("");
const environmentsLoading = ref(false);
const lifetime = new AbortController();
async function loadEnvironments() {
  environmentsLoading.value = true;
  environmentError.value = "";
  try {
    environments.value = await props.client.request("/platform/environments", undefined, "GET", undefined, lifetime.signal);
  } catch (error) {
    if (active) { environmentError.value = accountErrorMessage(error); emit("expired", error); }
  } finally { environmentsLoading.value = false; }
}
const message = ref("");
const dialog = ref<HTMLDialogElement>();
const mode = ref<"create" | "edit">();
const selected = ref<LoginClient>();
const dialogError = ref("");
const initialDraft = { clientId: "", kind: "WEB", environment: "", origin: "", callback: "" };
const draft = reactive({ ...initialDraft });
const editDraft = reactive({ status: "ACTIVE", origins: "", callbacks: "" });
const listPath = "/platform/applications/" + encodeURIComponent(props.applicationId) + "/clients";
let active = true;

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

async function load() {
  if (!canRead.value || !active) return;
  try {
    await directory.first(listPath, directory.size.value, { revalidate: true });
  } finally { loading.value = false; }
}
function addressSummary(values: string[]) {
  if (!values.length) return "—";
  return values[0] + (values.length > 1 ? " +" + (values.length - 1) + " 项" : "");
}

async function showDialog(nextMode: "create" | "edit") {
  mode.value = nextMode;
  dialogError.value = "";
  await nextTick();
  if (active && mode.value === nextMode) dialog.value?.showModal();
}

function openCreate() {
  if (!canWrite.value || busy.value || mode.value) return;
  Object.assign(draft, initialDraft);
  void loadEnvironments();
  void showDialog("create");
}

function openEdit(client: LoginClient) {
  if (!canWrite.value || busy.value || mode.value) return;
  selected.value = client;
  editDraft.status = client.status;
  editDraft.origins = client.allowedOrigins.join("\n");
  editDraft.callbacks = client.redirectAllowlist.join("\n");
  void showDialog("edit");
}

function closeDialog() {
  dialog.value?.close();
  mode.value = undefined;
  selected.value = undefined;
}

function cancel() {
  if (!busy.value) closeDialog();
}

function applyClient(saved: LoginClient) {
  if (!active) return;
  if (canRead.value) {
    const sameClient = (client: LoginClient) => client.clientId === saved.clientId;
    if (directory.contains(sameClient)) directory.replace(sameClient, saved);
    else directory.prepend(saved);

  }
  if (mode.value === "create") emit("created", props.applicationId);
  closeDialog();
}

function createClient() {
  return run(() => props.submitWrite<LoginClient>(listPath, {
    clientId: draft.clientId.trim(),
    clientType: draft.kind,
    environmentId: draft.environment.trim(),
    allowedOrigins: [draft.origin.trim()],
    redirectAllowlist: [draft.callback.trim()],
  }, {
    committed: applyClient,
    success: "客户端已登记",
    refreshMessage: "客户端已登记，但客户端列表暂未刷新。",
  }), dialogError);
}

function saveClient() {
  const client = selected.value;
  if (!client) return;
  const lines = (value: string) => value.split("\n").map(line => line.trim()).filter(Boolean);
  return run(() => props.submitWrite<LoginClient>("/platform/clients/" + encodeURIComponent(client.clientId), {
    status: editDraft.status,
    allowedOrigins: lines(editDraft.origins),
    redirectAllowlist: lines(editDraft.callbacks),
    expectedVersion: client.version,
    expectedPolicyVersion: client.policyVersion,
  }, {
    method: "PATCH",
    committed: applyClient,
    success: "客户端配置已保存",
    refreshMessage: "客户端配置已保存，但客户端列表暂未刷新。",
  }), dialogError);
}

defineExpose({ openCreate, busy });
onMounted(() => void run(load));
onBeforeUnmount(() => {
  active = false;
  lifetime.abort();
  directory.clear();
  dialog.value?.close();
});
</script>

<template>
  <div class="pc-section">
    <section v-if="canRead" class="app-settings-card">
      <div class="app-card-head">
        <h3>登录客户端{{ total !== undefined ? "（" + total + "）" : "" }}</h3>
        <p>管理登录客户端的允许来源与回调地址</p>
        <button type="button" class="app-button is-small pc-refresh pm-button" :disabled="busy" @click="run(load)">刷新客户端</button>
      </div>
      <div v-if="message" class="pc-alert pm-alert" role="alert">
        <span>{{ message }}</span>
        <button type="button" class="app-button is-small pm-button" :disabled="busy" @click="run(load)">刷新客户端</button>
      </div>
      <div v-if="clients.length" class="pc-list console-table-wrap" :class="{ 'is-scrollable': clients.length > 10 }" tabindex="0" role="region" aria-label="登录客户端列表">
        <table class="console-table">
          <thead><tr><th>客户端 ID</th><th>类型</th><th>环境</th><th>状态</th><th>允许来源与回调地址</th><th v-if="canWrite">操作</th></tr></thead>
          <tbody>
            <tr v-for="client in clients" :key="client.clientId" class="pc-item">
              <td><strong class="pc-mono">{{ client.clientId }}</strong></td>
              <td>{{ client.clientType === "WEB" ? "网页" : client.clientType === "MACOS" ? "macOS" : client.clientType === "CLI" ? "命令行" : client.clientType === "DESKTOP" ? "桌面端" : client.clientType }}</td>
              <td>{{ client.environmentId }}</td>
              <td><span class="pc-pill pm-pill" :class="client.status === 'ACTIVE' ? 'is-success' : 'is-danger'">{{ client.status === "ACTIVE" ? "正常" : "已停用" }}</span></td>
              <td>
                <span class="pc-address" :title="client.allowedOrigins[0]">{{ addressSummary(client.allowedOrigins) }}</span>
                <small class="table-secondary pc-address" :title="client.redirectAllowlist[0]">{{ addressSummary(client.redirectAllowlist) }}</small>
              </td>
              <td v-if="canWrite"><button type="button" class="app-button is-small pm-button" :disabled="busy" @click="openEdit(client)">配置白名单</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <LoadingSkeleton v-else-if="loading" variant="clients" :rows="Math.min(total ?? 3, directory.size.value)" embedded label="正在读取客户端…" />
      <p v-else-if="!message" class="pc-empty">该应用下暂无已登记的登录客户端。</p>
      <TablePagination v-if="!loading || clients.length" menu-id="platform-client-size" label="客户端分页" unit="项" :sizes="[10, 20, 50]"
      :size="directory.size.value" :page="directory.page.value" :has-next="directory.hasNext.value" :busy="busy || loading"
      :count-text="'本页 ' + clients.length + ' 项'" @previous="directory.previous" @next="run(directory.next)" @resize="limit => run(async () => { await directory.resize(limit) })" />
    </section>

    <dialog
      v-if="canWrite"
      ref="dialog"
      class="app-operation-dialog pm-dialog"
      :class="mode === 'create' ? 'client-create-dialog' : 'client-edit-dialog'"
      aria-labelledby="pc-dialog-title"
      @cancel.prevent="cancel"
    >
      <form v-if="mode" @submit.prevent="mode === 'create' ? createClient() : saveClient()">
        <header class="app-dialog-head pm-dialog-head">
          <h3 id="pc-dialog-title">{{ mode === "create" ? "登记登录客户端" : "配置白名单" }}</h3>
          <button type="button" class="app-dialog-close pm-dialog-close" aria-label="关闭" :disabled="busy" @click="cancel">×</button>
        </header>
        <div class="app-dialog-body pm-dialog-body">
          <template v-if="mode === 'create'">
            <label class="app-field">
              客户端 ID
              <input v-model="draft.clientId" required autofocus :disabled="busy" placeholder="molis-studio-web" />
            </label>
            <div class="pc-fields-row">
              <label class="app-field">
                类型
                <select v-model="draft.kind" :disabled="busy"><option value="WEB">网页</option><option value="MACOS">macOS</option><option value="CLI">命令行</option></select>
              </label>
              <label class="app-field">
                环境
                <select v-model="draft.environment" required :disabled="busy || environmentsLoading">
                  <option value="" disabled>{{ environmentsLoading ? "正在读取环境…" : "选择环境" }}</option>
                  <option v-for="env in environments" :key="env.environmentId" :value="env.environmentId" :disabled="env.status !== 'ACTIVE'">{{ env.name }}</option>
                </select>
              </label>
            </div>
            <p v-if="environmentError" role="alert">{{ environmentError }} <button type="button" @click="loadEnvironments">重试</button></p>
            <label class="app-field">
              允许来源
              <input v-model="draft.origin" type="url" required :disabled="busy" placeholder="https://studio.molis.ai" />
            </label>
            <label class="app-field">
              精确回调地址
              <input v-model="draft.callback" type="url" required :disabled="busy" placeholder="https://studio.molis.ai/callback" />
            </label>
          </template>
          <template v-else>
            <p class="pc-mono pc-client-target">{{ selected?.clientId }}</p>
            <label class="app-field">
              状态
              <select v-model="editDraft.status" aria-label="客户端状态" :disabled="busy">
                <option value="ACTIVE">正常</option><option value="DISABLED">已停用</option>
              </select>
            </label>
            <label class="app-field">
              允许来源（每行一个）
              <textarea v-model="editDraft.origins" autofocus required maxlength="4096" :disabled="busy" />
            </label>
            <label class="app-field">
              精确回调地址（每行一个）
              <textarea v-model="editDraft.callbacks" required maxlength="4096" :disabled="busy" />
            </label>
          </template>
          <p v-if="dialogError" class="app-dialog-error pm-dialog-error" role="alert">{{ dialogError }}</p>
        </div>
        <footer class="app-dialog-foot pm-dialog-foot">
          <button type="button" class="app-button pm-button" :disabled="busy" @click="cancel">取消</button>
          <button type="submit" class="app-button is-primary pm-button" :disabled="busy">{{ mode === "create" ? "登记" : "保存客户端" }}</button>
        </footer>
      </form>
    </dialog>
  </div>
</template>

<style>
.pc-section .app-card-head { position: relative; padding-right: 110px; }
.pc-refresh { position: absolute; right: 16px; top: 12px; }
.pc-section { min-width: 0; }
.pc-list { --table-min-width: 720px; }
.pc-list td { white-space: nowrap; }
.pc-address { display: block; max-width: 30ch; overflow: hidden; text-overflow: ellipsis; }
.pc-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 13.5px; color: var(--ink); overflow-wrap: anywhere; }






.pc-empty, .pc-client-target { margin: 0; }
.pc-empty { font-size: 13px; color: var(--muted); }
.pc-alert {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; padding: 10px 12px;
  border-radius: 9px; background: #fdf1f2; border: 1px solid #f4d3d6; color: #a32921; font-size: 13px;
}
.pc-fields-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
</style>
