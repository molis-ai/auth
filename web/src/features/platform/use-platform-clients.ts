import { useAccountContext } from "../../shared/api/account-context.ts";
import { cursorPagination } from "../../shared/api/cursor-collection.ts";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import type { EmitFor } from "../../shared/composables/create-required-context.ts";
import { usePlatformTask } from "./use-platform-task.ts";

export type Props = {
  applicationId: string;
  total?: number;
  capabilities: string[];
};
export type Events = { created: [applicationId: string]; expired: [error: unknown] };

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

export function usePlatformClients(props: Props, emit: EmitFor<Events>) {
  const { client, submitWrite } = useAccountContext();

  const canRead = computed(() => props.capabilities.includes("CLIENT_READ"));
  const canWrite = computed(() => props.capabilities.includes("CLIENT_WRITE"));
  const directory = cursorPagination<LoginClient>(client);
  const { items: clients } = directory;

  const loading = ref(true);
  const environments = ref<{ environmentId: string; name: string; status: string }[]>([]);
  const environmentError = ref("");
  const environmentsLoading = ref(false);
  const lifetime = new AbortController();
  async function loadEnvironments() {
    environmentsLoading.value = true;
    environmentError.value = "";
    try {
      environments.value = await client.request("/platform/environments", undefined, "GET", undefined, lifetime.signal);
    } catch (error) {
      reportError(error, environmentError);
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
  const { active, busy, run, reportError } = usePlatformTask(error => emit("expired", error), message);

  async function load() {
    if (!canRead.value || !active()) return;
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
    if (active() && mode.value === nextMode) dialog.value?.showModal();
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
    if (!active()) return;
    if (canRead.value) {
      const sameClient = (client: LoginClient) => client.clientId === saved.clientId;
      if (directory.contains(sameClient)) directory.replace(sameClient, saved);
      else directory.prepend(saved);

    }
    if (mode.value === "create") emit("created", props.applicationId);
    closeDialog();
  }

  function createClient() {
    return run(() => submitWrite<LoginClient>(listPath, {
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
    return run(() => submitWrite<LoginClient>("/platform/clients/" + encodeURIComponent(client.clientId), {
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

  onMounted(() => void run(load));
  onBeforeUnmount(() => {
    lifetime.abort();
    directory.clear();
    dialog.value?.close();
  });
  return {
    run, canRead, canWrite, directory, loading, environments, environmentError, environmentsLoading,
    loadEnvironments, message, dialog, mode, selected, dialogError, draft, editDraft, load,
    addressSummary, openCreate, openEdit, cancel, createClient, saveClient, clients, busy,
  };
}
