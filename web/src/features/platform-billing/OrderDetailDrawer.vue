<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { AuthError } from "../../shared/api/account-client.ts";
import { useAccountContext } from "../../shared/api/account-context.ts";
import { copyToClipboard } from "../../shared/format/clipboard.ts";
import {
  isCancelled,
  isForbidden,
  isSessionError,
  platformBillingErrorMessage,
  readOrder,
  refundOrder,
  ScopedWriteKey,
} from "./platform-billing-api.ts";
import {
  dispositionLabel,
  eventKindLabel,
  formatCreditsFromUnits,
  formatMicroCny,
  formatMoneyMinor,
  formatTimestamp,
  intervalLabel,
  orderStatusLabel,
  ownerSubjectLabel,
} from "./platform-billing-format.ts";
import type { OrderDetail, OwnerKind } from "./platform-billing-types.ts";
import { usePlatformDrawer } from "./use-platform-drawer.ts";
import "./platform-billing.css";

const props = defineProps<{ orderId: string }>();
const emit = defineEmits<{
  close: [];
  updated: [];
  jumpSubject: [subject: { ownerKind: OwnerKind; ownerId: string }];
  notify: [message: string];
  expired: [error: unknown];
  forbidden: [];
}>();
const { client } = useAccountContext();

const detail = shallowRef<OrderDetail | null>(null);
const loading = ref(true);
const error = ref("");
const confirming = ref(false);
const actionError = ref("");
const submitting = ref(false);
const writeKey = new ScopedWriteKey();
const refundButton = ref<HTMLButtonElement>();
const cancelButton = ref<HTMLButtonElement>();
let mounted = true;
let controller: AbortController | undefined;

const { dialog, closeButton, trapTab, closeOutside, cancel } = usePlatformDrawer(
  () => emit("close"),
  { confirmActive: () => confirming.value, cancelConfirm: () => void cancelRefund() },
);

function report(cause: unknown): string {
  if (isSessionError(cause)) {
    emit("expired", cause);
    return "";
  }
  if (isForbidden(cause)) {
    emit("forbidden");
    return "";
  }
  return platformBillingErrorMessage(cause);
}

async function load() {
  controller?.abort();
  const request = new AbortController();
  controller = request;
  if (!detail.value) loading.value = true;
  error.value = "";
  try {
    const data = await readOrder(client, props.orderId, request.signal);
    if (!mounted || request.signal.aborted) return;
    detail.value = data;
  } catch (cause) {
    if (isCancelled(cause) || request.signal.aborted || !mounted) return;
    error.value = report(cause);
  } finally {
    if (!request.signal.aborted && mounted) loading.value = false;
  }
}

async function copy(value: string, label: string) {
  const ok = await copyToClipboard(value);
  emit("notify", ok ? `已复制${label}` : `${label}：${value}`);
}

async function startRefund() {
  confirming.value = true;
  actionError.value = "";
  await nextTick();
  cancelButton.value?.focus();
}

async function cancelRefund() {
  confirming.value = false;
  actionError.value = "";
  await nextTick();
  refundButton.value?.focus();
}

async function confirmRefund() {
  if (submitting.value) return;
  submitting.value = true;
  actionError.value = "";
  try {
    await refundOrder(client, props.orderId, writeKey.keyFor({ orderId: props.orderId, action: "refund" }));
    writeKey.clear();
    confirming.value = false;
    emit("notify", "订单已退款");
    emit("updated");
    await load();
  } catch (cause) {
    if (isSessionError(cause)) {
      emit("expired", cause);
      return;
    }
    if (isForbidden(cause)) {
      emit("forbidden");
      return;
    }
    actionError.value = platformBillingErrorMessage(cause);
    if (cause instanceof AuthError && cause.code === "ORDER_NOT_REFUNDABLE") {
      confirming.value = false;
      void load();
    }
  } finally {
    submitting.value = false;
  }
}

function jumpToSubjectCalls() {
  if (!detail.value) return;
  emit("jumpSubject", { ownerKind: detail.value.ownerKind, ownerId: detail.value.ownerId });
}

onMounted(() => void load());
onBeforeUnmount(() => {
  mounted = false;
  controller?.abort();
});
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="pb-drawer pb-drawer-order"
      aria-labelledby="pb-order-drawer-title"
      @keydown.tab="trapTab"
      @cancel="cancel"
      @click="closeOutside"
    >
      <header class="pb-drawer-head">
        <div class="pb-drawer-head-copy">
          <div class="pb-drawer-title-row">
            <h3 id="pb-order-drawer-title">订单详情</h3>
            <span v-if="detail" class="pb-status-pill" :data-status="detail.status">{{ orderStatusLabel(detail.status) }}</span>
            <span v-if="detail?.refundable" class="pb-pill is-success">可退款</span>
          </div>
          <p class="pb-drawer-sub">订单号 <span class="pb-mono">{{ orderId }}</span></p>
        </div>
        <button type="button" class="pb-drawer-close" aria-label="关闭订单详情" ref="closeButton" @click="emit('close')">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </header>

      <div class="pb-drawer-body">
        <div v-if="loading && !detail" class="pb-drawer-loading" role="status">正在读取订单详情…</div>
        <div v-else-if="error && !detail" class="pb-alert" role="alert">
          <span>{{ error }}</span>
          <button type="button" class="pb-retry" @click="load">重试</button>
        </div>
        <template v-else-if="detail">
          <div v-if="error" class="pb-alert" role="alert">
            <span>{{ error }}</span>
            <button type="button" class="pb-retry" @click="load">重试</button>
          </div>

          <section class="pb-receipt-head">
            <div class="pb-meta-row">
              <span class="pb-meta-label">订单号</span>
              <span class="pb-mono pb-meta-ink">{{ detail.id }}</span>
              <button type="button" class="pb-link-btn pb-copy-order" @click="copy(detail.id, '订单号')">复制订单号</button>
            </div>
            <div class="pb-meta-row">
              <span class="pb-meta-label">归属主体</span>
              <span class="pb-meta-val">{{ ownerSubjectLabel(detail.ownerKind, detail.ownerId) }}</span>
              <span class="pb-muted">下单人 {{ detail.actorUserId }}</span>
            </div>
            <div class="pb-meta-row">
              <span class="pb-meta-label">套餐</span>
              <span class="pb-meta-val">{{ detail.planId }} · {{ intervalLabel(detail.interval) }}（v{{ detail.planVersion }}）</span>
              <span class="pb-muted">{{ formatCreditsFromUnits(detail.monthlyCredits) }} 积分/月</span>
            </div>
            <div class="pb-meta-row">
              <span class="pb-meta-label">订单金额</span>
              <strong class="pb-meta-val">{{ formatMoneyMinor(detail.amountMinor, detail.currency) }}</strong>
              <span class="pb-muted">{{ detail.currency }}</span>
            </div>
            <div class="pb-meta-row">
              <span class="pb-meta-label">创建时间</span>
              <span class="pb-meta-val">{{ formatTimestamp(detail.createdAt) }}</span>
            </div>
            <div v-if="detail.paidAt !== null" class="pb-meta-row">
              <span class="pb-meta-label">支付时间</span>
              <span class="pb-meta-val">{{ formatTimestamp(detail.paidAt) }}</span>
            </div>
            <div v-if="detail.refundedAt !== null" class="pb-meta-row">
              <span class="pb-meta-label">退款时间</span>
              <span class="pb-meta-val">{{ formatTimestamp(detail.refundedAt) }}</span>
            </div>
            <div v-if="detail.servicePeriod" class="pb-meta-row">
              <span class="pb-meta-label">服务期</span>
              <span class="pb-meta-val">
                {{ formatTimestamp(detail.servicePeriod.startsAt) }} → {{ formatTimestamp(detail.servicePeriod.endsAt) }}
                <span v-if="detail.servicePeriod.revokedAt !== null" class="pb-muted">（已撤销于 {{ formatTimestamp(detail.servicePeriod.revokedAt) }}）</span>
              </span>
            </div>
          </section>

          <section class="pb-drawer-section">
            <h4 class="pb-section-title">订阅与积分周期</h4>
            <div v-if="detail.subscription" class="pb-fact-grid">
              <div class="pb-fact-box"><span class="pb-fact-label">订阅 ID</span><span class="pb-fact-value pb-mono">{{ detail.subscription.id }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">订阅套餐</span><span class="pb-fact-value">{{ detail.subscription.planId }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">时区</span><span class="pb-fact-value">{{ detail.subscription.billingTimeZone }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">锚点时间</span><span class="pb-fact-value">{{ formatTimestamp(detail.subscription.anchorAt) }}</span></div>
            </div>
            <div v-else class="pb-muted-empty">该订单尚未关联订阅</div>
            <div v-if="detail.creditPeriods.length" class="console-table-wrap pb-table-wrap">
              <table class="console-table pb-table pb-period-table">
                <thead>
                  <tr>
                    <th>期数</th>
                    <th>起止时间</th>
                    <th>状态</th>
                    <th class="is-numeric">发放</th>
                    <th class="is-numeric">可用</th>
                    <th class="is-numeric">预约</th>
                    <th class="is-numeric">实耗</th>
                    <th class="is-numeric">失效</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="period in detail.creditPeriods" :key="period.id" :data-period="period.id">
                    <td>{{ period.monthIndex + 1 }}</td>
                    <td>
                      {{ formatTimestamp(period.startsAt) }}
                      <small class="pb-cell-sub">至 {{ formatTimestamp(period.expiresAt) }}</small>
                    </td>
                    <td><span class="pb-pill is-neutral">{{ period.status }}</span></td>
                    <td class="is-numeric">{{ formatCreditsFromUnits(period.granted) }}</td>
                    <td class="is-numeric">{{ formatCreditsFromUnits(period.available) }}</td>
                    <td class="is-numeric">{{ formatCreditsFromUnits(period.reserved) }}</td>
                    <td class="is-numeric">{{ formatCreditsFromUnits(period.consumed) }}</td>
                    <td class="is-numeric">{{ formatCreditsFromUnits(period.expired) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-else class="pb-muted-empty">暂无积分周期记录</div>
          </section>

          <section class="pb-drawer-section">
            <h4 class="pb-section-title">收支拆解</h4>
            <div class="pb-fact-grid">
              <div class="pb-fact-box">
                <span class="pb-fact-label">订单金额</span>
                <span class="pb-fact-value">{{ formatMoneyMinor(detail.revenue.amountMinor, detail.currency) }}</span>
              </div>
              <div class="pb-fact-box">
                <span class="pb-fact-label">AI 收入依据</span>
                <span class="pb-fact-value">{{ formatMoneyMinor(detail.revenue.aiRevenueMinor, detail.currency) }}</span>
              </div>
              <div class="pb-fact-box">
                <span class="pb-fact-label">支付手续费</span>
                <span class="pb-fact-value">{{ formatMoneyMinor(detail.paymentSummary.paymentFeeMinor, detail.currency) }}</span>
              </div>
              <div class="pb-fact-box">
                <span class="pb-fact-label">退款金额</span>
                <span class="pb-fact-value">{{ formatMoneyMinor(detail.paymentSummary.refundAmountMinor, detail.currency) }}</span>
              </div>
              <div class="pb-fact-box">
                <span class="pb-fact-label">聚合成本</span>
                <span class="pb-fact-value">{{ formatMicroCny(detail.costRollup.costMicroCny) }}</span>
              </div>
              <div class="pb-fact-box">
                <span class="pb-fact-label">调用数 / 聚合更新</span>
                <span class="pb-fact-value">{{ detail.costRollup.callCount }} 次 · {{ formatTimestamp(detail.costRollup.updatedAt) }}</span>
              </div>
            </div>
            <div class="pb-subblock">
              <span class="pb-subblock-title">每期收入分摊（{{ intervalLabel(detail.revenue.interval) }}）</span>
              <div v-if="detail.revenue.periodRevenueMinor.length" class="pb-period-revenue">
                <span v-for="(amount, index) in detail.revenue.periodRevenueMinor" :key="index" class="pb-revenue-chip">
                  第 {{ index + 1 }} 期 {{ formatMoneyMinor(amount, detail.currency) }}
                </span>
              </div>
              <div v-else class="pb-muted-empty">暂无收入分摊记录</div>
            </div>
            <div v-if="detail.costRollup.periods.length" class="pb-subblock">
              <span class="pb-subblock-title">周期成本聚合</span>
              <ul class="pb-plain-list">
                <li v-for="period in detail.costRollup.periods" :key="period.creditPeriodId">
                  <span class="pb-mono">{{ period.creditPeriodId }}</span>
                  <span>{{ formatMicroCny(period.costMicroCny) }} · {{ period.callCount }} 次调用</span>
                </li>
              </ul>
            </div>
            <div class="pb-subblock">
              <span class="pb-subblock-title">调账与差异</span>
              <ul v-if="detail.adjustments.length" class="pb-plain-list">
                <li v-for="adjustment in detail.adjustments" :key="adjustment.id">
                  <span>{{ adjustment.reason }} · {{ adjustment.month }} · {{ dispositionLabel(adjustment.disposition) }}</span>
                  <span>差额 {{ formatCreditsFromUnits(adjustment.diffUnits) }} 积分 · {{ adjustment.diffBps }} bps</span>
                </li>
              </ul>
              <div v-else class="pb-muted-empty">暂无调账差异</div>
            </div>
          </section>

          <section class="pb-drawer-section">
            <h4 class="pb-section-title">支付链路</h4>
            <ul v-if="detail.paymentEvents.length" class="pb-event-list">
              <li v-for="event in detail.paymentEvents" :key="event.provider + ':' + event.externalEventId" class="pb-payment-event">
                <div class="pb-meta-row">
                  <span class="pb-pill is-neutral">{{ eventKindLabel(event.eventKind) }}</span>
                  <span class="pb-meta-val">{{ event.provider }} · {{ formatMoneyMinor(event.amountMinor, event.currency) }}</span>
                  <span class="pb-muted">手续费 {{ formatMoneyMinor(event.feeMinor, event.currency) }}</span>
                </div>
                <div class="pb-meta-row">
                  <span class="pb-meta-label">支付编号</span>
                  <span class="pb-mono">{{ event.providerPaymentId }}</span>
                  <button type="button" class="pb-link-btn pb-copy-payment" @click="copy(event.providerPaymentId, '支付编号')">复制支付编号</button>
                </div>
                <div class="pb-meta-row">
                  <span class="pb-meta-label">外部事件</span>
                  <span class="pb-mono">{{ event.externalEventId }}</span>
                </div>
                <div class="pb-meta-row">
                  <span class="pb-meta-label">时间</span>
                  <span class="pb-muted">发生 {{ formatTimestamp(event.occurredAt) }} · 接收 {{ formatTimestamp(event.receivedAt) }}</span>
                </div>
              </li>
            </ul>
            <div v-else class="pb-muted-empty">暂无支付事件</div>
          </section>

          <section class="pb-drawer-section pb-order-actions">
            <div class="pb-order-action-row">
              <button type="button" class="pb-btn pb-order-subject-calls" @click="jumpToSubjectCalls">查看该主体调用</button>
              <button
                v-if="detail.refundable"
                ref="refundButton"
                type="button"
                class="pb-btn pb-btn-danger pb-refund-btn"
                :disabled="submitting"
                @click="startRefund"
              >撤销并退款</button>
            </div>
            <p v-if="!detail.refundable && detail.status === 'PAID'" class="pb-refund-note">仅未生效的未来订单支持整笔退款；已生效月份及已生效年单不可退款。</p>
            <p v-if="detail.status === 'REFUNDED'" class="pb-refund-note">该订单已退款，服务期已撤销。</p>

            <div v-if="confirming" class="pb-confirm-panel" role="group" aria-label="确认退款">
              <p class="pb-confirm-text">
                确认撤销并退款？订单 <strong class="pb-mono">{{ detail.id }}</strong> 尚未生效，退款将撤回整笔未来期服务并重算订阅已付至时间。
              </p>
              <p v-if="actionError" class="pb-alert" role="alert">{{ actionError }}</p>
              <div class="pb-confirm-actions">
                <button type="button" ref="cancelButton" class="pb-btn pb-cancel-refund" :disabled="submitting" @click="cancelRefund">取消</button>
                <button type="button" class="pb-btn pb-btn-danger pb-confirm-refund" :disabled="submitting" @click="confirmRefund">
                  {{ submitting ? "正在提交…" : "确认退款" }}
                </button>
              </div>
            </div>
          </section>
        </template>
      </div>
    </dialog>
  </Teleport>
</template>

<style src="./platform-billing.css"></style>
