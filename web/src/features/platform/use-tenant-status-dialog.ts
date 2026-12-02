import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import { type PlatformTenant } from "./platform-tenants.ts";
import type { TenantDialogActions } from "./tenant-dialog-actions.ts";

export function useTenantStatusDialog({ active, busy, run, submitWrite, committed, refresh }: TenantDialogActions) {
  const statusDialog = ref<HTMLDialogElement>();
  const statusMode = ref<"disable" | "enable">("disable");
  const statusTarget = ref<PlatformTenant>();
  const statusReason = ref("");
  const statusError = ref("");

  async function openStatusModal(mode: "disable" | "enable", team: PlatformTenant) {
    if (busy.value) return;
    statusMode.value = mode;
    statusTarget.value = team;
    statusReason.value = "";
    statusError.value = "";
    await nextTick();
    if (active()) statusDialog.value?.showModal();
  }

  function closeStatusModal() {
    statusDialog.value?.close();
    statusTarget.value = undefined;
    statusError.value = "";
  }

  function cancelStatusModal() {
    if (!busy.value) closeStatusModal();
  }

  const statusQuickReasons = computed(() =>
    statusMode.value === "disable"
      ? ["安全风控临时冻结", "客户订阅到期暂停服务", "合规复核中暂挂空间"]
      : ["风控复核通过，恢复使用", "客户续约完成，重新启用"],
  );

  function submitStatusChange() {
    const target = statusTarget.value;
    const reason = statusReason.value.trim();
    if (!target) return;
    if (!reason) {
      statusError.value = "请填写非空操作原因";
      return;
    }

    const isDisable = statusMode.value === "disable";
    const endpoint = `/platform/tenants/${encodeURIComponent(target.tenantId)}/${isDisable ? "disable" : "enable"}`;

    return run(async () => {
      await submitWrite<PlatformTenant>(
        endpoint,
        { expectedVersion: target.version, reason },
        {
          action: `status-platform-tenant-${target.tenantId}`,
          success: isDisable ? `已停用「${target.name}」` : `已恢复启用「${target.name}」`,
          refreshMessage: "团队状态已变更，但列表暂未刷新。",
          committed: updated => {
            if (!active()) return;
            committed(updated);
            closeStatusModal();
          },
          after: async updated => {
            if (!active()) return;
            await refresh(updated, false);
          },
        },
      );
    }, statusError);
  }
  onBeforeUnmount(() => statusDialog.value?.close());
  return {
    statusDialog, statusMode, statusTarget, statusReason, statusError, openStatusModal,
    cancelStatusModal, statusQuickReasons, submitStatusChange,
  };
}
