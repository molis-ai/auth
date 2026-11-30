<script lang="ts">
export type SkeletonVariant =
  | "shell"
  | "page"
  | "workspace"
  | "table"
  | "section"
  | "list"
  | "rows"
  | "media";
</script>

<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(defineProps<{
  variant?: SkeletonVariant;
  label?: string;
  rows?: number;
  status?: boolean;
}>(), {
  variant: "page",
  label: "正在加载…",
  status: true,
});

const rowCount = computed(() => {
  if (props.rows && props.rows > 0) return props.rows;
  if (props.variant === "table") return 5;
  if (props.variant === "list") return 4;
  return 3;
});

const sectionWidths = ["42%", "92%", "78%", "64%", "86%"];
const listPrimaryWidths = ["68%", "56%", "74%", "62%", "70%"];
const listSecondaryWidths = ["48%", "62%", "44%", "54%", "40%"];
</script>

<template>
  <div class="sk-root" :role="status ? 'status' : undefined" aria-busy="true">
    <span class="sk-sr-only">{{ label }}</span>

    <div v-if="variant === 'shell'" class="sk-shell" aria-hidden="true">
      <aside class="sk-shell-sidebar">
        <div class="sk-shell-brand">
          <span class="sk-bone is-block" style="width: 28px; height: 28px;" />
          <span class="sk-bone" style="width: 84px; height: 18px;" />
        </div>
        <div class="sk-shell-nav">
          <div class="sk-shell-group">
            <span class="sk-bone" style="width: 44px; height: 11px; margin: 0 8px 4px;" />
            <span v-for="i in 5" :key="'w-' + i" class="sk-bone is-block" style="width: 100%; height: 34px;" />
          </div>
          <div class="sk-shell-group">
            <span class="sk-bone" style="width: 56px; height: 11px; margin: 0 8px 4px;" />
            <span v-for="i in 3" :key="'p-' + i" class="sk-bone is-block" style="width: 100%; height: 34px;" />
          </div>
        </div>
        <div class="sk-shell-footer">
          <span class="sk-bone is-circle" style="width: 32px; height: 32px;" />
          <div class="sk-list-copy">
            <span class="sk-bone" style="width: 72%; height: 12px;" />
            <span class="sk-bone" style="width: 90%; height: 10px;" />
          </div>
        </div>
      </aside>
      <div class="sk-shell-main">
        <div class="sk-page">
          <div class="sk-page-head">
            <span class="sk-bone" style="width: 148px; height: 24px;" />
            <span class="sk-bone" style="width: 260px; height: 13px;" />
          </div>
          <div class="sk-card">
            <div class="sk-card-row">
              <span class="sk-bone" style="width: 132px; height: 16px;" />
              <span class="sk-bone is-pill" style="width: 68px; height: 22px;" />
            </div>
            <span class="sk-bone" style="width: 88%; height: 13px;" />
            <span class="sk-bone is-block" style="width: 100%; height: 40px;" />
            <span class="sk-bone is-block" style="width: 72%; height: 40px;" />
          </div>
          <div class="sk-card">
            <span class="sk-bone" style="width: 116px; height: 16px;" />
            <span class="sk-bone" style="width: 94%; height: 13px;" />
            <span class="sk-bone" style="width: 64%; height: 13px;" />
          </div>
        </div>
      </div>
    </div>

    <div v-else-if="variant === 'page'" class="sk-page" aria-hidden="true">
      <div class="sk-page-head">
        <span class="sk-bone" style="width: 140px; height: 24px;" />
        <span class="sk-bone" style="width: 240px; height: 13px;" />
      </div>
      <div class="sk-card">
        <div class="sk-card-row">
          <span class="sk-bone" style="width: 128px; height: 16px;" />
          <span class="sk-bone is-pill" style="width: 64px; height: 22px;" />
        </div>
        <span class="sk-bone" style="width: 86%; height: 13px;" />
        <span class="sk-bone is-block" style="width: 100%; height: 40px;" />
        <span class="sk-bone is-block" style="width: 76%; height: 40px;" />
      </div>
      <div class="sk-card">
        <span class="sk-bone" style="width: 112px; height: 16px;" />
        <span class="sk-bone" style="width: 92%; height: 13px;" />
        <span class="sk-bone" style="width: 68%; height: 13px;" />
      </div>
    </div>

    <div v-else-if="variant === 'workspace'" class="sk-workspace" aria-hidden="true">
      <div class="sk-workspace-rail">
        <span class="sk-bone" style="width: 96px; height: 22px;" />
        <span class="sk-bone is-block" style="width: 100%; height: 36px;" />
        <div class="sk-list">
          <div v-for="i in 4" :key="i" class="sk-list-item">
            <span class="sk-bone is-circle" style="width: 30px; height: 30px;" />
            <div class="sk-list-copy">
              <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
              <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '11px' }" />
            </div>
          </div>
        </div>
      </div>
      <div class="sk-workspace-detail">
        <div class="sk-page-head">
          <span class="sk-bone" style="width: 180px; height: 24px;" />
          <span class="sk-bone" style="width: 280px; height: 13px;" />
        </div>
        <div class="sk-card">
          <div class="sk-card-row">
            <span class="sk-bone" style="width: 132px; height: 16px;" />
            <span class="sk-bone is-pill" style="width: 72px; height: 24px;" />
          </div>
          <span class="sk-bone" style="width: 90%; height: 13px;" />
          <span class="sk-bone" style="width: 72%; height: 13px;" />
          <span class="sk-bone" style="width: 54%; height: 13px;" />
        </div>
        <div class="sk-card">
          <span class="sk-bone" style="width: 120px; height: 16px;" />
          <span class="sk-bone" style="width: 95%; height: 13px;" />
          <span class="sk-bone" style="width: 78%; height: 13px;" />
        </div>
      </div>
    </div>

    <div v-else-if="variant === 'table'" class="sk-table" aria-hidden="true">
      <div class="sk-table-filters">
        <span class="sk-bone is-block" style="width: 180px; height: 34px;" />
        <span class="sk-bone is-block" style="width: 120px; height: 34px;" />
        <span class="sk-bone is-block" style="width: 110px; height: 34px;" />
      </div>
      <div class="sk-table-box">
        <div class="sk-table-head">
          <span class="sk-bone" style="width: 60%; height: 12px;" />
          <span class="sk-bone" style="width: 55%; height: 12px;" />
          <span class="sk-bone" style="width: 50%; height: 12px;" />
          <span class="sk-bone" style="width: 65%; height: 12px;" />
        </div>
        <div v-for="i in rowCount" :key="i" class="sk-table-row">
          <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '14px' }" />
          <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '14px' }" />
          <span class="sk-bone" style="width: 72%; height: 14px;" />
          <span class="sk-bone is-pill" style="width: 58px; height: 20px;" />
        </div>
      </div>
    </div>

    <div v-else-if="variant === 'list'" class="sk-list" aria-hidden="true">
      <div v-for="i in rowCount" :key="i" class="sk-list-item">
        <span class="sk-bone is-circle" style="width: 28px; height: 28px;" />
        <div class="sk-list-copy">
          <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
          <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '11px' }" />
        </div>
      </div>
    </div>

    <div v-else-if="variant === 'rows'" class="sk-rows" aria-hidden="true">
      <div v-for="i in rowCount" :key="i" class="sk-row-line">
        <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '14px' }" />
        <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '13px' }" />
        <span class="sk-bone is-pill" style="width: 64px; height: 20px;" />
      </div>
    </div>

    <div v-else-if="variant === 'media'" class="sk-bone sk-media" aria-hidden="true" />

    <div v-else class="sk-section" aria-hidden="true">
      <span
        v-for="i in rowCount"
        :key="i"
        class="sk-bone"
        :style="{
          width: sectionWidths[(i - 1) % sectionWidths.length],
          height: i === 1 ? '16px' : '13px',
        }"
      />
    </div>
  </div>
</template>
