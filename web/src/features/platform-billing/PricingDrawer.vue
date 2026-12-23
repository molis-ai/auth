<script setup lang="ts">
import { computed } from "vue";
import { formatBpsPercent, formatMicroCny, formatMultiplier } from "./platform-billing-format.ts";
import type { PricingSource } from "./platform-billing-types.ts";
import { usePlatformDrawer } from "./use-platform-drawer.ts";
import "./platform-billing.css";

const props = defineProps<{
  pricing: PricingSource | null;
  loading: boolean;
  error: string;
  retry: () => Promise<unknown>;
}>();
const emit = defineEmits<{ close: [] }>();

const { dialog, closeButton, trapTab, closeOutside, cancel } = usePlatformDrawer(
  () => emit("close"),
);
const multiplier = computed(() => props.pricing
  ? formatMultiplier(props.pricing.markupMultiplier, props.pricing.markupBps)
  : "—");
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="pb-drawer pb-drawer-pricing"
      aria-labelledby="pb-pricing-title"
      @keydown.tab="trapTab"
      @cancel="cancel"
      @click="closeOutside"
    >
      <header class="pb-drawer-head">
        <div class="pb-drawer-head-copy">
          <div class="pb-drawer-title-row">
            <h3 id="pb-pricing-title">当前定价（k = {{ multiplier }}）</h3>
            <span v-if="pricing" class="pb-pill">v{{ pricing.pricingVersion }}</span>
          </div>
          <p class="pb-drawer-sub">平台托管模型的采购成本单价、加价倍率与默认输出限制。</p>
        </div>
        <button type="button" class="pb-drawer-close" aria-label="关闭定价详情" ref="closeButton" @click="emit('close')">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </header>

      <div class="pb-drawer-body">
        <div v-if="loading && !pricing" class="pb-drawer-loading" role="status">正在读取定价源…</div>
        <template v-else-if="pricing">
          <section class="pb-drawer-section">
            <h4 class="pb-section-title">定价参数</h4>
            <div class="pb-fact-grid">
              <div class="pb-fact-box"><span class="pb-fact-label">定价版本</span><span class="pb-fact-value">{{ pricing.pricingVersion }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">币种</span><span class="pb-fact-value">{{ pricing.currency }}</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">目标毛利</span><span class="pb-fact-value">{{ formatBpsPercent(pricing.targetMarginBps) }}（{{ pricing.targetMarginBps }} bps）</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">加价倍率</span><span class="pb-fact-value">k = {{ multiplier }}（{{ pricing.markupBps }} bps）</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">单位换算</span><span class="pb-fact-value">1 micro_cny = {{ pricing.unitsPerMicroCny }} 最小单位</span></div>
              <div class="pb-fact-box"><span class="pb-fact-label">单价单位</span><span class="pb-fact-value pb-mono">{{ pricing.priceUnit }}</span></div>
            </div>
          </section>

          <section class="pb-drawer-section">
            <h4 class="pb-section-title">模型单价与输出限制</h4>
            <div class="console-table-wrap pb-table-wrap">
              <table class="console-table pb-table pb-pricing-table">
                <thead>
                  <tr>
                    <th>模型</th>
                    <th class="is-numeric">命中输入</th>
                    <th class="is-numeric">未命中输入</th>
                    <th class="is-numeric">输出</th>
                    <th class="is-numeric">默认输出上限</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="model in pricing.models" :key="model.model" :data-model="model.model">
                    <td><strong>{{ model.model }}</strong></td>
                    <td class="is-numeric">
                      {{ formatMicroCny(model.inputHitMicroCnyPerMillion) }} / 百万 Token
                      <small class="pb-cell-sub">{{ model.inputHitMicroCnyPerMillion }} micro_cny</small>
                    </td>
                    <td class="is-numeric">
                      {{ formatMicroCny(model.inputMissMicroCnyPerMillion) }} / 百万 Token
                      <small class="pb-cell-sub">{{ model.inputMissMicroCnyPerMillion }} micro_cny</small>
                    </td>
                    <td class="is-numeric">
                      {{ formatMicroCny(model.outputMicroCnyPerMillion) }} / 百万 Token
                      <small class="pb-cell-sub">{{ model.outputMicroCnyPerMillion }} micro_cny</small>
                    </td>
                    <td class="is-numeric">{{ model.maxOutputTokens.toLocaleString("en-US") }} Token</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </template>

        <div v-else-if="error" class="pb-alert" role="alert">
          <span>{{ error }}</span>
          <button type="button" class="pb-retry" :disabled="loading" @click="retry()">重试</button>
        </div>
        <div v-else class="pb-empty-state pb-compact">
          <div class="pb-empty-title">暂无定价数据</div>
          <div class="pb-empty-desc">未能读取当前定价源，请稍后重试。</div>
        </div>
      </div>
    </dialog>
  </Teleport>
</template>

<style src="./platform-billing.css"></style>
