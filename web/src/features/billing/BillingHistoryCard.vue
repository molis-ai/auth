<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { useAccountContext } from "../../shared/api/account-context.ts";
import { groupLedger, statusKey, taskInfo, purposeKey, modelName, type Amounts } from "./usage.ts";
import type { BillingOrder } from "./billing-types.ts";
import InfoTip from "../../shared/components/InfoTip.vue";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import { billingPanelContext } from "./use-billing-subject.ts";

const { ownerKind, saving, openingOrder, loading, canReadOrders, canManage, credits, localTime, errors, money, intervalName, orderLabels, orderFilters, orderFilter, orderRows, filteredOrders, nextOrders, nextLedger, activeHistoryTab, historyTab, openOrder, ledger, orders, read, visibleLedger, ledgerChanges, ledgerHeadlineDelta, ledgerLabels, orderRefundDisplay, orderPlanName, viewerId } = billingPanelContext.use();

const rows = computed(() => groupLedger(visibleLedger.value).map(row => ({
  ...row, info: row.entry.usage ? taskInfo(row.entry.usage) : null,
})));
const expanded = ref(new Set<string>());
const showActor = computed(() => ownerKind === "TENANT" && canReadOrders.value);
const labels = {
  "type-task": "任务执行",
  "type-document": "文档处理",
  "type-summary": "内容摘要",
  "type-title": "标题生成",
  "type-memory": "记忆管理",
  "type-review": "结果检查",
  "type-system": "系统辅助",
  "type-other": "其他",
  "detail-missing": "暂无任务详情",
  "detail-chat": "回复本次提问",
  "detail-task": "执行任务步骤",
  "detail-document": "整理所选资料",
  "detail-summary": "提炼内容要点",
  "detail-memory": "整理或查找记忆",
  "detail-system": "辅助处理当前操作",
  "conversation": "AI 对话",
  "auto-title": "自动生成标题",
  "extract-memory": "提取记忆",
  "compact-memory": "整理记忆",
  "risk-check": "操作风险检查",
  "review-result": "检查任务结果",
  "parse-date": "识别日期",
  "model-call": "模型调用",
  "in-progress": "处理中",
  "expired-part": "到期失效",
  "fully-returned": "全额返还",
  "settled-cost": "已结算",
};
function toggle(id: string) {
  if (!expanded.value.delete(id)) expanded.value.add(id);
}
function exact(units: string) {
  if (!/^-?\d+$/u.test(units)) return "—";
  const digits = units.replace("-", "").padStart(9, "0");
  const fraction = digits.slice(-8).replace(/0+$/u, "");
  return (units.startsWith("-") ? "−" : "") + digits.slice(0,-8) + (fraction ? "." + fraction : "");
}
function actual(a: Amounts) {
  return a.reserved !== "0" && a.settled === "0" ? "待结算" : exact(a.settled);
}

const { notify } = useAccountContext();
const details = ref<HTMLDialogElement>();
const selectedOrder = ref<BillingOrder>();
let detailsTrigger: HTMLElement | null = null;
function compactTime(timestamp: number) {
  return localTime(timestamp).split("（", 1)[0];
}
function showDetails(order: BillingOrder, event: MouseEvent) {
  detailsTrigger = event.currentTarget as HTMLElement;
  selectedOrder.value = order;
  void nextTick(() => details.value?.showModal());
}
function closeDetails() {
  selectedOrder.value = undefined;
  detailsTrigger?.focus();
  detailsTrigger = null;
}
async function copyOrder(id: string) {
  try {
    await navigator.clipboard.writeText(id);
    notify("已复制订单号");
  } catch {
    notify("暂时无法复制，请选中订单号手动复制。");
  }
}
</script>
<template>
  <section class="billing-card billing-history-card">
    <div class="billing-tabs-bar">
      <div class="billing-label-with-tip">
        <div class="billing-tabs" role="tablist" aria-label="账务明细">
          <button
            v-if="canReadOrders"
            type="button"
            role="tab"
            class="billing-tab"
            :class="{ 'is-active': activeHistoryTab === 'orders' }"
            :aria-selected="activeHistoryTab === 'orders'"
            @click="historyTab = 'orders'"
          >
            订单
            <span class="billing-tab-count">{{ orderRows.length }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="billing-tab"
            :class="{ 'is-active': activeHistoryTab === 'ledger' }"
            :aria-selected="activeHistoryTab === 'ledger'"
            @click="historyTab = 'ledger'"
          >
            {{ ownerKind === "TENANT" && !canReadOrders ? "我的团队积分用量" : "积分流水" }}
            <span class="billing-tab-count">{{ rows.length }}</span>
          </button>
        </div>
        <InfoTip
          label="什么是积分流水"
          text="同一任务的预扣、返还和实际消耗合并展示。预扣是暂时冻结的积分，结算后未使用且有效的部分会返还。团队普通成员只查看本人发起的消耗明细。"
        />
      </div>
      <div v-if="activeHistoryTab === 'orders' && orderRows.length > 0" class="billing-filter-pills" role="group" aria-label="按订单状态筛选">
        <button
          v-for="[key, label] in orderFilters"
          :key="key"
          type="button"
          class="billing-filter-pill"
          :class="{ 'is-active': orderFilter === key }"
          @click="orderFilter = key"
        >
          {{ label }}
        </button>
      </div>
    </div>

    <!-- Orders Tab Content -->
    <section v-if="canReadOrders && activeHistoryTab === 'orders'" class="billing-orders" aria-label="订单">
      <div v-if="filteredOrders.length" class="console-table-wrap is-scrollable billing-order-table" tabindex="0" role="region" aria-label="订单列表">
        <table class="console-table">
          <thead><tr><th>套餐与周期</th><th class="is-numeric">金额</th><th>状态</th><th>时间</th><th>订单号</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="order in filteredOrders" :key="order.id" class="billing-order">
              <td><strong>{{ orderPlanName(order) }} · {{ intervalName(order.interval) }}</strong><small class="table-secondary">每月 {{ credits.format(order.monthlyCredits) }} 积分</small></td>
              <td class="is-numeric">{{ money(order.amountMinor, order.currency) }}</td>
              <td><span class="billing-order-status" :data-status="order.status"><span class="billing-pill-dot" aria-hidden="true" />{{ orderLabels[order.status] }}</span></td>
              <td>{{ compactTime(order.createdAt) }}<small v-if="order.servicePeriod" class="table-secondary">服务至 {{ compactTime(order.servicePeriod.endsAt) }}</small></td>
              <td><span class="is-monospace is-truncated" :title="order.id">{{ order.id }}</span></td>
              <td>
                <button type="button" class="billing-action-detail" @click="showDetails(order, $event)">详情</button>
                <div v-if="canManage && (order.status === 'PENDING_PAYMENT' || orderRefundDisplay(order) !== 'NONE' || openingOrder === order.id)" class="billing-order-actions">
                  <button v-if="order.status === 'PENDING_PAYMENT'" type="button" class="billing-action-primary" :disabled="saving || Boolean(openingOrder)" @click="openOrder('mock-pay', order.id)">继续付款</button>
                  <button v-if="orderRefundDisplay(order) === 'REFUNDABLE'" type="button" class="billing-action-danger" :disabled="saving || Boolean(openingOrder)" @click="openOrder('refund', order.id)">申请退款</button>
                  <template v-else-if="orderRefundDisplay(order) === 'ACTIVE_LOCKED'">
                    <button type="button" class="billing-action-danger billing-action-refund-locked" disabled aria-disabled="true" title="已生效月份不可退">申请退款</button>
                    <span class="billing-refund-note">已生效月份不可退</span>
                  </template>
                  <span v-if="openingOrder === order.id" class="billing-loading" role="status">正在核对订单…</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <dialog ref="details" class="billing-dialog billing-order-detail" aria-label="订单详情" @close="closeDetails" @click.self="details?.close()">
        <div v-if="selectedOrder">
          <header class="billing-row-heading"><h3>订单详情</h3><button type="button" @click="details?.close()">关闭</button></header>
          <dl class="billing-facts billing-order-facts">
            <div><dt>订单号</dt><dd class="billing-mono">{{ selectedOrder.id }} <button type="button" @click="copyOrder(selectedOrder.id)">复制订单号</button></dd></div>
            <div><dt>下单时间</dt><dd>{{ localTime(selectedOrder.createdAt) }}</dd></div>
            <div v-if="selectedOrder.status === 'PENDING_PAYMENT' || selectedOrder.status === 'EXPIRED'"><dt>付款截止</dt><dd>{{ localTime(selectedOrder.paymentExpiresAt) }}</dd></div>
            <div v-if="selectedOrder.paidAt !== null"><dt>支付时间</dt><dd>{{ localTime(selectedOrder.paidAt) }}</dd></div>
            <div v-if="selectedOrder.servicePeriod"><dt>服务开始</dt><dd>{{ localTime(selectedOrder.servicePeriod.startsAt) }}</dd></div>
            <div v-if="selectedOrder.servicePeriod"><dt>服务结束</dt><dd>{{ localTime(selectedOrder.servicePeriod.endsAt) }}</dd></div>
            <div v-if="selectedOrder.refundedAt !== null"><dt>退款时间</dt><dd>{{ localTime(selectedOrder.refundedAt) }}</dd></div>
            <div v-if="selectedOrder.status === 'REFUNDED'"><dt>退款金额</dt><dd>{{ money(selectedOrder.amountMinor, selectedOrder.currency) }}</dd></div>
          </dl>
        </div>
      </dialog>
      <LoadingSkeleton v-if="loading.has('orders')" class="billing-padded" variant="billing-table" :rows="orderRows.length ? 2 : 3" label="正在读取订单…" />
      <div v-else-if="errors.orders" class="billing-issue billing-padded" role="alert">
        <span>{{ errors.orders.message }}</span>
        <button type="button" @click="errors.orders.retry">重试订单</button>
      </div>
      <div v-else-if="nextOrders" class="billing-more-wrap">
        <p v-if="!filteredOrders.length">当前已加载订单中无匹配项</p>
        <button type="button" @click="read('orders', orders.more)">加载更多订单</button>
      </div>
      <div v-else-if="orderRows.length === 0" class="billing-empty-state">
        <p class="billing-empty-title">暂无订单</p>
        <p v-if="canManage" class="billing-empty-desc">创建订阅或续费订单后，可在此继续付款或对尚未生效的订单申请退款。</p>
      </div>
      <div v-else-if="filteredOrders.length === 0" class="billing-empty-state">
        <p class="billing-empty-title">当前筛选下暂无订单</p>
        <p class="billing-empty-desc">可切换上方状态标签查看其它订单记录。</p>
      </div>
    </section>

    <!-- Credit Ledger Tab Content -->
    <section v-if="activeHistoryTab === 'ledger'" class="billing-ledger" aria-label="积分流水">
      <div v-if="visibleLedger.length" class="console-table-wrap is-scrollable billing-ledger-table" tabindex="0" role="region" aria-label="积分流水列表">
        <table class="console-table">
          <thead><tr><th>任务类型 / 任务详情</th><th class="is-numeric">预扣</th><th class="is-numeric">已返还</th><th class="is-numeric">实际消耗</th><th v-if="showActor">操作者</th></tr></thead>
          <tbody>
            <template v-for="{ entry, calls, totals, info } in rows" :key="entry.id">
              <tr class="billing-entry">
                <td>
                  <button type="button" class="task-toggle" :aria-expanded="expanded.has(entry.id)" @click="toggle(entry.id)">
                    <span aria-hidden="true">{{ expanded.has(entry.id) ? "⌄" : "›" }}</span>
                    <span v-if="totals && entry.usage && info">
                      <strong>{{ labels[info.label] }}</strong>
                      {{ totals.count === 1 ? modelName(entry.usage) : " · " + totals.count + " 次调用" }}
                      <span class="task-detail">{{ info.title || labels[info.fallback] }}</span>
                      <small>{{ compactTime(totals.startedAt) }} · {{ labels[statusKey(totals)] }}
                        <template v-if="totals.expired !== '0'"> {{ exact(totals.expired) }}</template>
                      </small>
                    </span>
                    <span v-else>{{ ledgerLabels[entry.kind] }} · {{ ledgerHeadlineDelta(entry).text }}<small>{{ compactTime(entry.occurredAt) }}</small></span>
                  </button>
                </td>
                <td class="is-numeric">{{ totals ? exact(totals.amount) : "—" }}</td>
                <td class="is-numeric returned">{{ totals ? exact(totals.released) : "—" }}</td>
                <td class="is-numeric"><strong>{{ totals ? actual(totals) : (entry.kind === "CONSUME" || entry.kind === "SETTLE") ? exact(entry.deltaConsumed) : "—" }}</strong></td>
                <td v-if="showActor">{{ entry.actorUserId ? (entry.actorUserId === viewerId ? "本人" : "其他成员") : "系统" }}</td>
              </tr>
              <template v-if="expanded.has(entry.id)">
                <tr v-for="(call, index) in calls" :key="index" class="call-line">
                  <td>
                    {{ labels[purposeKey(call)] }} · {{ modelName(call) }}
                    <small v-if="call.input !== null">输入 {{ call.input }} / 输出 {{ call.output }} tokens {{ call.source === "FALLBACK_ESTIMATE" ? "（估算）" : "" }}</small>
                    <small>{{ compactTime(call.startedAt) }}<template v-if="call.reserved === '0'"> → {{ compactTime(call.updatedAt) }}</template></small>
                  </td>
                  <td class="is-numeric">{{ exact(call.amount) }}</td>
                  <td class="is-numeric returned">{{ exact(call.released) }}</td>
                  <td class="is-numeric">{{ actual(call) }}</td>
                  <td v-if="showActor"></td>
                </tr>
                <tr class="call-line"><td :colspan="showActor ? 5 : 4">
                  <small v-if="!totals">{{ ledgerChanges(entry) }}</small>
                  <small v-if="totals && totals.reserved !== '0'">待结算 {{ exact(totals.reserved) }} 积分</small>
                  <small v-if="totals && totals.count > calls.length">金额已含全部调用。加载更多流水可查看其余明细。</small>
                  <small>关联编号 {{ entry.usage?.taskId || entry.referenceId || entry.id }}</small>
                </td></tr>
              </template>
            </template>
          </tbody>
        </table>
      </div>
      <LoadingSkeleton v-if="loading.has('ledger') || !visibleLedger.length && loading.has('balance')" class="billing-padded" variant="billing-table" :rows="visibleLedger.length ? 2 : 3" label="正在读取流水…" />
      <div v-else-if="errors.ledger" class="billing-issue billing-padded" role="alert">
        <span>{{ errors.ledger.message }}</span>
        <button type="button" @click="errors.ledger.retry">重试流水</button>
      </div>
      <div v-else-if="nextLedger" class="billing-more-wrap">
        <button type="button" @click="read('ledger', ledger.more)">加载更多流水</button>
      </div>
      <div v-else-if="visibleLedger.length === 0" class="billing-empty-state">
        <p class="billing-empty-title">暂无流水</p>
        <p class="billing-empty-desc">产生月度额度变动或任务消耗后，所有积分明细将记录于此。</p>
      </div>
    </section>
  </section>
</template>

<style scoped>
.billing-entry:has(.task-toggle[aria-expanded="false"]) > td { padding-block:1px; }
.billing-ledger .task-toggle { display:flex; align-items:center; gap:10px; padding:5px 0; text-align:left; color:inherit; background:none; border:0; font:inherit; cursor:pointer; }
.task-toggle > span:last-child { min-width:0; }
.task-detail { display:block; margin:3px 0; max-width:32ch; overflow-wrap:anywhere; white-space:normal; font-size:13px; line-height:1.45; }
.task-toggle > span:first-child { color:#6b7280; font-size:18px; width:14px; }
.billing-ledger small { display:block; color:#626773; margin-top:3px; font-size:12px; white-space:normal; overflow-wrap:anywhere; }
.billing-ledger .is-numeric { font-variant-numeric:tabular-nums; text-align:right; }
.billing-ledger .returned { color:#167458; }
.billing-ledger .call-line td { background:#f8fafc; font-size:13px; }
.billing-ledger .call-line td:first-child { padding-inline-start:38px; }
</style>
