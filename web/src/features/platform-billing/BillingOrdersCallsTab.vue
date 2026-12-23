<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useAccountContext } from "../../shared/api/account-context.ts";
import { cursorPagination } from "../../shared/api/cursor-collection.ts";
import TablePagination from "../../shared/components/TablePagination.vue";
import {
  callsPath,
  isCancelled,
  isForbidden,
  isSessionError,
  ordersPath,
  platformBillingErrorMessage,
} from "./platform-billing-api.ts";
import {
  attributionLabel,
  budgetDirection,
  formatCreditsFromUnits,
  formatMicroCny,
  formatMoneyMinor,
  formatSignedTokens,
  formatTimestamp,
  intervalLabel,
  orderStatusLabel,
  ownerSubjectLabel,
  usageSourceLabel,
} from "./platform-billing-format.ts";
import type { CallItem, OrderListItem, OrderStatus, OwnerKind, UsageSource } from "./platform-billing-types.ts";
import OrderDetailDrawer from "./OrderDetailDrawer.vue";
import CallDetailDrawer from "./CallDetailDrawer.vue";

const props = defineProps<{
  month: string;
  reloadSignal: number;
}>();
const emit = defineEmits<{
  expired: [error: unknown];
  notify: [message: string];
  forbidden: [];
}>();
const { client } = useAccountContext();

type SubTab = "orders" | "calls";
const activeSubTab = ref<SubTab>("orders");
let mounted = true;

const orderFilters: ReadonlyArray<{ value: OrderStatus | ""; label: string }> = [
  { value: "", label: "全部" },
  { value: "PAID", label: "已支付" },
  { value: "PENDING_PAYMENT", label: "待支付" },
  { value: "EXPIRED", label: "已过期" },
  { value: "REFUNDED", label: "已退款" },
];
const usageFilters: ReadonlyArray<{ value: UsageSource | ""; label: string }> = [
  { value: "", label: "全部" },
  { value: "OFFICIAL", label: "官方回执" },
  { value: "PARTIAL_OFFICIAL", label: "部分官方" },
  { value: "FALLBACK_ESTIMATE", label: "断流估算" },
  { value: "ZERO", label: "零费" },
];

const ordersCollection = cursorPagination<OrderListItem>(client);
const callsCollection = cursorPagination<CallItem>(client);
const orderQueryInput = ref("");
const appliedOrderQuery = ref("");
const orderStatus = ref<OrderStatus | "">("");
const ordersError = ref("");
const ordersInitial = ref(true);
const callsError = ref("");
const callsInitial = ref(true);
const callQueryInput = ref("");
const appliedCallQuery = ref("");
const callUsageSource = ref<UsageSource | "">("");
const callSubject = ref<{ ownerKind: OwnerKind; ownerId: string } | null>(null);
const selectedOrderId = ref("");
const selectedCallId = ref("");

const orderFiltered = computed(() => Boolean(appliedOrderQuery.value || orderStatus.value));
const callFiltered = computed(() => Boolean(appliedCallQuery.value || callUsageSource.value || callSubject.value));

function report(section: SubTab, cause: unknown) {
  if (isCancelled(cause)) return;
  if (isSessionError(cause)) {
    emit("expired", cause);
    return;
  }
  if (isForbidden(cause)) {
    emit("forbidden");
    return;
  }
  const message = platformBillingErrorMessage(cause);
  if (section === "orders") ordersError.value = message;
  else callsError.value = message;
}

function currentOrdersPath() {
  return ordersPath({
    month: props.month,
    status: orderStatus.value,
    q: appliedOrderQuery.value,
  });
}

function currentCallsPath() {
  return callsPath({
    month: props.month,
    q: appliedCallQuery.value,
    usageSource: callUsageSource.value,
    ownerKind: callSubject.value?.ownerKind ?? "",
    ownerId: callSubject.value?.ownerId ?? "",
  });
}

async function loadOrders() {
  ordersError.value = "";
  try {
    await ordersCollection.first(currentOrdersPath(), ordersCollection.size.value, { revalidate: true });
  } catch (cause) {
    report("orders", cause);
  } finally {
    if (mounted) ordersInitial.value = false;
  }
}

async function loadCalls() {
  callsError.value = "";
  try {
    await callsCollection.first(currentCallsPath(), callsCollection.size.value, { revalidate: true });
  } catch (cause) {
    report("calls", cause);
  } finally {
    if (mounted) callsInitial.value = false;
  }
}

function runOrderSearch() {
  appliedOrderQuery.value = orderQueryInput.value.trim();
  void loadOrders();
}

function clearOrderSearch() {
  orderQueryInput.value = "";
  appliedOrderQuery.value = "";
  void loadOrders();
}

function setOrderStatus(value: OrderStatus | "") {
  if (orderStatus.value === value) return;
  orderStatus.value = value;
  void loadOrders();
}

function resetOrderFilters() {
  orderQueryInput.value = "";
  appliedOrderQuery.value = "";
  orderStatus.value = "";
  void loadOrders();
}

async function orderPage(task: () => Promise<unknown> | unknown) {
  try {
    await task();
  } catch (cause) {
    report("orders", cause);
  }
}

async function callPage(task: () => Promise<unknown> | unknown) {
  try {
    await task();
  } catch (cause) {
    report("calls", cause);
  }
}

function runCallSearch() {
  appliedCallQuery.value = callQueryInput.value.trim();
  void loadCalls();
}

function clearCallSearch() {
  callQueryInput.value = "";
  appliedCallQuery.value = "";
  void loadCalls();
}

function setUsageSource(value: UsageSource | "") {
  if (callUsageSource.value === value) return;
  callUsageSource.value = value;
  void loadCalls();
}

function clearCallSubject() {
  if (!callSubject.value) return;
  callSubject.value = null;
  void loadCalls();
}

function resetCallFilters() {
  callQueryInput.value = "";
  appliedCallQuery.value = "";
  callUsageSource.value = "";
  callSubject.value = null;
  void loadCalls();
}

function switchSubTab(tab: SubTab) {
  if (activeSubTab.value === tab) return;
  activeSubTab.value = tab;
  if (tab === "orders") void loadOrders();
  else void loadCalls();
}

function openOrder(id: string) {
  selectedOrderId.value = id;
}

function openCall(attemptId: string) {
  selectedCallId.value = attemptId;
}

function onOrderUpdated() {
  void loadOrders();
}

function jumpToSubjectCalls(subject: { ownerKind: OwnerKind; ownerId: string }) {
  selectedOrderId.value = "";
  activeSubTab.value = "calls";
  callQueryInput.value = "";
  appliedCallQuery.value = "";
  callUsageSource.value = "";
  callSubject.value = subject;
  void loadCalls();
}

watch(() => props.reloadSignal, () => {
  if (activeSubTab.value === "orders") void loadOrders();
  else void loadCalls();
});

onMounted(() => {
  void loadOrders();
});
onBeforeUnmount(() => {
  mounted = false;
  ordersCollection.clear();
  callsCollection.clear();
});
</script>

<template>
  <div class="pb-orders-calls">
    <div class="pb-subtabs" role="tablist" aria-label="订单与调用视图">
      <button
        type="button"
        role="tab"
        class="pb-subtab"
        :class="{ 'is-active': activeSubTab === 'orders' }"
        :aria-selected="activeSubTab === 'orders'"
        @click="switchSubTab('orders')"
      >付费订单</button>
      <button
        type="button"
        role="tab"
        class="pb-subtab"
        :class="{ 'is-active': activeSubTab === 'calls' }"
        :aria-selected="activeSubTab === 'calls'"
        @click="switchSubTab('calls')"
      >Token 调用与预算差</button>
    </div>

    <section v-if="activeSubTab === 'orders'" class="pb-orders" aria-label="付费订单">
      <form class="pb-toolbar" role="search" @submit.prevent="runOrderSearch">
        <div class="pb-search-box">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
          </svg>
          <input
            v-model="orderQueryInput"
            class="pb-search-input"
            type="search"
            maxlength="128"
            aria-label="搜索订单"
            placeholder="搜索订单号、主体、套餐或支付编号…"
          />
        </div>
        <button type="submit" class="pb-btn pb-search-btn">搜索</button>
        <button
          v-if="orderQueryInput || appliedOrderQuery"
          type="button"
          class="pb-btn pb-btn-ghost pb-clear-search"
          @click="clearOrderSearch"
        >清除搜索</button>
        <div class="pb-filter-pills" role="group" aria-label="按订单状态筛选">
          <button
            v-for="option in orderFilters"
            :key="option.value || 'ALL'"
            type="button"
            class="pb-filter-pill"
            :class="{ 'is-active': orderStatus === option.value }"
            :aria-pressed="orderStatus === option.value"
            :data-status-filter="option.value || 'ALL'"
            @click="setOrderStatus(option.value)"
          >{{ option.label }}</button>
        </div>
      </form>

      <div v-if="ordersError" class="pb-alert" role="alert">
        <span>{{ ordersError }}</span>
        <button type="button" class="pb-retry" @click="loadOrders">重试</button>
      </div>

      <div v-if="ordersInitial && !ordersCollection.items.value.length" class="pb-loading-card" role="status">
        <span class="pb-loading-title">正在读取订单…</span>
        <span class="pb-skeleton-line" aria-hidden="true" />
        <span class="pb-skeleton-line" aria-hidden="true" />
        <span class="pb-skeleton-line" aria-hidden="true" />
      </div>

      <section v-else-if="ordersCollection.items.value.length" class="pb-card pb-table-card">
        <div v-if="ordersCollection.loading.value" class="pb-refreshing" role="status">正在刷新订单…</div>
        <div class="console-table-wrap is-scrollable pb-table-wrap" tabindex="0" role="region" aria-label="订单列表">
          <table class="console-table pb-table pb-orders-table">
            <thead>
              <tr>
                <th>订单号</th>
                <th>主体</th>
                <th>套餐 / 周期</th>
                <th>状态</th>
                <th class="is-numeric">金额</th>
                <th class="is-numeric">成本 / 调用</th>
                <th>创建时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="order in ordersCollection.items.value"
                :key="order.id"
                class="pb-order-row"
                :data-order="order.id"
              >
                <td>
                  <span class="is-monospace pb-id-text" :title="order.id">{{ order.id }}</span>
                  <span v-if="order.providerPaymentId" class="pb-cell-sub">{{ order.paymentProvider }} · {{ order.providerPaymentId }}</span>
                </td>
                <td>
                  <span>{{ ownerSubjectLabel(order.ownerKind, order.ownerId) }}</span>
                  <span class="pb-cell-sub">下单人 {{ order.actorUserId }}</span>
                </td>
                <td>
                  <span>{{ order.planId }} · {{ intervalLabel(order.interval) }}</span>
                  <span class="pb-cell-sub">版本 v{{ order.planVersion }} · {{ formatCreditsFromUnits(order.monthlyCredits) }} 积分/月</span>
                </td>
                <td>
                  <span class="pb-status-pill" :data-status="order.status">{{ orderStatusLabel(order.status) }}</span>
                  <span v-if="order.refundable" class="pb-pill is-success pb-refundable-tag">可退款</span>
                </td>
                <td class="is-numeric">{{ formatMoneyMinor(order.amountMinor, order.currency) }}</td>
                <td class="is-numeric">
                  {{ formatMicroCny(order.costRollup.costMicroCny) }}
                  <span class="pb-cell-sub">{{ order.costRollup.callCount }} 次调用</span>
                </td>
                <td>{{ formatTimestamp(order.createdAt) }}</td>
                <td class="pb-row-actions">
                  <button type="button" class="pb-btn pb-btn-small pb-row-action pb-order-detail" @click="openOrder(order.id)">查看详情</button>
                  <button type="button" class="pb-btn pb-btn-small pb-btn-ghost pb-order-calls" @click="jumpToSubjectCalls({ ownerKind: order.ownerKind, ownerId: order.ownerId })">查看调用</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <TablePagination
          menu-id="pb-orders-size"
          label="订单分页"
          unit="条"
          :sizes="[10, 20, 50]"
          :size="ordersCollection.size.value"
          :page="ordersCollection.page.value"
          :has-next="ordersCollection.hasNext.value"
          :busy="ordersCollection.loading.value"
          :count-text="'本页 ' + ordersCollection.items.value.length + ' 条'"
          @previous="orderPage(ordersCollection.previous)"
          @next="orderPage(ordersCollection.next)"
          @resize="limit => orderPage(() => ordersCollection.resize(limit))"
        />
      </section>

      <div v-else-if="!ordersError" class="pb-empty-state">
        <div class="pb-empty-title">{{ orderFiltered ? "没有符合条件的订单" : "该月份暂无订单" }}</div>
        <div class="pb-empty-desc">
          {{ orderFiltered ? "请调整搜索关键词或状态筛选条件。" : "该月份尚未产生付费订单，可切换月份查看其他记录。" }}
        </div>
        <button v-if="orderFiltered" type="button" class="pb-btn pb-reset-filters" @click="resetOrderFilters">重置筛选</button>
      </div>
    </section>

    <section v-else class="pb-calls" aria-label="Token 调用与预算差">
      <div v-if="callSubject" class="pb-subject-chip">
        <span>主体筛选：{{ ownerSubjectLabel(callSubject.ownerKind, callSubject.ownerId) }}</span>
        <button type="button" class="pb-btn pb-btn-small pb-clear-subject" @click="clearCallSubject">清除主体筛选</button>
      </div>
      <form class="pb-toolbar" role="search" @submit.prevent="runCallSearch">
        <div class="pb-search-box">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
          </svg>
          <input
            v-model="callQueryInput"
            class="pb-search-input"
            type="search"
            maxlength="128"
            aria-label="搜索调用"
            placeholder="搜索调用 ID、主体、订单、任务或上游请求 ID…"
          />
        </div>
        <button type="submit" class="pb-btn pb-search-btn">搜索</button>
        <button
          v-if="callQueryInput || appliedCallQuery"
          type="button"
          class="pb-btn pb-btn-ghost pb-clear-search"
          @click="clearCallSearch"
        >清除搜索</button>
        <div class="pb-filter-pills" role="group" aria-label="按计量来源筛选">
          <button
            v-for="option in usageFilters"
            :key="option.value || 'ALL'"
            type="button"
            class="pb-filter-pill"
            :class="{ 'is-active': callUsageSource === option.value }"
            :aria-pressed="callUsageSource === option.value"
            :data-usage-filter="option.value || 'ALL'"
            @click="setUsageSource(option.value)"
          >{{ option.label }}</button>
        </div>
      </form>
      <p class="pb-budget-hint">预算 Token 差 = 实际总 Token − 预估总 Token；正值表示超出估算预算，负数表示低于估算；预估用量由调用前保守估算提供。</p>

      <div v-if="callsError" class="pb-alert" role="alert">
        <span>{{ callsError }}</span>
        <button type="button" class="pb-retry" @click="loadCalls">重试</button>
      </div>

      <div v-if="callsInitial && !callsCollection.items.value.length" class="pb-loading-card" role="status">
        <span class="pb-loading-title">正在读取 Token 调用…</span>
        <span class="pb-skeleton-line" aria-hidden="true" />
        <span class="pb-skeleton-line" aria-hidden="true" />
        <span class="pb-skeleton-line" aria-hidden="true" />
      </div>

      <section v-else-if="callsCollection.items.value.length" class="pb-card pb-table-card">
        <div v-if="callsCollection.loading.value" class="pb-refreshing" role="status">正在刷新调用记录…</div>
        <div class="console-table-wrap is-scrollable pb-table-wrap" tabindex="0" role="region" aria-label="调用列表">
          <table class="console-table pb-table pb-calls-table">
            <thead>
              <tr>
                <th>调用 ID</th>
                <th>主体 / 操作者</th>
                <th>渠道 / 模型</th>
                <th>任务 / 提示词</th>
                <th>计量来源 / 归因</th>
                <th class="is-numeric">预算 Token 差</th>
                <th class="is-numeric">冻结 / 实扣</th>
                <th class="is-numeric">成本</th>
                <th>发生时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="call in callsCollection.items.value"
                :key="call.attemptId"
                class="pb-call-row"
                :data-attempt="call.attemptId"
              >
                <td>
                  <span class="is-monospace pb-id-text" :title="call.attemptId">{{ call.attemptId }}</span>
                  <span v-if="call.upstreamRequestId" class="pb-cell-sub">上游 {{ call.upstreamRequestId }}</span>
                </td>
                <td>
                  <span>{{ ownerSubjectLabel(call.ownerKind, call.ownerId) }}</span>
                  <span class="pb-cell-sub">操作者 {{ call.actorUserId }}</span>
                </td>
                <td>
                  <span>{{ call.provider }}</span>
                  <span class="pb-cell-sub">{{ call.model }}</span>
                </td>
                <td>
                  <span>{{ call.taskId ?? "—" }}</span>
                  <span class="pb-cell-sub">{{ call.promptId }}</span>
                </td>
                <td>
                  <span class="pb-pill is-neutral">{{ usageSourceLabel(call.usageSource) }}</span>
                  <span class="pb-pill is-neutral">{{ attributionLabel(call.attribution) }}</span>
                </td>
                <td class="is-numeric" :class="'pb-diff-' + budgetDirection(call.budgetTokenDiff)">{{ formatSignedTokens(call.budgetTokenDiff) }}</td>
                <td class="is-numeric">
                  冻结 {{ formatCreditsFromUnits(call.reservedUnits) }}
                  <span class="pb-cell-sub">实扣 {{ formatCreditsFromUnits(call.billedUnits) }} 积分</span>
                </td>
                <td class="is-numeric">{{ formatMicroCny(call.costMicroCny) }}</td>
                <td>{{ formatTimestamp(call.occurredAt) }}</td>
                <td>
                  <button type="button" class="pb-btn pb-btn-small pb-row-action pb-call-detail" @click="openCall(call.attemptId)">查看详情</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <TablePagination
          menu-id="pb-calls-size"
          label="调用分页"
          unit="条"
          :sizes="[10, 20, 50]"
          :size="callsCollection.size.value"
          :page="callsCollection.page.value"
          :has-next="callsCollection.hasNext.value"
          :busy="callsCollection.loading.value"
          :count-text="'本页 ' + callsCollection.items.value.length + ' 条'"
          @previous="callPage(callsCollection.previous)"
          @next="callPage(callsCollection.next)"
          @resize="limit => callPage(() => callsCollection.resize(limit))"
        />
      </section>

      <div v-else-if="!callsError" class="pb-empty-state">
        <div class="pb-empty-title">{{ callFiltered ? "没有符合条件的调用记录" : "该月份暂无 Token 调用" }}</div>
        <div class="pb-empty-desc">
          {{ callFiltered ? "请调整搜索关键词、计量来源或主体筛选条件。" : "该月份尚未发生托管 AI 计费调用。" }}
        </div>
        <button v-if="callFiltered" type="button" class="pb-btn pb-reset-filters" @click="resetCallFilters">重置筛选</button>
      </div>
    </section>

    <OrderDetailDrawer
      v-if="selectedOrderId"
      :order-id="selectedOrderId"
      @close="selectedOrderId = ''"
      @updated="onOrderUpdated"
      @jump-subject="jumpToSubjectCalls"
      @notify="emit('notify', $event)"
      @expired="emit('expired', $event)"
      @forbidden="emit('forbidden')"
    />

    <CallDetailDrawer
      v-if="selectedCallId"
      :attempt-id="selectedCallId"
      @close="selectedCallId = ''"
      @notify="emit('notify', $event)"
      @expired="emit('expired', $event)"
      @forbidden="emit('forbidden')"
    />
  </div>
</template>

<style src="./platform-billing.css"></style>
