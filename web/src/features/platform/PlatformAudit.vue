<script setup lang="ts">
import "./platform-primitives.css";
import { lazyComponent } from "../../shared/components/lazy-component.ts";
const AuditEventDrawer = lazyComponent(() => import("./AuditEventDrawer.vue"), { silent: true });
import PlatformAuditTable from "./PlatformAuditTable.vue";
import PlatformAuditFilters from "./PlatformAuditFilters.vue";
import PlatformAuditCategories from "./PlatformAuditCategories.vue";
import { platformAuditContext, usePlatformAudit, type Props, type Events } from "./use-platform-audit.ts";

const props = defineProps<Props>();
const emit = defineEmits<Events>();
const state = usePlatformAudit(props, emit);
platformAuditContext.provide(state);
const { hasTenantRead, tenantScope, scopedName, selectedEvent, allEvents, succeededCount, deniedCount, busy, message, load } = state;
</script>

<template>
  <section class="platform-audit-page" data-console-layout="rail" data-console-flush>
    <div class="pa-shell pm-shell">
      <!-- Left Category Rail (244px) -->
      <PlatformAuditCategories />

      <!-- Right Workbench -->
      <div class="pa-workbench pm-detail">
        <div class="pa-workbench-inner pm-detail-inner">
          <header class="pa-hero-head pm-selected-head">
            <div>
              <h2>平台审计日志</h2>
              <p class="pa-hero-sub">查看谁在何时做了哪些管理操作。选择一条记录可查看变更详情。</p>
            </div>
            <div class="pa-hero-actions pm-hero-actions">
              <button type="button" class="pa-btn pa-btn-secondary pm-button" :disabled="busy" @click="load(true)">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <path d="M21 3v6h-6" />
                </svg>
                刷新日志
              </button>
            </div>
          </header>

          <div v-if="message" class="pa-alert pm-alert" role="alert">
            <span>{{ message }}</span>
            <button type="button" class="pa-btn pa-btn-secondary pa-btn-sm pm-button" :disabled="busy" @click="load(false)">
              重试
            </button>
          </div>

          <div v-if="tenantScope" class="pa-context-banner">
            <div class="pa-context-left">
              <span class="pa-pill is-team pm-pill">团队上下文筛选</span>
              <span>
                当前团队 · <strong>{{ scopedName === tenantScope ? "所选团队" : scopedName }}</strong>
              </span>
            </div>
            <div class="pa-context-actions">
              <button
                v-if="hasTenantRead"
                type="button"
                class="pa-btn pa-btn-secondary pa-btn-sm pm-button"
                @click="emit('openTenant', tenantScope)"
              >
                返回该团队
              </button>
              <button type="button" class="pa-btn pa-btn-ghost pa-btn-sm pm-button" @click="tenantScope = null">
                清除筛选
              </button>
            </div>
          </div>

          <!-- 3 Compact KPI Cards -->
          <div class="pa-kpi-grid pm-kpi-grid">
            <div class="pa-kpi-card pm-kpi-card">
              <span class="pa-kpi-label pm-kpi-label">本页记录</span>
              <div class="pa-kpi-value pa-num pm-kpi-value pm-num"><span v-if="busy && !allEvents.length" class="sk-bone" style="width:42px;height:22px" aria-hidden="true"/><template v-else>{{ allEvents.length }}</template></div>
              <span class="pa-kpi-sub pm-kpi-sub">符合当前筛选条件的记录</span>
            </div>
            <div class="pa-kpi-card pm-kpi-card">
              <span class="pa-kpi-label pm-kpi-label">本页成功</span>
              <div class="pa-kpi-value is-success pa-num pm-kpi-value pm-num"><span v-if="busy && !allEvents.length" class="sk-bone" style="width:42px;height:22px" aria-hidden="true"/><template v-else>{{ succeededCount }}</template></div>
              <span class="pa-kpi-sub pm-kpi-sub">操作已完成</span>
            </div>
            <div class="pa-kpi-card pm-kpi-card">
              <span class="pa-kpi-label pm-kpi-label">本页已拒绝</span>
              <div class="pa-kpi-value pa-num pm-kpi-value pm-num" :class="{ 'is-danger': deniedCount > 0 }"><span v-if="busy && !allEvents.length" class="sk-bone" style="width:42px;height:22px" aria-hidden="true"/><template v-else>{{ deniedCount }}</template></div>
              <span class="pa-kpi-sub pm-kpi-sub">操作未获准执行</span>
            </div>
          </div>

          <!-- Audit Table Card -->
          <section class="pa-card pm-card">
            <PlatformAuditFilters />

            <PlatformAuditTable />
          </section>
        </div>
      </div>
    </div>

    <AuditEventDrawer
      v-if="selectedEvent"
      :event="selectedEvent"
      :can-open-tenant="hasTenantRead"
      @close="selectedEvent = null"
      @notify="emit('notify', $event)"
      @open-tenant="emit('openTenant', $event)"
    />
  </section>
</template>

<style src="./platform-audit.css"></style>
