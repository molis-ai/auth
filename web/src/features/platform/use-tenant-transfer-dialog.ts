import { nextTick, onBeforeUnmount, ref } from "vue";
import { platformTenantPath as teamPath, type PlatformTenant } from "./platform-tenants.ts";
import type { TenantDialogActions } from "./tenant-dialog-actions.ts";

export function useTenantTransferDialog({ active, busy, run, submitWrite, committed, refresh }: TenantDialogActions) {
  const transferDialog = ref<HTMLDialogElement>();
  const transferTarget = ref<PlatformTenant>();
  const transferOwner = ref("");
  const transferReason = ref("");
  const transferError = ref("");

  async function openTransferModal(team: PlatformTenant) {
    if (busy.value) return;
    transferTarget.value = team;
    transferOwner.value = "";
    transferReason.value = "";
    transferError.value = "";
    await nextTick();
    if (active()) transferDialog.value?.showModal();
  }

  function closeTransferModal() {
    transferDialog.value?.close();
    transferTarget.value = undefined;
  }

  function cancelTransferModal() {
    if (!busy.value) closeTransferModal();
  }

  function submitTransfer() {
    const target = transferTarget.value;
    const newOwnerUserId = transferOwner.value.trim();
    const reason = transferReason.value.trim();
    if (!target || !newOwnerUserId || !reason) return;
    if (newOwnerUserId === target.ownerUserId) {
      transferError.value = "请选择另一位活跃用户作为新所有者";
      return;
    }
    return run(() => submitWrite<PlatformTenant>(
      `${teamPath(target.tenantId)}/transfer-owner`,
      { newOwnerUserId, expectedVersion: target.version, reason },
      {
        action: `transfer-platform-tenant-${target.tenantId}`,
        success: `已移交「${target.name}」的所有权`,
        refreshMessage: "所有权已移交，团队信息暂未刷新。",
        committed: updated => {
          if (!active()) return;
          committed(updated);
          closeTransferModal();
        },
        after: async updated => {
          if (active()) await refresh(updated, false);
        },
      },
    ), transferError);
  }
  onBeforeUnmount(() => transferDialog.value?.close());
  return {
    transferDialog, transferTarget, transferOwner, transferReason, transferError, openTransferModal,
    cancelTransferModal, submitTransfer,
  };
}
