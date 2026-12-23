<script setup lang="ts">
import { computed, ref } from "vue";
import { currentShanghaiMonth, formatMonthLabel, shiftMonth } from "./platform-billing-format.ts";
import BillingOverviewTab from "./BillingOverviewTab.vue";
import BillingOrdersCallsTab from "./BillingOrdersCallsTab.vue";
import BillingRiskTab from "./BillingRiskTab.vue";
import "./platform-billing.css";

const props = defineProps<{
  capabilities: readonly string[];
}>();
const emit = defineEmits<{
  expired: [error: unknown];
  notify: [message: string];
}>();

type MainTab = "overview" | "orders-calls" | "risk";
const tabs: ReadonlyArray<{ id: MainTab; label: string }> = [
  { id: "overview", label: "毛利总览" },
  { id: "orders-calls", label: "订单与调用" },
  { id: "risk", label: "风控与审计" },
];

const canAdmin = computed(() => props.capabilities.includes("PLATFORM_PERMISSION_WRITE"));
const month = ref(currentShanghaiMonth());
const mainTab = ref<MainTab>("overview");
const forbidden = ref(false);
const reloadSignal = ref(0);
const resetToken = ref(0);
const monthLabel = computed(() => formatMonthLabel(month.value));

function stepMonth(delta: number) {
  month.value = shiftMonth(month.value, delta);
}

function resetMonth() {
  month.value = currentShanghaiMonth();
}

function refresh() {
  reloadSignal.value++;
}

function onForbidden() {
  forbidden.value = true;
}

function retryAfterForbidden() {
  forbidden.value = false;
  resetToken.value++;
  reloadSignal.value++;
}
</script>

<template>
  <section class="platform-billing-page" aria-label="账务与毛利">
    <header class="pb-header">
      <div class="pb-title">
        <h1>账务与毛利</h1>
        <p class="pb-subtitle">查看平台月度收入、成本与毛利，核对订单、Token 调用及实时风控。</p>
      </div>
      <div class="pb-header-actions">
        <div class="pb-month-stepper" role="group" aria-label="月份切换">
          <button type="button" class="pb-month-btn" aria-label="上个月" @click="stepMonth(-1)">‹</button>
          <span class="pb-month-label" aria-live="polite">{{ monthLabel }}</span>
          <button type="button" class="pb-month-btn" aria-label="下个月" @click="stepMonth(1)">›</button>
          <button type="button" class="pb-month-current" @click="resetMonth">本月</button>
        </div>
        <button v-if="canAdmin && !forbidden" type="button" class="pb-refresh" @click="refresh">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
          刷新
        </button>
      </div>
    </header>

    <div v-if="!canAdmin" class="pb-alert" role="alert">
      <span>仅平台管理员可以访问账务与毛利。</span>
    </div>

    <div v-else-if="forbidden" class="pb-alert" role="alert">
      <span>当前账号的平台管理员权限已被撤销，无法继续访问账务与毛利。</span>
      <button type="button" class="pb-retry" @click="retryAfterForbidden">重新验证权限</button>
    </div>

    <template v-else>
      <div class="pb-tabs" role="tablist" aria-label="账务与毛利视图">
        <button
          v-for="tab in tabs"
          :id="'pb-tab-' + tab.id"
          :key="tab.id"
          type="button"
          role="tab"
          class="pb-tab"
          :class="{ 'is-active': mainTab === tab.id }"
          :aria-selected="mainTab === tab.id"
          :aria-controls="'pb-panel-' + tab.id"
          :tabindex="mainTab === tab.id ? 0 : -1"
          @click="mainTab = tab.id"
          @keydown.right.prevent="mainTab = tab.id === tabs[0].id ? tabs[1].id : tab.id === tabs[1].id ? tabs[2].id : tabs[0].id"
          @keydown.left.prevent="mainTab = tab.id === tabs[0].id ? tabs[2].id : tab.id === tabs[1].id ? tabs[0].id : tabs[1].id"
        >{{ tab.label }}</button>
      </div>
      <div :id="'pb-panel-' + mainTab" class="pb-tab-panel" role="tabpanel" :aria-labelledby="'pb-tab-' + mainTab">
        <BillingOverviewTab
          v-if="mainTab === 'overview'"
          :key="'overview:' + month + ':' + resetToken"
          :month="month"
          :reload-signal="reloadSignal"
          @expired="emit('expired', $event)"
          @notify="emit('notify', $event)"
          @forbidden="onForbidden"
        />
        <BillingOrdersCallsTab
          v-else-if="mainTab === 'orders-calls'"
          :key="'orders-calls:' + month + ':' + resetToken"
          :month="month"
          :reload-signal="reloadSignal"
          @expired="emit('expired', $event)"
          @notify="emit('notify', $event)"
          @forbidden="onForbidden"
        />
        <BillingRiskTab
          v-else
          :key="'risk:' + resetToken"
          :reload-signal="reloadSignal"
          @expired="emit('expired', $event)"
          @notify="emit('notify', $event)"
          @forbidden="onForbidden"
        />
      </div>
    </template>
  </section>
</template>

<style src="./platform-billing.css"></style>
