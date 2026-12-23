<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import { useAccountContext } from "../../shared/api/account-context.ts";
import {
  isCancelled,
  isForbidden,
  isSessionError,
  platformBillingErrorMessage,
  readOverview,
  readPricing,
} from "./platform-billing-api.ts";
import {
  budgetDirection,
  budgetDirectionLabel,
  costSourceLabel,
  formatBpsPercent,
  formatCreditsFromUnits,
  formatMicroCny,
  formatMoneyMinor,
  formatMultiplier,
  formatSignedMicroCny,
  formatSignedMoneyMinor,
  formatSignedTokens,
  formatTokens,
  formatTimestamp,
  overviewCostState,
  overviewCostStateLabel,
  sharePercent,
  statementCostDisplay,
  type OverviewCostState,
} from "./platform-billing-format.ts";
import type { BillingOverview, OverviewProvider, PricingSource } from "./platform-billing-types.ts";
import StatementDrawer from "./StatementDrawer.vue";
import PricingDrawer from "./PricingDrawer.vue";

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

const overview = shallowRef<BillingOverview | null>(null);
const pricing = shallowRef<PricingSource | null>(null);
const loading = ref(true);
const refreshing = ref(false);
const pricingLoading = ref(true);
const error = ref("");
const pricingError = ref("");
const statementOpen = ref(false);
const pricingOpen = ref(false);
const expanded = reactive(new Set<string>());
let readController: AbortController | undefined;
let pricingController: AbortController | undefined;
let mounted = true;

function handleFailure(cause: unknown): string {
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

async function loadOverview(): Promise<boolean> {
  readController?.abort();
  const controller = new AbortController();
  readController = controller;
  const initial = overview.value === null;
  if (initial) loading.value = true;
  else refreshing.value = true;
  error.value = "";
  try {
    const data = await readOverview(client, props.month, controller.signal);
    if (controller.signal.aborted || !mounted) return false;
    overview.value = data;
    return true;
  } catch (cause) {
    if (isCancelled(cause) || controller.signal.aborted || !mounted) return false;
    error.value = handleFailure(cause);
    return false;
  } finally {
    if (!controller.signal.aborted && mounted) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

async function loadPricing(): Promise<boolean> {
  pricingController?.abort();
  const controller = new AbortController();
  pricingController = controller;
  pricingLoading.value = true;
  pricingError.value = "";
  try {
    const data = await readPricing(client, controller.signal);
    if (controller.signal.aborted || !mounted) return false;
    pricing.value = data;
    return true;
  } catch (cause) {
    if (isCancelled(cause) || controller.signal.aborted || !mounted) return false;
    pricingError.value = handleFailure(cause);
    return false;
  } finally {
    if (!controller.signal.aborted && mounted) pricingLoading.value = false;
  }
}

async function retryOverview() {
  await loadOverview();
}

async function refreshForDrawer(): Promise<boolean> {
  return loadOverview();
}

async function retryPricing() {
  await loadPricing();
}

function openPricing() {
  pricingOpen.value = true;
  if (!pricing.value && !pricingLoading.value) void loadPricing();
}

function openStatement() {
  if (overview.value) statementOpen.value = true;
}

function toggleProvider(provider: string) {
  if (expanded.has(provider)) expanded.delete(provider);
  else expanded.add(provider);
}

const markup = computed(() => pricing.value
  ? formatMultiplier(pricing.value.markupMultiplier, pricing.value.markupBps)
  : "1.15");
const pricingLabel = computed(() => `当前定价（k = ${markup.value}）`);
const budgetDiff = computed(() => overview.value?.budgetTokens.diff ?? "0");
const budgetTone = computed(() => budgetDirection(budgetDiff.value));
const sourceState = computed<OverviewCostState>(() => overview.value
  ? overviewCostState(overview.value)
  : "EMPTY");
const sourceStateLabel = computed(() => overviewCostStateLabel(sourceState.value));
function providerStatement(provider: OverviewProvider) {
  return statementCostDisplay(provider.statementCostMinor, provider.currency);
}
const missingText = computed(() => {
  const list = overview.value?.missingProviders ?? [];
  return list.length ? `${list.length} 个渠道缺少月账单：${list.join("、")}` : "全部渠道已录入月账单";
});
const costSegments = computed(() => {
  const attribution = overview.value?.costAttribution;
  const total = overview.value?.totalCostMicroCny ?? "0";
  if (!attribution) return [];
  return [
    { key: "user", label: "用户成本", value: attribution.userCostMicroCny, tone: "user" },
    { key: "fault", label: "平台故障", value: attribution.platformFaultCostMicroCny, tone: "fault" },
    { key: "overrun", label: "超冻差额", value: attribution.holdOverrunMicroCny, tone: "overrun" },
  ].map(segment => ({ ...segment, width: sharePercent(segment.value, total) }));
});
const riskExposure = computed(() => overview.value?.costAttribution.abortRiskMicroCny ?? "0");
const riskExposureShare = computed(() => {
  const total = overview.value?.totalCostMicroCny ?? "0";
  return sharePercent(riskExposure.value, total);
});
const hasCostBreakdown = computed(() => {
  const total = overview.value?.totalCostMicroCny;
  const parsed = typeof total === "string" ? BigInt(total) : 0n;
  return parsed > 0n || (costSegments.value.some(segment => segment.width > 0));
});

watch(() => props.reloadSignal, () => {
  void loadOverview();
  void loadPricing();
});
watch(() => props.month, () => {
  expanded.clear();
  void loadOverview();
});

onMounted(() => {
  void loadOverview();
  void loadPricing();
});
onBeforeUnmount(() => {
  mounted = false;
  readController?.abort();
  pricingController?.abort();
});
</script>

<template>
  <div class="pb-overview">
    <div v-if="loading && !overview" class="pb-loading-card" role="status" aria-live="polite">
      <span class="pb-loading-title">正在读取毛利总览…</span>
      <div class="pb-skeleton-grid">
        <span v-for="i in 4" :key="i" class="pb-skeleton-block" aria-hidden="true" />
      </div>
      <div class="pb-skeleton-lines" aria-hidden="true">
        <span v-for="i in 3" :key="i" class="pb-skeleton-line" />
      </div>
    </div>

    <template v-else-if="overview">
      <div class="pb-overview-actions">
        <div class="pb-source-row">
          <template v-if="overview.hasData">
            <span class="pb-source-badge" :data-source="sourceState">{{ sourceStateLabel }}</span>
            <span v-if="overview.estimated" class="pb-estimate-banner" role="status">{{ missingText }}</span>
            <span v-else class="pb-source-note">{{ missingText }}</span>
          </template>
          <span v-else class="pb-source-note pb-source-empty" data-source="EMPTY">无账务数据</span>
          <span v-if="refreshing" class="pb-refreshing" role="status">正在刷新…</span>
        </div>
        <div class="pb-hero-actions">
          <button type="button" class="pb-btn pb-open-pricing" @click="openPricing">{{ pricingLabel }}</button>
          <button type="button" class="pb-btn pb-btn-primary pb-open-statement" @click="openStatement">录入月账单</button>
        </div>
      </div>

      <div v-if="error" class="pb-alert" role="alert">
        <span>{{ error }}</span>
        <button type="button" class="pb-retry" @click="retryOverview">重试</button>
      </div>

      <div v-if="!overview.hasData" class="pb-empty-state pb-overview-empty">
        <div class="pb-empty-title">本月暂无账务数据</div>
        <div class="pb-empty-desc">{{ month }} 尚未产生订单收入、调用成本或渠道账单。可切换月份查看其他月账务。</div>
      </div>

      <template v-else>
        <div class="pb-kpi-grid">
          <article class="pb-kpi-card" data-kpi="net-revenue">
            <span class="pb-kpi-label">净收入</span>
            <strong class="pb-kpi-value">{{ formatSignedMoneyMinor(overview.revenue.netRevenueMinor, overview.currency) }}</strong>
            <span class="pb-kpi-sub">
              毛收入 {{ formatMoneyMinor(overview.revenue.grossRevenueMinor, overview.currency) }} ·
              退款 {{ formatMoneyMinor(overview.revenue.refundMinor, overview.currency) }} ·
              手续费 {{ formatMoneyMinor(overview.revenue.paymentFeeMinor, overview.currency) }}
            </span>
            <span class="pb-kpi-meta">AI 收入 {{ formatMoneyMinor(overview.revenue.aiRevenueMinor, overview.currency) }}</span>
          </article>
          <article class="pb-kpi-card" data-kpi="total-cost">
            <span class="pb-kpi-label">总成本</span>
            <strong class="pb-kpi-value">{{ formatMicroCny(overview.totalCostMicroCny) }}</strong>
            <span class="pb-kpi-sub">成本来源：{{ costSourceLabel(overview.costSource) }}{{ overview.estimated ? "（暂估）" : "" }}</span>
            <span class="pb-kpi-meta">折合 {{ formatMoneyMinor(overview.totalCostMinor, overview.currency) }}</span>
          </article>
          <article class="pb-kpi-card" data-kpi="gross-margin" :class="{ 'is-below-target': overview.grossMarginBps !== null && overview.grossMarginBps < overview.targetMarginBps }">
            <span class="pb-kpi-label">毛利率</span>
            <strong class="pb-kpi-value">{{ formatBpsPercent(overview.grossMarginBps) }}</strong>
            <span class="pb-kpi-sub">
              {{ overview.grossMarginBps === null
                ? "净收入不大于 0，暂不可计算"
                : `目标 ≥ ${formatBpsPercent(overview.targetMarginBps)}（${overview.targetMarginBps} bps）` }}
            </span>
            <span class="pb-kpi-meta">净收益 {{ formatSignedMicroCny(overview.netProfitMicroCny) }}</span>
          </article>
          <article class="pb-kpi-card" data-kpi="budget-diff" :class="{ 'is-negative': overview.budgetTokens.overBudget }">
            <span class="pb-kpi-label">预算 Token 差</span>
            <strong class="pb-kpi-value">{{ formatSignedTokens(overview.budgetTokens.diff) }}</strong>
            <span class="pb-kpi-sub">
              实际 {{ formatTokens(overview.budgetTokens.actualTotalTokens) }} ·
              预估 {{ formatTokens(overview.budgetTokens.estimatedTotalTokens) }}
            </span>
            <span class="pb-kpi-meta pb-budget-tag" :data-direction="budgetTone">{{ budgetDirectionLabel(budgetTone) }}（实际 − 预估）</span>
          </article>
        </div>

        <section class="pb-card pb-breakdown-card" aria-label="成本拆解">
          <div class="pb-card-head">
            <div>
              <h2>成本拆解</h2>
              <p class="pb-card-sub">故障与超冻属于采购成本归因；断流风险为独立风险敞口，不重复计入总成本。</p>
            </div>
          </div>
          <div v-if="hasCostBreakdown" class="pb-cost-breakdown" role="img" aria-label="成本归因占比">
            <span
              v-for="segment in costSegments"
              :key="segment.key"
              class="pb-cost-segment"
              :class="'is-' + segment.tone"
              :style="{ width: segment.width + '%' }"
              :title="segment.label + ' ' + formatMicroCny(segment.value)"
            />
          </div>
          <div v-else class="pb-muted-empty">暂无成本归因数据</div>
          <div class="pb-cost-legend">
            <div v-for="segment in costSegments" :key="segment.key" class="pb-legend-item" :data-segment="segment.key">
              <span class="pb-legend-dot" :class="'is-' + segment.tone" aria-hidden="true" />
              <span class="pb-legend-label">{{ segment.label }}</span>
              <strong class="pb-legend-value">{{ formatMicroCny(segment.value) }}</strong>
            </div>
            <div class="pb-legend-item is-risk" data-segment="risk">
              <span class="pb-legend-dot is-risk" aria-hidden="true" />
              <span class="pb-legend-label">断流风险敞口</span>
              <strong class="pb-legend-value">{{ formatMicroCny(riskExposure) }}</strong>
              <span class="pb-legend-note">风险敞口 {{ riskExposureShare }}%</span>
            </div>
          </div>
        </section>

        <section class="pb-card pb-provider-card" aria-label="渠道与模型成本">
          <div class="pb-card-head">
            <div>
              <h2>渠道与模型</h2>
              <p class="pb-card-sub">展开渠道可查看模型级用量、预算 Token 差与估算成本来源。</p>
            </div>
          </div>
          <div v-if="overview.providers.length" class="console-table-wrap pb-table-wrap">
            <table class="console-table pb-table pb-provider-table">
              <thead>
                <tr>
                  <th>渠道</th>
                  <th class="is-numeric">调用数</th>
                  <th>成本来源</th>
                  <th class="is-numeric">预估成本</th>
                  <th class="is-numeric">生效成本</th>
                  <th>成本归因</th>
                  <th class="is-numeric">预算 Token 差</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <template v-for="provider in overview.providers" :key="provider.provider">
                  <tr class="pb-provider-row" :data-provider="provider.provider">
                    <td>
                      <strong class="pb-provider-name">{{ provider.provider }}</strong>
                      <span v-if="provider.missingStatement" class="pb-missing-badge">缺少月账单</span>
                      <span v-else-if="provider.note" class="pb-provider-note">{{ provider.note }}</span>
                    </td>
                    <td class="is-numeric">{{ provider.callCount }}</td>
                    <td>
                      <span class="pb-source-badge" :data-source="provider.costSource">{{ costSourceLabel(provider.costSource) }}</span>
                      <span v-if="provider.statementCostMinor !== null" class="pb-cell-sub">
                        账单 {{ providerStatement(provider).amount }}
                        <span
                          v-if="providerStatement(provider).currencyMark"
                          class="pb-currency-mark"
                          :data-currency="provider.currency ?? ''"
                        >{{ providerStatement(provider).currencyMark }}</span>
                      </span>
                    </td>
                    <td class="is-numeric">{{ formatMicroCny(provider.estimatedCostMicroCny) }}</td>
                    <td class="is-numeric">{{ formatMicroCny(provider.effectiveCostMicroCny) }}</td>
                    <td>
                      <div class="pb-attribution-list">
                        <span>用户 {{ formatMicroCny(provider.userCostMicroCny) }}</span>
                        <span>故障 {{ formatMicroCny(provider.platformFaultCostMicroCny) }}</span>
                        <span>超冻 {{ formatMicroCny(provider.holdOverrunMicroCny) }}</span>
                        <span>风险 {{ formatMicroCny(provider.abortRiskMicroCny) }}</span>
                      </div>
                    </td>
                    <td class="is-numeric" :class="'pb-diff-' + budgetDirection(provider.budgetTokenDiff)">
                      {{ formatSignedTokens(provider.budgetTokenDiff) }}
                    </td>
                    <td>
                      <button
                        type="button"
                        class="pb-btn pb-btn-small pb-expand-btn"
                        :aria-expanded="expanded.has(provider.provider)"
                        :aria-controls="'pb-models-' + provider.provider"
                        @click="toggleProvider(provider.provider)"
                      >{{ expanded.has(provider.provider) ? "收起模型" : "展开模型" }}</button>
                    </td>
                  </tr>
                  <tr v-if="expanded.has(provider.provider)" :id="'pb-models-' + provider.provider" class="pb-models-row">
                    <td colspan="8">
                      <div v-if="provider.models.length" class="console-table-wrap pb-model-wrap">
                        <table class="console-table pb-table pb-model-table">
                          <thead>
                            <tr>
                              <th>模型</th>
                              <th class="is-numeric">调用数</th>
                              <th class="is-numeric">预估 Token</th>
                              <th class="is-numeric">实际 Token</th>
                              <th class="is-numeric">预算 Token 差</th>
                              <th class="is-numeric">采购成本</th>
                              <th class="is-numeric">实扣积分</th>
                              <th>成本来源</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr v-for="model in provider.models" :key="model.model" class="pb-model-row" :data-model="model.model">
                              <td><strong>{{ model.model }}</strong></td>
                              <td class="is-numeric">{{ model.callCount }}</td>
                              <td class="is-numeric">{{ formatTokens(model.estimatedTotalTokens) }}</td>
                              <td class="is-numeric">{{ formatTokens(model.actualTotalTokens) }}</td>
                              <td class="is-numeric" :class="'pb-diff-' + budgetDirection(model.budgetTokenDiff)">{{ formatSignedTokens(model.budgetTokenDiff) }}</td>
                              <td class="is-numeric">{{ formatMicroCny(model.costMicroCny) }}</td>
                              <td class="is-numeric">{{ formatCreditsFromUnits(model.billedUnits) }} 积分</td>
                              <td>
                                <span class="pb-source-badge" data-source="ESTIMATED_ROLLUP">估算来源</span>
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                      <div v-else class="pb-muted-empty">该渠道暂无模型级聚合记录</div>
                    </td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
          <div v-else class="pb-empty-state pb-compact">
            <div class="pb-empty-title">该月份暂无渠道成本</div>
            <div class="pb-empty-desc">产生托管 AI 调用或录入渠道月账单后，成本归因会显示在这里。</div>
          </div>
        </section>

        <footer class="pb-meta">
          <span>聚合更新时间：{{ formatTimestamp(overview.aggregationUpdatedAt) }}</span>
          <span>定价版本：{{ overview.pricingVersion }}</span>
          <span>目标毛利：{{ formatBpsPercent(overview.targetMarginBps) }}</span>
          <span v-if="overview.rollupCursor">聚合游标：{{ overview.rollupCursor.lastSeq }}（{{ formatTimestamp(overview.rollupCursor.updatedAt) }}）</span>
        </footer>
      </template>
    </template>

    <div v-else-if="error" class="pb-alert" role="alert">
      <span>{{ error }}</span>
      <button type="button" class="pb-retry" @click="retryOverview">重试</button>
    </div>

    <div v-else class="pb-empty-state">
      <div class="pb-empty-title">暂无账务数据</div>
      <div class="pb-empty-desc">未能读取当前月份的毛利总览。</div>
    </div>

    <StatementDrawer
      v-if="statementOpen && overview"
      :month="month"
      :providers="overview.providers"
      :refresh-overview="refreshForDrawer"
      @close="statementOpen = false"
      @notify="emit('notify', $event)"
      @expired="emit('expired', $event)"
      @forbidden="emit('forbidden')"
    />

    <PricingDrawer
      v-if="pricingOpen"
      :pricing="pricing"
      :loading="pricingLoading"
      :error="pricingError"
      :retry="retryPricing"
      @close="pricingOpen = false"
    />
  </div>
</template>

<style src="./platform-billing.css"></style>
