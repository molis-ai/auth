<script setup lang="ts">
import "./platform-primitives.css";
import { lazyComponent } from "../../shared/components/lazy-component.ts";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
const AuditEventDrawer = lazyComponent(() => import("./AuditEventDrawer.vue"), { silent: true });
const PlatformTenantDialogs = lazyComponent(() => import("./PlatformTenantDialogs.vue"), { silent: true });
import PlatformTenantMembers from "./PlatformTenantMembers.vue";
import PlatformTenantAuditPreview from "./PlatformTenantAuditPreview.vue";
import PlatformTenantOverview from "./PlatformTenantOverview.vue";
import PlatformTenantDirectory from "./PlatformTenantDirectory.vue";
import { platformTenantsContext, usePlatformTenants, type Props, type Events } from "./use-platform-tenants.ts";

const props = defineProps<Props>();
const emit = defineEmits<Events>();
const state = usePlatformTenants(props, emit);
platformTenantsContext.provide(state);
const { client, submitWrite, canCreate, canSetStatus, scopeFailed, preloadDialogs, hasUserRead, tenants, members, membersLoading, memberCollection, detailRequested, directoryLoading, busy, message, activeAuditEvent, selectedTenant, selectedOwner, dialogs, hasFilters, resetFilters, reportError, run, load, applyCommitted, refreshCommitted } = state;
</script>

<template>
  <section class="platform-tenants-page" data-console-layout="rail" data-console-flush>
    <div class="pt-shell pm-shell">
      <!-- Left Secondary Rail (268px) -->
      <PlatformTenantDirectory />

      <!-- Right Detail Workbench -->
      <div class="pt-workbench pm-detail">
        <div class="pt-workbench-inner pm-detail-inner">
          <div v-if="message" class="pt-alert pm-alert" role="alert">
            <span>{{ message }}</span>
            <button type="button" class="pt-btn pt-btn-secondary pt-btn-sm pm-button" :disabled="busy" @click="run(() => load(true))">
              重试
            </button>
          </div>

          <template v-if="selectedTenant && selectedOwner" :key="selectedTenant.tenantId">
            <PlatformTenantOverview />

            <PlatformTenantMembers v-if="!scopeFailed"
              :members="members" :count="selectedTenant.memberCount" :loading="membersLoading"
              :pager="memberCollection" @error="reportError"
            />

            <!-- Card 2: Related Audit Events Preview -->
            <PlatformTenantAuditPreview v-if="!scopeFailed" />
          </template>

          <LoadingSkeleton
            v-else-if="busy || directoryLoading || detailRequested"
            variant="platform-tenants-detail"
            label="正在读取团队详情…"
          />

          <section v-else class="pt-card pm-card">
            <div class="pt-empty-state pm-empty-state">
              <div class="pt-empty-icon pm-empty-icon" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                  <rect x="3" y="4" width="7" height="16" rx="1.5" />
                  <rect x="14" y="8" width="7" height="12" rx="1.5" />
                </svg>
              </div>
              <div class="pt-empty-title pm-empty-title">{{ hasFilters ? "没有符合筛选条件的团队" : "平台尚未创建任何团队" }}</div>
              <div class="pt-empty-desc pm-empty-desc">
                {{ hasFilters
                  ? "请尝试清空搜索关键词或切换状态筛选条件。"
                  : "可在此创建团队并指定初始所有者。" }}
              </div>
              <button
                v-if="!hasFilters && canCreate"
                type="button"
                class="pt-btn pt-btn-primary pm-button"
                :disabled="!dialogs" @pointerenter="preloadDialogs" @focus="preloadDialogs" @click="dialogs?.openCreateModal()"
              >
                ＋ 平台创建团队
              </button>
              <button
                v-else-if="hasFilters"
                type="button"
                class="pt-btn pt-btn-secondary pm-button"
                @click="resetFilters"
              >
                重置筛选
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>

    <PlatformTenantDialogs
      v-if="canCreate || canSetStatus" ref="dialogs" v-model:busy="busy" :client="client" :has-user-read="hasUserRead"
      :submit-write="submitWrite" :refresh="refreshCommitted"
      @expired="emit('expired', $event)" @committed="applyCommitted"
    />

    <!-- Shared Audit Event Detail Drawer -->
    <AuditEventDrawer
      v-if="activeAuditEvent"
      :event="activeAuditEvent"
      :can-open-tenant="false"
      @close="activeAuditEvent = null"
      @notify="emit('notify', $event)"
    />
  </section>
</template>

<style src="./platform-tenants.css"></style>
