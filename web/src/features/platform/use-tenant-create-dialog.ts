import { nextTick, onBeforeUnmount, ref } from "vue";
import { type PlatformTenant } from "./platform-tenants.ts";
import type { TenantDialogActions } from "./tenant-dialog-actions.ts";

export function useTenantCreateDialog({ active, busy, run, submitWrite, committed, refresh }: TenantDialogActions) {
  const createDialog = ref<HTMLDialogElement>();
  const createName = ref("");
  const createOwner = ref("");
  const createOpen = ref(false);
  const createReason = ref("");
  const createError = ref("");

  async function openCreateModal() {
    if (busy.value) return;
    createName.value = "";
    createReason.value = "";
    createError.value = "";
    createOwner.value = "";
    createOpen.value = true;
    await nextTick();
    if (active()) createDialog.value?.showModal();
  }

  function closeCreateModal() {
    createDialog.value?.close();
    createOpen.value = false;
    createError.value = "";
  }

  function cancelCreateModal() {
    if (!busy.value) closeCreateModal();
  }

  function submitCreateTeam() {
    const name = createName.value.trim();
    const ownerUserId = createOwner.value.trim();
    const reason = createReason.value.trim();

    if (!name) {
      createError.value = "请输入有效的团队名称";
      return;
    }
    if (!ownerUserId) {
      createError.value = "请选择或输入初始所有者账号编号";
      return;
    }
    if (!reason) {
      createError.value = "请填写操作原因";
      return;
    }

    return run(async () => {
      await submitWrite<PlatformTenant>(
        "/platform/tenants",
        { name, ownerUserId, reason },
        {
          action: "create-platform-tenant",
          success: `已创建团队「${name}」`,
          refreshMessage: "团队已创建，但团队列表暂未刷新。",
          committed: created => {
            if (!active()) return;
            committed(created);
            closeCreateModal();
          },
          after: async created => {
            if (!active()) return;
            await refresh(created, true);
          },
        },
      );
    }, createError);
  }
  onBeforeUnmount(() => createDialog.value?.close());
  return {
    createDialog, createName, createOwner, createOpen, createReason, createError, openCreateModal,
    cancelCreateModal, submitCreateTeam,
  };
}
