<script setup lang="ts">
import { cursorCollection } from "../../shared/api/cursor-collection.ts";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { AuthError, type AccountClient } from "../../shared/api/account-client.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";
import type { WriteOptions } from "../../shared/api/idempotent-submit.ts";

const props = defineProps<{
  client: AccountClient;
  applicationId: string;
  capabilities: string[];
  submitWrite: <T>(path: string, body: unknown, options: WriteOptions<T>) => Promise<void>;
}>();
const emit = defineEmits<{ count: [applicationId: string, count: number]; expired: [error: unknown] }>();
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
const directory = cursorCollection<LoginClient>(props.client);
const { items: clients, nextCursor } = directory;
const busy = ref(false);
const loaded = ref(false);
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

async function load(append = false) {
  if (!canRead.value || !active) return;
  if (append) await directory.more();
  else await directory.first(listPath, 10);
  if (!active) return;
  emit("count", props.applicationId, clients.value.length);
  loaded.value = true;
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
    if (clients.value.some(sameClient)) directory.replace(sameClient, saved);
    else directory.prepend(saved);
    emit("count", props.applicationId, clients.value.length);
  }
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
    after: () => load(),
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
    after: () => load(),
    success: "客户端配置已保存",
    refreshMessage: "客户端配置已保存，但客户端列表暂未刷新。",
  }), dialogError);
}

defineExpose({ openCreate, busy });
onMounted(() => void run(load));
onBeforeUnmount(() => {
  active = false;
  directory.clear();
  dialog.value?.close();
});
</script>

<template>
  <div class="pc-section">
    <section v-if="canRead" class="app-settings-card">
      <div class="app-card-head">
        <h3>登录客户端{{ loaded ? "（" + clients.length + "）" : "" }}</h3>
        <p>管理登录客户端的允许来源与回调地址</p>
      </div>
      <div v-if="message" class="pc-alert" role="alert">
        <span>{{ message }}</span>
        <button type="button" class="app-button is-small" :disabled="busy" @click="run(load)">刷新客户端</button>
      </div>
      <div v-if="clients.length" class="pc-list console-table-wrap" :class="{ 'is-scrollable': clients.length > 10 }" tabindex="0" role="region" aria-label="登录客户端列表">
        <table class="console-table">
          <thead><tr><th>客户端 ID</th><th>类型</th><th>环境</th><th>状态</th><th>允许来源与回调地址</th><th v-if="canWrite">操作</th></tr></thead>
          <tbody>
            <tr v-for="client in clients" :key="client.clientId" class="pc-item">
              <td><strong class="pc-mono">{{ client.clientId }}</strong></td>
              <td>{{ client.clientType === "WEB" ? "网页" : client.clientType === "DESKTOP" ? "桌面端" : client.clientType }}</td>
              <td>{{ client.environmentId }}</td>
              <td><span class="pc-pill" :class="client.status === 'ACTIVE' ? 'is-success' : 'is-danger'">{{ client.status === "ACTIVE" ? "正常" : "已停用" }}</span></td>
              <td>
                <span class="pc-address" :title="client.allowedOrigins[0]">{{ addressSummary(client.allowedOrigins) }}</span>
                <small class="table-secondary pc-address" :title="client.redirectAllowlist[0]">{{ addressSummary(client.redirectAllowlist) }}</small>
              </td>
              <td v-if="canWrite"><button type="button" class="app-button is-small" :disabled="busy" @click="openEdit(client)">配置白名单</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <LoadingSkeleton v-else-if="!loaded && busy" variant="clients" embedded label="正在读取客户端…" />
      <p v-else-if="loaded" class="pc-empty">该应用下暂无已登记的登录客户端。</p>
      <button v-if="nextCursor" type="button" class="app-button is-small" :disabled="busy" @click="run(() => load(true))">加载更多客户端</button>
    </section>

    <dialog
      v-if="canWrite"
      ref="dialog"
      class="app-operation-dialog"
      :class="mode === 'create' ? 'client-create-dialog' : 'client-edit-dialog'"
      aria-labelledby="pc-dialog-title"
      @cancel.prevent="cancel"
    >
      <form v-if="mode" @submit.prevent="mode === 'create' ? createClient() : saveClient()">
        <header class="app-dialog-head">
          <h3 id="pc-dialog-title">{{ mode === "create" ? "登记登录客户端" : "配置白名单" }}</h3>
          <button type="button" class="app-dialog-close" aria-label="关闭" :disabled="busy" @click="cancel">×</button>
        </header>
        <div class="app-dialog-body">
          <template v-if="mode === 'create'">
            <label class="app-field">
              客户端 ID
              <input v-model="draft.clientId" required autofocus :disabled="busy" placeholder="molis-studio-web" />
            </label>
            <div class="pc-fields-row">
              <label class="app-field">
                类型
                <select v-model="draft.kind" :disabled="busy"><option>WEB</option><option>MACOS</option><option>CLI</option></select>
              </label>
              <label class="app-field">
                环境 ID
                <input v-model="draft.environment" required :disabled="busy" placeholder="例如：prod-cn" />
              </label>
            </div>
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
          <p v-if="dialogError" class="app-dialog-error" role="alert">{{ dialogError }}</p>
        </div>
        <footer class="app-dialog-foot">
          <button type="button" class="app-button" :disabled="busy" @click="cancel">取消</button>
          <button type="submit" class="app-button is-primary" :disabled="busy">{{ mode === "create" ? "登记" : "保存客户端" }}</button>
        </footer>
      </form>
    </dialog>
  </div>
</template>

<style scoped>
.pc-section { min-width: 0; }
.pc-list { --table-min-width: 720px; }
.pc-list td { white-space: nowrap; }
.pc-address { display: block; max-width: 30ch; overflow: hidden; text-overflow: ellipsis; }
.pc-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 13.5px; color: var(--ink); overflow-wrap: anywhere; }
.pc-pill {
  display: inline-flex; align-items: center; min-height: 23px; padding: 0 9px;
  border-radius: 999px; font-size: 11.5px; font-weight: 500; border: 1px solid transparent; overflow-wrap: anywhere;
}
.pc-pill.is-accent { background: var(--accent-soft); color: var(--accent); border-color: #d5def5; }
.pc-pill.is-neutral { background: #efeff2; color: var(--muted); border-color: #e2e2e7; }
.pc-pill.is-dark { background: #222227; color: #f5f5f7; }
.pc-pill.is-success { background: #ecf7f0; color: #216b46; border-color: #cbe8d7; }
.pc-pill.is-danger { background: #fdf1f2; color: #a62b33; border-color: #f4d3d6; }
.pc-empty, .pc-client-target { margin: 0; }
.pc-empty { font-size: 13px; color: var(--muted); }
.pc-alert {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; padding: 10px 12px;
  border-radius: 9px; background: #fdf1f2; border: 1px solid #f4d3d6; color: #a32921; font-size: 13px;
}
.pc-fields-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
</style>
