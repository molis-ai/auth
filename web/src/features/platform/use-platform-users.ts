import { useDebouncedSearch } from "../../shared/composables/use-debounced-search.ts";
import { useAccountContext } from "../../shared/api/account-context.ts";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AuthError } from "../../shared/api/account-client.ts";
import { cursorCollection } from "../../shared/api/cursor-collection.ts";
import type { EmitFor } from "../../shared/composables/create-required-context.ts";
import { usePlatformTask } from "./use-platform-task.ts";
declare const __AUTH_PLATFORM_CAPABILITIES__: readonly string[];

export type Props = {
  capabilities: string[];
};
export type Events = { expired: [error: unknown] };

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
  TENANT_CREATE: ["创建团队", "代表平台创建并分配新的团队工作空间"],
  TENANT_READ: ["查看团队", "查看平台内所有团队工作空间与成员概览"],
  TENANT_STATUS: ["管理团队状态", "停用或恢复团队工作空间的启用状态"],
  AUDIT_READ: ["查看审计日志", "查看平台审计日志与安全变更记录"],
};
const capabilities = __AUTH_PLATFORM_CAPABILITIES__;

export function usePlatformUsers(props: Props, emit: EmitFor<Events>) {
  const { client, submitWrite } = useAccountContext();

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

  const message = ref("");
  const auditDialog = ref<HTMLDialogElement>();
  const audit = ref<AuditAction>();
  const reason = ref("");
  const auditError = ref("");
  const { active, busy, run, reportError, ignore } = usePlatformTask(error => emit("expired", error), message);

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
      if (!active() || version !== selectionVersion) return;
      selected.value = data;
      if (emailDraft.value === (user.email ?? "")) emailDraft.value = data.email ?? "";
      grants.value = data.permissions;
      permissionsReady.value = true;
    } catch (error) {
      if (request.signal.aborted || !active()) return;
      grants.value = [];
      reportError(error);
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
      if (!(await reading) || !active()) return;
      const current = users.value.find(row => row.userId === selected.value?.userId) ?? users.value[0];
      if (current && current.userId !== selected.value?.userId) await select(current);
      else if (!current) {
        selection?.abort();
        selectionVersion++;
        selected.value = undefined;
        grants.value = [];
      }
    } catch (error) {
      if (ignore(error)) return;
      if (error instanceof AuthError && (error.status === 401 || error.status === 403)) {
        selection?.abort();
        selected.value = undefined;
        grants.value = [];
      }
      reportError(error);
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
    if (active()) auditDialog.value?.showModal();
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
          if (!active()) return;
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
        if (!active()) return;
        directory.replace(user => user.userId === updated.userId, updated);
        selected.value = updated;
        if (action.kind === "email") emailDraft.value = updated.email ?? "";
        closeAudit();
      },
    });
  }

  onMounted(() => void load());
  onBeforeUnmount(() => {
    selection?.abort();
    directory.clear();
    auditDialog.value?.close();
  });
  return {
    capabilityCopy, canSetStatus, canEditEmail, canManagePermissions, usersLoading,
    permissionsLoading, permissionsReady, selected, grants, search, emailDraft, message,
    auditDialog, audit, reason, auditError, cards, grantedCount, auditTitle, auditDanger, select,
    load, refresh, openAudit, cancelAudit, confirmAudit, users, nextCursor, busy,
  };
}
