<script setup lang="ts">
import { ref, watchEffect } from "vue";
import BillingConfirmDialog from "./BillingConfirmDialog.vue";
import BillingSeatsCard from "./BillingSeatsCard.vue";
import BillingHistoryCard from "./BillingHistoryCard.vue";
import BillingPlanCatalog from "./BillingPlanCatalog.vue";
import BillingSubscriptionCard from "./BillingSubscriptionCard.vue";
import BillingBalanceCard from "./BillingBalanceCard.vue";
import { billingPanelContext, useBillingSubject, type Props, type Events } from "./use-billing-subject.ts";

const props = defineProps<Props>();
const emit = defineEmits<Events>();
const state = useBillingSubject(props, emit);
billingPanelContext.provide(state);
const { cloud, cloudNotice, acknowledgeCloud, ownerKind, avatarText, subjectBadgeText, viewerZone, zoneOffset, panelError, saving, openingOrder, loading, initialLoading, refreshFromControl, actionError, confirmation, canManage } = state;
const reminder = ref<HTMLElement>();
watchEffect(cleanup => {
  const node = reminder.value;
  const id = cloud.value?.noticeId;
  if (!node || !id || cloud.value?.acknowledged || !cloudNotice.value) return;
  let stopped = false;
  const observer = new IntersectionObserver(entries => {
    if (stopped || document.hidden || !node.isConnected || node !== reminder.value ||
        !entries.some(entry => entry.intersectionRatio === 1) ||
        !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return;
    const rect = node.getBoundingClientRect();
    if (!node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) return;
    stop();
    void acknowledgeCloud(id);
  }, { threshold: 1 });
  const observe = () => { observer.disconnect(); observer.observe(node); };
  const stop = () => {
    stopped = true;
    observer.disconnect();
    document.removeEventListener("visibilitychange", observe);
  };
  observe();
  document.addEventListener("visibilitychange", observe);
  cleanup(stop);
}, { flush: "post" });
</script>

<template>
  <div class="billing-panel" :data-owner-kind="ownerKind">
    <header v-if="!panelError || ownerKind === 'USER'" class="billing-header">
      <div class="billing-subject">
        <span class="billing-avatar" :class="{ 'is-team': ownerKind === 'TENANT' }" aria-hidden="true">{{ avatarText }}</span>
        <div class="billing-subject-copy">
          <div class="billing-subject-row">
            <h2>{{ ownerName }}</h2>
            <span class="billing-pill" :class="ownerKind === 'TENANT' ? 'is-accent' : 'is-dark'">{{ subjectBadgeText }}</span>
            <span class="billing-pill" :class="canManage ? 'is-neutral' : 'is-warning'">{{ roleLabel }}{{ canManage ? "" : " · 只读" }}</span>
          </div>
          <p class="billing-subject-meta">Molis Work · 时区：{{ viewerZone }}（{{ zoneOffset }}）</p>
        </div>
      </div>
      <button v-if="!panelError" type="button" class="billing-refresh" :disabled="saving || Boolean(openingOrder) || loading.size > 0" @click="refreshFromControl">
        <svg :class="{ 'is-spinning': !initialLoading && loading.size > 0 }" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" />
        </svg>
        <span>{{ !initialLoading && loading.size > 0 ? "正在刷新…" : "刷新账单" }}</span>
      </button>
    </header>

    <p v-if="actionError && !confirmation" class="billing-issue" role="alert">{{ actionError }}</p>
    <div v-if="panelError" class="billing-issue billing-panel-alert" role="alert">
      <span>{{ panelError }}</span>
      <button type="button" @click="refreshFromControl">重试账单</button>
    </div>

    <template v-else>
      <div v-if="ownerKind === 'TENANT' && !canManage" class="billing-readonly-banner">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 16v-4M12 8h.01" /></svg>
        <span v-if="tenantDisabled">该团队已停用。你可以查看历史订单、订阅与积分流水，无法下单、付款或退款。</span>
        <span v-else>你可以查看 <strong>{{ ownerName }}</strong> 中已向你开放的账单内容。</span>
      </div>

      <p v-if="cloudNotice" ref="reminder" class="billing-readonly-banner" role="status">{{ cloudNotice }}</p>

      <!-- Credit Asset Card -->
      <BillingBalanceCard />

      <!-- Subscription Service Period Timeline Card -->
      <BillingSubscriptionCard :tenant-disabled="tenantDisabled" />

      <!-- Plan Purchase / Renewal Card -->
      <BillingPlanCatalog v-if="!tenantDisabled" />

      <!-- Tabbed & Filterable Orders / Credit Ledger Card -->
      <BillingSeatsCard v-if="tenantId" :client="client" :tenant-id="tenantId" :members-page="membersPage" />
      <BillingHistoryCard />
    </template>

    <!-- Confirmation Dialog -->
    <BillingConfirmDialog />
  </div>
</template>

<style src="./billing-panel.css"></style>
