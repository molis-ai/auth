<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { useAccountContext } from "../../shared/api/account-context.ts";
import { copyToClipboard } from "../../shared/format/clipboard.ts";
import {
  isCancelled,
  isForbidden,
  isSessionError,
  platformBillingErrorMessage,
  readCall,
} from "./platform-billing-api.ts";
import {
  attributionLabel,
  budgetDirection,
  budgetDirectionLabel,
  dispositionLabel,
  formatCreditsFromUnits,
  formatMicroCny,
  formatMoneyMinor,
  formatSignedTokens,
  formatTimestamp,
  formatTokens,
  intervalLabel,
  orderStatusLabel,
  ownerSubjectLabel,
  usageSourceLabel,
} from "./platform-billing-format.ts";
import type { CallDetail } from "./platform-billing-types.ts";
import { usePlatformDrawer } from "./use-platform-drawer.ts";
import "./platform-billing.css";

const props = defineProps<{ attemptId: string }>();
const emit = defineEmits<{
  close: [];
  notify: [message: string];
  expired: [error: unknown];
  forbidden: [];
}>();
const { client } = useAccountContext();

const detail = shallowRef<CallDetail | null>(null);
const loading = ref(true);
const error = ref("");
let mounted = true;
let controller: AbortController | undefined;

const { dialog, closeButton, trapTab, closeOutside, cancel } = usePlatformDrawer(
  () => emit("close"),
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
    const data = await readCall(client, props.attemptId, request.signal);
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
      class="pb-drawer pb-drawer-call"
      aria-labelledby="pb-call-drawer-title"
      @keydown.tab="trapTab"
      @cancel="cancel"
      @click="closeOutside"
    >
      <header class="pb-drawer-head">
        <div class="pb-drawer-head-copy">
          <div class="pb-drawer-title-row">
            <h3 id="pb-call-drawer-title">调用详情</h3>
            <span v-if="detail" class="pb-pill is-neutral">{{ usageSourceLabel(detail.usageSource) }}</span>
            <span v-if="detail" class="pb-pill is-neutral">{{ attributionLabel(detail.attribution) }}</span>
          </div>
          <p class="pb-drawer-sub">调用 ID <span class="pb-mono">{{ attemptId }}</span></p>
        </div>
        <button type="button" class="pb-drawer-close" aria-label="关闭调用详情" ref="closeButton" @click="emit('close')">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </header>

      <div class="pb-drawer-body">
        <div v-if="loading && !detail" class="pb-drawer-loading" role="status">正在读取调用详情…</div>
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
              <span class="pb-meta-label">调用 ID</span>
              <span class="pb-mono pb-meta-ink">{{ detail.attemptId }}</span>
              <button type="button" class="pb-link-btn pb-copy-attempt" @click="copy(detail.attemptId, '调用 ID')">复制调用 ID</button>
            </div>
            <div v-if="detail.upstreamRequestId" class="pb-meta-row">
              <span class="pb-meta-label">上游请求 ID</span>
              <span class="pb-mono pb-meta-ink">{{ detail.upstreamRequestId }}</span>
              <button type="button" class="pb-link-btn pb-copy-upstream" @click="copy(detail.upstreamRequestId, '上游请求 ID')">复制上游请求 ID</button>
            </div>
            <div v-if="detail.faultReason" class="pb-meta-row">
              <span class="pb-meta-label">故障原因</span>
              <span class="pb-pill is-warning">{{ detail.faultReason }}</span>
            </div>
            <div class="pb-meta-row">
              <span class="pb-meta-label">归属主体</span>
              <span class="pb-meta-val">{{ ownerSubjectLabel(detail.ownerKind, detail.ownerId) }}</span>
              <span class="pb-muted">操作者 {{ detail.actorUserId }}</span>
            </div>
            <div class="pb-meta-row">
              <span class="pb-meta-label">渠道 / 模型</span>
              <span class="pb-meta-val">{{ detail.provider }} / {{ detail.model }}</span>
              <span class="pb-muted">定价 {{ detail.pricingVersion }}</span>
            </div>
            <div class="pb-meta-row">
              <span class="pb-meta-label">任务 / 提示词</span>
              <span class="pb-meta-val">{{ detail.taskId ?? "—" }} / {{ detail.promptId }}</span>
            </div>
            <div class="pb-meta-row">
              <span class="pb-meta-label">时间</span>
              <span class="pb-meta-val">发生 {{ formatTimestamp(detail.occurredAt) }} · 创建 {{ formatTimestamp(detail.createdAt) }}</span>
            </div>
          </section>

          <section class="pb-drawer-section">
            <h4 class="pb-section-title">Token 用量与预算差</h4>
            <div class="pb-fact-grid">
              <div class="pb-fact-box"><span class="pb-fact-label">预估输入</span><span class="pb-fact-value">{{ formatTokens(detail.estimatedInputTokens) }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">预估输出</span><span class="pb-fact-value">{{ formatTokens(detail.estimatedOutputTokens) }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">预估合计</span><span class="pb-fact-value">{{ formatTokens(detail.estimatedTotalTokens) }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">命中输入</span><span class="pb-fact-value">{{ formatTokens(detail.inputHitTokens) }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">未命中输入</span><span class="pb-fact-value">{{ formatTokens(detail.inputMissTokens) }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">实际输出</span><span class="pb-fact-value">{{ formatTokens(detail.outputTokens) }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">实际合计</span><span class="pb-fact-value">{{ formatTokens(detail.actualTotalTokens) }}</span></div>
              <div class="pb-fact-box">
                <span class="pb-fact-label">预算 Token 差</span>
                <span class="pb-fact-value" :class="'pb-diff-' + budgetDirection(detail.budgetTokenDiff)">
                  {{ formatSignedTokens(detail.budgetTokenDiff) }}（{{ budgetDirectionLabel(budgetDirection(detail.budgetTokenDiff)) }}）
                </span>
              </div>
            </div>
            <p class="pb-budget-hint">预算 Token 差 = 实际总 Token − 预估总 Token；预估来源：{{ usageSourceLabel(detail.usageSource) }}。</p>
          </section>

          <section class="pb-drawer-section">
            <h4 class="pb-section-title">冻结与结案</h4>
            <div class="pb-fact-grid">
              <div class="pb-fact-box"><span class="pb-fact-label">冻结金额</span><span class="pb-fact-value">{{ formatCreditsFromUnits(detail.reservedUnits) }} 积分</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">实扣积分</span><span class="pb-fact-value">{{ formatCreditsFromUnits(detail.billedUnits) }} 积分</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">释放积分</span><span class="pb-fact-value">{{ formatCreditsFromUnits(detail.releasedUnits) }} 积分</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">采购成本</span><span class="pb-fact-value">{{ formatMicroCny(detail.costMicroCny) }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">超冻差额</span><span class="pb-fact-value">{{ formatMicroCny(detail.holdOverrunMicroCny) }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">断流风险敞口</span><span class="pb-fact-value">{{ formatMicroCny(detail.abortRiskMicroCny) }}</span></div>
            </div>
            <div v-if="detail.hold" class="pb-subblock">
              <span class="pb-subblock-title">冻结记录 · {{ detail.hold.status }}</span>
              <div class="pb-fact-grid">
                <div class="pb-fact-box">
                  <span class="pb-fact-label">冻结 ID</span>
                  <span class="pb-fact-value pb-mono">{{ detail.hold.id }}</span>
                  <button type="button" class="pb-link-btn pb-copy-hold" @click="copy(detail.hold.id, '冻结 ID')">复制冻结 ID</button>
                </div>
                <div class="pb-fact-box"><span class="pb-fact-label">续期次数</span><span class="pb-fact-value">{{ detail.hold.renewCount }}</span></div>
                <div class="pb-fact-box"><span class="pb-fact-label">扣款金额</span><span class="pb-fact-value">{{ formatCreditsFromUnits(detail.hold.amount) }} 积分</span></div>
                <div class="pb-fact-box"><span class="pb-fact-label">冻结 / 结算</span><span class="pb-fact-value">{{ formatCreditsFromUnits(detail.hold.reserved) }} / {{ formatCreditsFromUnits(detail.hold.settled) }} 积分</span></div>
                <div class="pb-fact-box"><span class="pb-fact-label">释放 / 失效</span><span class="pb-fact-value">{{ formatCreditsFromUnits(detail.hold.released) }} / {{ formatCreditsFromUnits(detail.hold.expired) }} 积分</span></div>
                <div class="pb-fact-box"><span class="pb-fact-label">到期时间</span><span class="pb-fact-value">{{ formatTimestamp(detail.hold.expiresAt) }}</span></div>
              </div>
            </div>
            <div v-else class="pb-muted-empty">未找到对应冻结记录</div>
          </section>

          <section class="pb-drawer-section">
            <h4 class="pb-section-title">关联订单与周期</h4>
            <div v-if="detail.order" class="pb-fact-grid">
              <div class="pb-fact-box"><span class="pb-fact-label">订单 ID</span><span class="pb-fact-value pb-mono">{{ detail.order.id }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">订单状态</span><span class="pb-fact-value">{{ orderStatusLabel(detail.order.status) }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">订单金额</span><span class="pb-fact-value">{{ formatMoneyMinor(detail.order.amountMinor, detail.order.currency) }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">套餐 / 周期</span><span class="pb-fact-value">{{ detail.order.planId }} · {{ intervalLabel(detail.order.interval) }}</span></div>
            </div>
            <div v-else class="pb-muted-empty">未关联订单</div>
            <div v-if="detail.creditPeriod" class="pb-subblock">
              <span class="pb-subblock-title">积分周期 · 第 {{ detail.creditPeriod.monthIndex + 1 }} 期</span>
              <div class="pb-fact-grid">
                <div class="pb-fact-box"><span class="pb-fact-label">周期 ID</span><span class="pb-fact-value pb-mono">{{ detail.creditPeriod.id }}</span></div>
                <div class="pb-fact-box"><span class="pb-fact-label">状态</span><span class="pb-fact-value">{{ detail.creditPeriod.status }}</span></div>
                <div class="pb-fact-box"><span class="pb-fact-label">发放 / 可用</span><span class="pb-fact-value">{{ formatCreditsFromUnits(detail.creditPeriod.granted) }} / {{ formatCreditsFromUnits(detail.creditPeriod.available) }} 积分</span></div>
                <div class="pb-fact-box"><span class="pb-fact-label">预约 / 实耗</span><span class="pb-fact-value">{{ formatCreditsFromUnits(detail.creditPeriod.reserved) }} / {{ formatCreditsFromUnits(detail.creditPeriod.consumed) }} 积分</span></div>
              </div>
            </div>
            <div v-else class="pb-muted-empty">未关联积分周期</div>
          </section>

          <section class="pb-drawer-section">
            <h4 class="pb-section-title">对账差异</h4>
            <ul v-if="detail.reconciliationDiffs.length" class="pb-plain-list">
              <li v-for="diff in detail.reconciliationDiffs" :key="diff.id">
                <span>{{ diff.reason }} · {{ diff.month }} · {{ dispositionLabel(diff.disposition) }}</span>
                <span>差额 {{ formatCreditsFromUnits(diff.diffUnits) }} 积分 · {{ diff.diffBps }} bps</span>
                <span class="pb-muted">创建 {{ formatTimestamp(diff.createdAt) }}{{ diff.refundLedgerId ? " · 退款流水 " + diff.refundLedgerId : "" }}</span>
              </li>
            </ul>
            <div v-else class="pb-muted-empty">无对账差异</div>
          </section>
        </template>
      </div>
    </dialog>
  </Teleport>
</template>

<style src="./platform-billing.css"></style>
