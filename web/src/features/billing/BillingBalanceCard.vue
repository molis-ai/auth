<script setup lang="ts">
import InfoTip from "../../shared/components/InfoTip.vue";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import { billingPanelContext } from "./use-billing-subject.ts";

const { ownerKind, loading, balance, credits, grantedCredits, reservedCredits, consumedCredits, creditPercent, hasGrantedCredits, hasReservedCredits, localTime, errors } = billingPanelContext.use();
</script>
<template>
  <section class="billing-card billing-balance" aria-label="可用余额">
    <div class="billing-card-head">
      <h3 class="billing-label-with-tip">
        可用积分
        <InfoTip
          align="start"
          label="什么是可用积分"
          text="用于 Molis 托管 AI 等按量服务，自带模型 Key 不消耗积分。积分按订阅月发放，未用完的部分在换期时重置。"
        />
      </h3>
      <span class="billing-card-meta">
        {{ balance?.currentCreditPeriod ? `本期到期：${localTime(balance.currentCreditPeriod.expiresAt)}` : "未激活月度额度" }}
      </span>
    </div>
    <LoadingSkeleton v-if="loading.has('balance')" variant="billing-balance" label="正在读取余额…" />
    <div v-else-if="errors.balance" class="billing-issue" role="alert">
      <span>{{ errors.balance.message }}</span>
      <button type="button" @click="errors.balance.retry">重试余额</button>
    </div>
    <template v-else-if="balance">
      <div class="billing-credit-strip">
        <div class="billing-credit-main">
          <p class="billing-feature billing-credit">{{ credits.format(balance.available) }} <span>积分</span></p>
          <div class="billing-meter-track" aria-hidden="true">
            <div class="billing-meter-fill" :class="{ 'is-team': ownerKind === 'TENANT' }" :style="{ width: `${creditPercent}%` }" />
          </div>
          <p class="billing-meter-caption">
            {{ hasGrantedCredits ? `本期剩余 ${creditPercent}%` : "开通套餐后按订阅月自动到账，换期自动重置" }}
          </p>
        </div>
        <div class="billing-credit-mini">
          <span>本期额度</span>
          <strong>{{ credits.format(grantedCredits) }}</strong>
        </div>
        <div class="billing-credit-mini">
          <span>本期已用</span>
          <strong>{{ credits.format(consumedCredits) }}</strong>
        </div>
      </div>
      <p v-if="hasReservedCredits" class="billing-reserved-note">
        <span>进行中任务暂扣 <strong>{{ credits.format(reservedCredits) }}</strong> 积分</span>
        <InfoTip
          align="start"
          label="什么是进行中任务暂扣"
          text="任务执行时会锁定预估积分，已发生的用量按实际结算。未用的部分释放后会退回仍有效的本期余额。"
        />
      </p>
      <dl v-if="balance.currentCreditPeriod" class="billing-facts billing-facts-inline">
        <div><dt>本期额度开始</dt><dd>{{ localTime(balance.currentCreditPeriod.startsAt) }}</dd></div>
        <div><dt>本期额度到期</dt><dd>{{ localTime(balance.currentCreditPeriod.expiresAt) }}</dd></div>
      </dl>
    </template>
  </section>
</template>
