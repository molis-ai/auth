<script setup lang="ts">
import { nextTick, ref } from "vue";
import { useAccountContext } from "../../shared/api/account-context.ts";
import type { BillingOrder } from "./billing-types.ts";
import InfoTip from "../../shared/components/InfoTip.vue";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import { billingPanelContext } from "./use-billing-subject.ts";

const { ownerKind, saving, openingOrder, loading, canReadOrders, canManage, credits, localTime, errors, money, intervalName, orderLabels, orderFilters, orderFilter, orderRows, filteredOrders, nextOrders, nextLedger, activeHistoryTab, historyTab, openOrder, ledger, orders, read, visibleLedger, ledgerChanges, ledgerHeadlineDelta, ledgerLabels, orderRefundDisplay, orderPlanName, viewerId } = billingPanelContext.use();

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
            <span class="billing-tab-count">{{ visibleLedger.length }}</span>
          </button>
        </div>
        <InfoTip
          label="什么是积分流水"
          text="记录积分发放、暂扣、结算、退回和到期清零等变动。团队普通成员只查看本人发起的消耗明细。"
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
          <thead><tr><th>类型</th><th>变动明细</th><th class="is-numeric">净变动</th><th>时间</th><th v-if="ownerKind === 'TENANT' && canReadOrders">操作者</th><th>关联引用</th></tr></thead>
          <tbody>
            <tr v-for="entry in visibleLedger" :key="entry.id" class="billing-entry">
              <td><span class="billing-ledger-kind" :data-kind="entry.kind">{{ ledgerLabels[entry.kind] }}</span></td>
              <td class="billing-entry-deltas">{{ ledgerChanges(entry) }}</td>
              <td class="is-numeric"><strong class="billing-entry-headline" :data-tone="ledgerHeadlineDelta(entry).tone">{{ ledgerHeadlineDelta(entry).text }}</strong></td>
              <td>{{ compactTime(entry.occurredAt) }}</td>
              <td v-if="ownerKind === 'TENANT' && canReadOrders">{{ entry.actorUserId ? (entry.actorUserId === viewerId ? "本人" : "其他成员") : "系统" }}</td>
              <td><span v-if="entry.referenceId" class="is-monospace is-truncated" :title="entry.referenceId">{{ entry.referenceId }}</span><span v-else>—</span></td>
            </tr>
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
