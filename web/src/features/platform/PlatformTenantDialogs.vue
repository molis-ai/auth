<script setup lang="ts">
import { usePlatformTask } from "./use-platform-task.ts";
import { useAccountContext } from "../../shared/api/account-context.ts";
import type { PlatformTenant } from "./platform-tenants.ts";
import PlatformOwnerPicker from "./PlatformOwnerPicker.vue";
import { useTenantCreateDialog } from "./use-tenant-create-dialog.ts";
import { useTenantStatusDialog } from "./use-tenant-status-dialog.ts";
import { useTenantTransferDialog } from "./use-tenant-transfer-dialog.ts";

const props = defineProps<{ hasUserRead: boolean; refresh: (team: PlatformTenant, created: boolean) => Promise<void> }>();
const emit = defineEmits<{ expired: [error: unknown]; committed: [team: PlatformTenant] }>();
const busy = defineModel<boolean>("busy", { required: true });
const { submitWrite } = useAccountContext();
const task = usePlatformTask(error => emit("expired", error), undefined, busy);
const actions = {
  ...task,
  submitWrite,
  committed: (team: PlatformTenant) => emit("committed", team),
  refresh: (team: PlatformTenant, created: boolean) => props.refresh(team, created),
};
const {
  createDialog, createName, createOwner, createOpen, createReason, createError, openCreateModal,
  cancelCreateModal, submitCreateTeam,
} = useTenantCreateDialog(actions);
const {
  statusDialog, statusMode, statusTarget, statusReason, statusError, openStatusModal,
  cancelStatusModal, statusQuickReasons, submitStatusChange,
} = useTenantStatusDialog(actions);
const {
  transferDialog, transferTarget, transferOwner, transferReason, transferError, openTransferModal,
  cancelTransferModal, submitTransfer,
} = useTenantTransferDialog(actions);
defineExpose({ openCreateModal, openStatusModal, openTransferModal });
</script>

<template>
  <div class="pt-dialogs">
    <!-- Modal 1: Platform Create Team -->
    <dialog ref="createDialog" class="pt-dialog pm-dialog" aria-labelledby="pt-create-title" @cancel.prevent="cancelCreateModal">
      <form @submit.prevent="submitCreateTeam">
        <header class="pt-dialog-head pm-dialog-head">
          <h3 id="pt-create-title">平台创建团队</h3>
          <button type="button" class="pt-dialog-close pm-dialog-close" aria-label="关闭" :disabled="busy" @click="cancelCreateModal">
            ×
          </button>
        </header>
        <div class="pt-dialog-body pm-dialog-body">
          <div class="pt-field">
            <label class="pt-field-label" for="pt-create-name">
              <span>团队名称<span class="pt-req">*</span></span>
            </label>
            <input
              id="pt-create-name"
              v-model="createName"
              type="text"
              class="pt-input"
              maxlength="64"
              required
              autofocus
              :disabled="busy"
              placeholder="例如：华东企业研发部"
            />
          </div>

          <PlatformOwnerPicker v-if="createOpen" v-model="createOwner" label="初始所有者"
            :can-search="hasUserRead" :disabled="busy" @expired="emit('expired', $event)" />

          <div class="pt-field">
            <label class="pt-field-label" for="pt-create-reason">
              <span>操作原因<span class="pt-req">*</span></span>
            </label>
            <textarea
              id="pt-create-reason"
              v-model="createReason"
              class="pt-textarea"
              maxlength="500"
              required
              :disabled="busy"
              placeholder="填写审计原因，例如：企业客户签约后由平台代建初始工作空间"
            />
            <div class="pt-quick-chips">
              <button type="button" class="pt-quick-chip" @click="createReason = '企业客户签约，平台代建团队'">
                企业客户签约代建
              </button>
              <button type="button" class="pt-quick-chip" @click="createReason = '受控建团策略下，审批通过代建'">
                受控策略审批建团
              </button>
              <button type="button" class="pt-quick-chip" @click="createReason = '内部新业务线立项初始化'">
                内部业务线立项
              </button>
            </div>
          </div>

          <p v-if="createError" class="pt-dialog-error pm-dialog-error" role="alert">{{ createError }}</p>
        </div>
        <footer class="pt-dialog-foot pm-dialog-foot">
          <button type="button" class="pt-btn pt-btn-secondary pm-button" :disabled="busy" @click="cancelCreateModal">取消</button>
          <button
            type="submit"
            class="pt-btn pt-btn-primary pm-button"
            :disabled="busy || !createName.trim() || !createOwner.trim() || !createReason.trim()"
          >
            {{ busy ? "正在提交…" : "确认创建团队" }}
          </button>
        </footer>
      </form>
    </dialog>

    <!-- Modal 2: Disable / Enable Team -->
    <dialog ref="statusDialog" class="pt-dialog pm-dialog" aria-labelledby="pt-status-title" @cancel.prevent="cancelStatusModal">
      <form v-if="statusTarget" @submit.prevent="submitStatusChange">
        <header class="pt-dialog-head pm-dialog-head">
          <h3 id="pt-status-title">{{ statusMode === "disable" ? "停用团队" : "恢复启用团队" }}</h3>
          <button type="button" class="pt-dialog-close pm-dialog-close" aria-label="关闭" :disabled="busy" @click="cancelStatusModal">
            ×
          </button>
        </header>
        <div class="pt-dialog-body pm-dialog-body">
          <div :class="statusMode === 'disable' ? 'pt-callout-warn' : 'pt-callout-info'">
            <template v-if="statusMode === 'disable'">
              <strong>高影响操作：</strong>停用后，该团队所有成员将立即失去团队上下文访问与席位管理权限。可随时通过「恢复启用」解除冻结。
            </template>
            <template v-else>
              <strong>恢复说明：</strong>恢复启用后，团队状态将恢复正常，原成员角色与历史配置将立即恢复生效。
            </template>
          </div>

          <div class="pt-meta-grid">
            <div class="pt-meta-box">
              <div class="pt-meta-label">目标团队</div>
              <div class="pt-meta-val pt-meta-strong">{{ statusTarget.name }}</div>
            </div>
            <div class="pt-meta-box">
              <div class="pt-meta-label">当前版本</div>
              <div class="pt-meta-val pt-mono pt-kv-ink pm-mono">v{{ statusTarget.version }} → v{{ statusTarget.version + 1 }}</div>
            </div>
          </div>

          <div class="pt-field">
            <label class="pt-field-label" for="pt-status-reason">
              <span>操作原因<span class="pt-req">*</span></span>
            </label>
            <textarea
              id="pt-status-reason"
              v-model="statusReason"
              class="pt-textarea"
              maxlength="500"
              required
              autofocus
              :disabled="busy"
              placeholder="请输入状态变更原因，该操作将写入不可篡改审计日志"
            />
            <div class="pt-quick-chips">
              <button
                v-for="chip in statusQuickReasons"
                :key="chip"
                type="button"
                class="pt-quick-chip"
                @click="statusReason = chip"
              >
                {{ chip }}
              </button>
            </div>
          </div>

          <p v-if="statusError" class="pt-dialog-error pm-dialog-error" role="alert">{{ statusError }}</p>
        </div>
        <footer class="pt-dialog-foot pm-dialog-foot">
          <button type="button" class="pt-btn pt-btn-secondary pm-button" :disabled="busy" @click="cancelStatusModal">取消</button>
          <button
            type="submit"
            class="pt-btn pm-button"
            :class="statusMode === 'disable' ? 'pt-btn-danger' : 'pt-btn-primary'"
            :disabled="busy || !statusReason.trim()"
          >
            {{ busy ? "正在提交…" : statusMode === "disable" ? "确认停用团队" : "确认恢复启用" }}
          </button>
        </footer>
      </form>
    </dialog>

    <dialog ref="transferDialog" class="pt-dialog pm-dialog" aria-labelledby="pt-transfer-title" @cancel.prevent="cancelTransferModal">
      <form @submit.prevent="submitTransfer">
        <header class="pt-dialog-head pm-dialog-head">
          <h3 id="pt-transfer-title">强制移交所有权</h3>
          <button type="button" class="pt-dialog-close pm-dialog-close" aria-label="关闭" :disabled="busy" @click="cancelTransferModal">×</button>
        </header>
        <div v-if="transferTarget" class="pt-dialog-body pm-dialog-body">
          <p>「{{ transferTarget.name }}」的原所有者将变为管理员，未完成的所有权交接将取消。</p>
          <PlatformOwnerPicker v-model="transferOwner" label="新所有者"
            :can-search="hasUserRead" :exclude="transferTarget.ownerUserId" :disabled="busy"
            @expired="emit('expired', $event)" />
          <div class="pt-field">
            <label class="pt-field-label" for="pt-transfer-reason">操作原因</label>
            <textarea id="pt-transfer-reason" v-model="transferReason" class="pt-textarea" maxlength="500"
              required :disabled="busy" />
          </div>
          <p v-if="transferError" class="pt-dialog-error pm-dialog-error" role="alert">{{ transferError }}</p>
        </div>
        <footer class="pt-dialog-foot pm-dialog-foot">
          <button type="button" class="pt-btn pt-btn-secondary pm-button" :disabled="busy" @click="cancelTransferModal">取消</button>
          <button type="submit" class="pt-btn pt-btn-danger pm-button" :disabled="busy || !transferOwner.trim() || !transferReason.trim()">
            {{ busy ? "正在提交…" : "确认移交" }}
          </button>
        </footer>
      </form>
    </dialog>
  </div>
</template>

<style src="./platform-tenant-dialogs.css"></style>
