<script setup lang="ts">
import { computed } from "vue";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import { formatBytes } from "./billing-entitlements.ts";
import { divideMinorRounded, parseUnsignedDecimal, planSavingsMinor } from "./billing-precision.ts";
import type { BillingPlan } from "./billing-types.ts";
import { billingPanelContext } from "./use-billing-subject.ts";

const {
  ownerKind, saving, openingOrder, loading, canManage, credits, errors, subscription,
  plans, quote, hasFuturePeriod, money, interval, intervalName, yearlySavingsMinor,
  hasYearlySavings, availablePlans, planId, createOrder, ownerName,
} = billingPanelContext.use();

const purchasable = computed(() =>
  canManage.value && !hasFuturePeriod.value && Boolean(subscription.value && quote.value),
);
const visiblePlans = computed(() => canManage.value ? availablePlans.value : plans.value ?? []);

function savings(plan: BillingPlan) {
  return planSavingsMinor(plan.monthlyPriceMinor, plan.yearlyPriceMinor) ?? 0n;
}

function hasSavings(plan: BillingPlan) {
  return savings(plan) > 0n;
}

const annualOffer = computed(() => {
  const catalog = availablePlans.value;
  const first = catalog.find(hasSavings);
  if (!first) return "";
  const monthly = parseUnsignedDecimal(first.monthlyPriceMinor);
  if (monthly === null || monthly <= 0n) return "年付优惠";
  const discount = savings(first);
  if (discount % monthly !== 0n) return "年付优惠";
  const months = discount / monthly;
  return months > 0n && catalog.every(plan => {
    const planMonthly = parseUnsignedDecimal(plan.monthlyPriceMinor);
    return planMonthly !== null && planMonthly > 0n && savings(plan) === months * planMonthly;
  }) ? `省 ${months} 个月` : "年付优惠";
});

function planFeatures(plan: BillingPlan) {
  const features = [`每月 ${credits.format(plan.monthlyCredits)} 积分`];
  const entitlements = plan.entitlements;
  if (entitlements) {
    features.push(entitlements.syncEnabled
      ? `云同步 ${formatBytes(entitlements.storageLimitBytes)} · ${entitlements.historyRetentionDays} 天版本历史`
      : "云同步未启用");
    if (entitlements.seatLimit !== null && parseUnsignedDecimal(entitlements.seatLimit) !== null) {
      features.push(`${entitlements.seatLimit} 个团队席位`);
    }
  }
  return features;
}

function moveSelection(event: KeyboardEvent, index: number) {
  let step: number;
  switch (event.key) {
    case "ArrowLeft":
    case "ArrowUp":
      step = -1;
      break;
    case "ArrowRight":
    case "ArrowDown":
      step = 1;
      break;
    default:
      return;
  }

  const group = (event.currentTarget as HTMLButtonElement).parentElement;
  const cards = group?.querySelectorAll<HTMLButtonElement>('button[role="radio"]');
  if (!cards?.length || cards.length === 1) return;
  event.preventDefault();
  const next = cards[(index + step + cards.length) % cards.length];
  if (!next?.dataset.planId) return;
  planId.value = next.dataset.planId;
  next.focus();
}
</script>
<template>
  <section class="billing-card billing-catalog" aria-label="套餐">
    <div class="billing-card-head">
      <div>
        <h3>{{ !canManage ? "套餐说明" : subscription?.currentPeriod ? "续费套餐" : "开通订阅" }}</h3>
        <p v-if="purchasable" class="billing-card-sub">
          归属主体：{{ ownerKind === "USER" ? `个人账号（${ownerName}）` : `团队（${ownerName}）` }}
        </p>
      </div>
      <div v-if="purchasable" class="billing-segmented" role="group" aria-label="付款周期">
        <button
          type="button"
          data-interval="MONTH"
          :aria-pressed="interval === 'MONTH'"
          :class="{ 'is-active': interval === 'MONTH' }"
          :disabled="saving"
          @click="interval = 'MONTH'"
        >月付</button>
        <button
          type="button"
          data-interval="YEAR"
          :aria-pressed="interval === 'YEAR'"
          :class="{ 'is-active': interval === 'YEAR' }"
          :disabled="saving"
          @click="interval = 'YEAR'"
        >
          年付
          <span v-if="annualOffer" class="billing-save-tag">{{ annualOffer }}</span>
        </button>
      </div>
    </div>

    <div class="billing-catalog-body">
      <LoadingSkeleton v-if="loading.has('catalog')" variant="billing-catalog" embedded label="正在读取套餐…" />
      <div v-else-if="errors.catalog" class="billing-issue" role="alert">
        <span>{{ errors.catalog.message }}</span>
        <button type="button" @click="errors.catalog.retry">重试套餐</button>
      </div>
      <template v-else-if="plans">
        <div v-if="canManage && hasFuturePeriod" class="billing-future-locked">
          <p>已购买下期服务，可在下期生效后继续续费。如需更换周期，可在下方订单列表中对未生效的续费订单申请退款。</p>
        </div>
        <p v-else-if="!visiblePlans.length" class="billing-empty-desc">
          {{ canManage && subscription?.currentPeriod ? "当前套餐暂无可续费报价。" : "暂无可售套餐。" }}
        </p>
        <div
          v-else-if="purchasable || !canManage"
          class="billing-plan-grid"
          :class="{ 'is-single': visiblePlans.length === 1 }"
          :role="purchasable ? 'radiogroup' : undefined"
          :aria-label="purchasable ? '选择套餐' : undefined"
        >
          <component
            :is="purchasable ? 'button' : 'article'"
            v-for="(plan, index) in visiblePlans"
            :key="plan.planId"
            class="billing-plan-card"
            :class="{
              'is-selected': purchasable && plan.planId === quote?.planId,
              'is-team': ownerKind === 'TENANT',
              'is-readonly': !purchasable,
            }"
            v-bind="purchasable ? {
              type: 'button',
              role: 'radio',
              'aria-checked': plan.planId === quote?.planId,
              'data-plan-id': plan.planId,
              tabindex: plan.planId === quote?.planId ? 0 : -1,
              disabled: saving,
            } : {}"
            v-on="purchasable ? {
              click: () => planId = plan.planId,
              keydown: (event: KeyboardEvent) => moveSelection(event, index),
            } : {}"
          >
            <span class="billing-plan-card-head">
              <strong class="billing-plan-card-name">{{ plan.name }}</strong>
              <span v-if="purchasable && visiblePlans.length > 1" class="billing-plan-radio" aria-hidden="true">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3.5 8.3 6.5 11.3 12.5 4.8" />
                </svg>
              </span>
            </span>
            <span v-if="purchasable" class="billing-plan-price">
              <strong>{{ money(interval === "MONTH" ? plan.monthlyPriceMinor : plan.yearlyPriceMinor, plan.currency) }}</strong>
              <span>{{ interval === "MONTH" ? "/ 月" : "/ 年" }}</span>
              <span v-if="interval === 'YEAR' && hasSavings(plan)">
                折合 {{ money(divideMinorRounded(plan.yearlyPriceMinor, 12), plan.currency) }}/月
              </span>
            </span>
            <span v-else class="billing-plan-price">
              <span>月付 {{ money(plan.monthlyPriceMinor, plan.currency) }} · 年付 {{ money(plan.yearlyPriceMinor, plan.currency) }}</span>
              <span v-if="hasSavings(plan)" class="billing-save-tag">年付省 {{ money(savings(plan), plan.currency) }}</span>
            </span>
            <span class="billing-plan-features">
              <span v-for="(feature, featureIndex) in planFeatures(plan)" :key="feature" class="billing-plan-feature">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3.5 8.3 6.5 11.3 12.5 4.8" />
                </svg>
                <strong v-if="featureIndex === 0">{{ feature }}</strong>
                <span v-else>{{ feature }}</span>
              </span>
            </span>
          </component>
        </div>
      </template>
    </div>

    <form
      v-if="purchasable && subscription && quote && plans && !loading.has('catalog') && !errors.catalog"
      class="billing-checkout-bar"
      @submit.prevent="createOrder"
    >
      <div class="billing-checkout-summary">
        <div class="billing-checkout-amount">
          <span>应付</span>
          <strong>{{ money(interval === "MONTH" ? quote.monthlyPriceMinor : quote.yearlyPriceMinor, quote.currency) }}</strong>
          <span v-if="interval === 'YEAR' && hasYearlySavings" class="billing-save-tag">
            省 {{ money(yearlySavingsMinor, quote.currency) }}
          </span>
        </div>
        <span class="billing-checkout-meta">{{ quote.name }} · {{ intervalName(interval) }} · 每月 {{ credits.format(quote.monthlyCredits) }} 积分</span>
      </div>
      <button class="billing-primary" :class="{ 'is-team': ownerKind === 'TENANT' }" type="submit" :disabled="saving || Boolean(openingOrder)">
        {{ subscription.currentPeriod ? "创建续费订单" : "创建订单" }}
      </button>
    </form>
  </section>
</template>
