<script lang="ts">
export type SkeletonVariant =
  | "shell"
  | "profile"
  | "rail-security"
  | "rail-list"
  | "rail-pending"
  | "rail-billing"
  | "rail-users"
  | "rail-platform-tenants"
  | "rail-applications"
  | "rail-role-policies"
  | "role-policy-matrix"
  | "rail-audit"
  | "tenant-detail"
  | "users-detail"
  | "platform-tenants-detail"
  | "applications-detail"
  | "clients"
  | "detail"
  | "billing-balance"
  | "billing-subscription"
  | "billing-catalog"
  | "billing-body"
  | "billing-table"
  | "billing-history"
  | "pending-items"
  | "member-list"
  | "section"
  | "list"
  | "rows"
  | "media"
  | "inline";

const platformPages = new Set(["users", "platform-tenants", "applications", "role-policies", "audit"]);

export function skeletonVariantForPage(page?: string): SkeletonVariant {
  switch (page) {
    case "security":
      return "rail-security";
    case "tenants":
      return "rail-list";
    case "pending":
      return "rail-pending";
    case "subscriptions":
      return "rail-billing";
    case "users":
      return "rail-users";
    case "platform-tenants":
      return "rail-platform-tenants";
    case "applications":
      return "rail-applications";
    case "role-policies":
      return "rail-role-policies";
    case "audit":
      return "rail-audit";
    default:
      return "profile";
  }
}
</script>

<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(defineProps<{
  variant?: SkeletonVariant;
  page?: string;
  label?: string;
  rows?: number;
  roleColumns?: number;
  policyToolbar?: boolean;
  width?: string;
  height?: string;
  status?: boolean;
  embedded?: boolean;
}>(), {
  variant: "profile",
  label: "正在加载…",
  status: true,
  roleColumns: 4,
});

const isRailVariant = computed(() => props.variant.startsWith("rail-"));
const shellInnerVariant = computed(() => skeletonVariantForPage(props.page));
const shellInnerIsRail = computed(() => shellInnerVariant.value.startsWith("rail-"));
const shellHasPlatformNav = computed(() => Boolean(props.page && platformPages.has(props.page)));

const rowCount = computed(() => {
  if (props.rows && props.rows > 0) return props.rows;
  if (props.variant === "list") return 4;
  return 3;
});

const sectionWidths = ["42%", "92%", "78%", "64%", "86%"];
const listPrimaryWidths = ["68%", "56%", "74%", "62%", "70%"];
const listSecondaryWidths = ["48%", "62%", "44%", "54%", "40%"];
</script>

<template>
  <span
    v-if="variant === 'inline'"
    class="sk-root is-inline"
    :role="status ? 'status' : undefined"
    aria-busy="true"
  >
    <span class="sk-sr-only">{{ label }}</span>
    <span
      class="sk-bone"
      aria-hidden="true"
      :style="{ width: width ?? '88px', height: height ?? '14px' }"
    />
  </span>

  <div
    v-else
    class="sk-root"
    :role="status ? 'status' : undefined"
    :data-console-layout="isRailVariant ? 'rail' : undefined"
    :data-console-flush="isRailVariant ? '' : undefined"
    aria-busy="true"
  >
    <span class="sk-sr-only">{{ label }}</span>

    <!-- Full console shell (exact 212px sidebar + matched inner page layout) -->
    <div v-if="variant === 'shell'" class="sk-shell" aria-hidden="true">
      <aside class="sk-shell-sidebar">
        <div class="sk-shell-brand">
          <span class="sk-bone is-block" style="width: 28px; height: 28px;" />
          <span class="sk-bone" style="width: 78px; height: 17px;" />
        </div>
        <div class="sk-shell-nav">
          <div class="sk-shell-group">
            <span class="sk-bone" style="width: 36px; height: 11px; margin: 0 10px 6px;" />
            <div v-for="i in 5" :key="'w-' + i" class="sk-shell-nav-item">
              <span class="sk-bone" style="width: 17px; height: 17px; flex-shrink: 0;" />
              <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
            </div>
          </div>
          <div v-if="shellHasPlatformNav" class="sk-shell-group">
            <span class="sk-bone" style="width: 48px; height: 11px; margin: 0 10px 6px;" />
            <div v-for="i in 5" :key="'p-' + i" class="sk-shell-nav-item">
              <span class="sk-bone" style="width: 17px; height: 17px; flex-shrink: 0;" />
              <span class="sk-bone" :style="{ width: listPrimaryWidths[i % listPrimaryWidths.length], height: '13px' }" />
            </div>
          </div>
        </div>
        <div class="sk-shell-footer">
          <span class="sk-bone is-circle" style="width: 32px; height: 32px;" />
          <div class="sk-list-copy">
            <span class="sk-bone" style="width: 68%; height: 12px;" />
            <span class="sk-bone" style="width: 88%; height: 10px;" />
          </div>
        </div>
      </aside>
      <div class="sk-shell-main" :class="{ 'is-flush': shellInnerIsRail }">
        <LoadingSkeleton :variant="shellInnerVariant" :status="false" label="" />
      </div>
    </div>

    <!-- 1. AccountProfile exact 960px centered layout -->
    <div v-else-if="variant === 'profile'" class="sk-profile" aria-hidden="true">
      <div class="sk-page-head">
        <span class="sk-bone" style="width: 92px; height: 29px;" />
        <span class="sk-bone" style="width: 276px; height: 14px;" />
      </div>
      <div class="sk-profile-hero">
        <span class="sk-bone is-circle" style="width: 72px; height: 72px;" />
        <div class="sk-profile-meta">
          <span class="sk-bone" style="width: 148px; height: 22px;" />
          <div class="sk-profile-pills">
            <span class="sk-bone is-pill" style="width: 172px; height: 23px;" />
            <span class="sk-bone is-pill" style="width: 108px; height: 23px;" />
          </div>
        </div>
      </div>
      <div class="sk-profile-tiles">
        <div v-for="i in 3" :key="i" class="sk-profile-tile">
          <div class="sk-card-head">
            <span class="sk-bone" style="width: 68px; height: 13px;" />
            <span class="sk-bone is-pill" style="width: 64px; height: 20px;" />
          </div>
          <span class="sk-bone" style="width: 120px; height: 22px;" />
          <span class="sk-bone" style="width: 136px; height: 12px;" />
        </div>
      </div>
      <div class="sk-facts-card">
        <div class="sk-facts-head">
          <span class="sk-bone" style="width: 108px; height: 16px;" />
          <span class="sk-bone" style="width: 248px; height: 12px;" />
        </div>
        <div v-for="i in 3" :key="i" class="sk-fact-row">
          <span class="sk-bone" style="width: 56px; height: 13px;" />
          <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], maxWidth: '220px', height: '13px' }" />
        </div>
      </div>
    </div>

    <!-- 2. AccountSecurityPage exact flush 248px rail + 4 separate login method cards -->
    <div v-else-if="variant === 'rail-security'" class="sk-rail-shell is-security" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <span class="sk-bone" style="width: 76px; height: 18px;" />
        </div>
        <div class="sk-list">
          <div v-for="i in 3" :key="i" class="sk-list-item">
            <span class="sk-bone" style="width: 18px; height: 18px; flex-shrink: 0;" />
            <div class="sk-list-copy">
              <span class="sk-bone" style="width: 60%; height: 13px;" />
              <span class="sk-bone" style="width: 82%; height: 11px;" />
            </div>
          </div>
        </div>
      </aside>
      <div class="sk-rail-detail">
        <div class="sk-rail-detail-inner">
          <div class="sk-page-head">
            <span class="sk-bone" style="width: 96px; height: 29px;" />
            <span class="sk-bone" style="width: 268px; height: 14px;" />
          </div>
          <div class="sk-method-list">
            <div v-for="i in 4" :key="i" class="sk-method-card">
              <div class="sk-method-left">
                <span class="sk-bone is-block" style="width: 36px; height: 36px; flex-shrink: 0;" />
                <div class="sk-list-copy">
                  <span class="sk-bone" style="width: 92px; height: 14px;" />
                  <span class="sk-bone" style="width: 224px; height: 12px;" />
                </div>
              </div>
              <div class="sk-method-right">
                <span class="sk-bone is-pill" style="width: 62px; height: 24px;" />
                <span v-if="i > 1" class="sk-bone is-block" style="width: 80px; height: 34px;" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 3. TenantPage exact flush 248px rail + shared tenant-detail pane -->
    <div v-else-if="variant === 'rail-list'" class="sk-rail-shell is-tenants" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <span class="sk-bone" style="width: 72px; height: 18px;" />
          <span class="sk-bone is-pill" style="width: 26px; height: 20px;" />
        </div>
        <span class="sk-bone is-block" style="width: 100%; height: 34px;" />
        <span class="sk-bone is-block" style="width: 100%; height: 34px;" />
        <span class="sk-bone" style="width: 56px; height: 11px; margin: 2px 10px 0;" />
        <div class="sk-list">
          <div v-for="i in 3" :key="i" class="sk-list-item">
            <span class="sk-bone is-block" style="width: 28px; height: 28px; flex-shrink: 0;" />
            <div class="sk-list-copy">
              <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
              <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '11px' }" />
            </div>
          </div>
        </div>
      </aside>
      <div class="sk-rail-detail">
        <div class="sk-rail-detail-inner">
          <LoadingSkeleton variant="tenant-detail" :status="false" label="" />
        </div>
      </div>
    </div>

    <!-- 4. PendingPage exact flush 248px rail + 900px detail matching Stage 2 initialLoading 1:1 -->
    <div v-else-if="variant === 'rail-pending'" class="sk-rail-shell is-pending" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <span class="sk-bone" style="width: 64px; height: 18px;" />
          <span class="sk-bone is-pill" style="width: 26px; height: 20px;" />
        </div>
        <div class="sk-list">
          <div v-for="i in 3" :key="i" class="sk-list-item">
            <span class="sk-bone" style="width: 18px; height: 18px; flex-shrink: 0;" />
            <div class="sk-list-copy">
              <span class="sk-bone" style="width: 66%; height: 13px;" />
              <span class="sk-bone" style="width: 48%; height: 11px;" />
            </div>
          </div>
        </div>
      </aside>
      <div class="sk-rail-detail">
        <div class="sk-rail-detail-inner is-900">
          <div class="sk-detail-head">
            <div class="sk-page-head">
              <span class="sk-bone" style="width: 116px; height: 28px;" />
              <span class="sk-bone" style="width: 276px; height: 14px;" />
            </div>
            <span class="sk-bone is-block" style="width: 68px; height: 32px;" />
          </div>
          <div class="sk-facts-card">
            <LoadingSkeleton variant="pending-items" :rows="3" :status="false" label="" />
          </div>
        </div>
      </div>
    </div>

    <!-- 5. BillingCenterPage exact flush 244px rail + avatar head + balance/subscription cards -->
    <div v-else-if="variant === 'rail-billing'" class="sk-rail-shell is-billing is-244" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <span class="sk-bone" style="width: 88px; height: 18px;" />
        </div>
        <span class="sk-bone" style="width: 52px; height: 11px; margin: 4px 10px 0;" />
        <div class="sk-list">
          <div class="sk-list-item">
            <span class="sk-bone is-circle" style="width: 30px; height: 30px;" />
            <div class="sk-list-copy">
              <span class="sk-bone" style="width: 72%; height: 13px;" />
              <span class="sk-bone" style="width: 42%; height: 11px;" />
            </div>
          </div>
        </div>
        <span class="sk-bone" style="width: 68px; height: 11px; margin: 4px 10px 0;" />
        <div class="sk-list">
          <div v-for="i in 2" :key="i" class="sk-list-item">
            <span class="sk-bone is-block" style="width: 30px; height: 30px; flex-shrink: 0;" />
            <div class="sk-list-copy">
              <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
              <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '11px' }" />
            </div>
          </div>
        </div>
      </aside>
      <div class="sk-rail-detail"><LoadingSkeleton variant="billing-body" :status="false" label="" /></div>
    </div>

    <div v-else-if="variant === 'billing-body'" class="sk-rail-detail-inner sk-billing-body" aria-hidden="true">
          <div class="sk-detail-head">
            <div class="sk-detail-head-left">
              <span class="sk-bone is-circle" style="width: 40px; height: 40px;" />
              <div class="sk-page-head">
                <div class="sk-profile-pills" style="align-items: center;">
                  <span class="sk-bone" style="width: 112px; height: 24px;" />
                  <span class="sk-bone is-pill" style="width: 62px; height: 22px;" />
                  <span class="sk-bone is-pill" style="width: 42px; height: 22px;" />
                </div>
                <span class="sk-bone" style="width: 244px; height: 13px;" />
              </div>
            </div>
            <span class="sk-bone is-block" style="width: 84px; height: 34px;" />
          </div>
          <div class="sk-card">
            <div class="sk-card-head">
              <span class="sk-bone" style="width: 120px; height: 16px;" />
              <span class="sk-bone" style="width: 136px; height: 12px;" />
            </div>
            <LoadingSkeleton variant="billing-balance" :status="false" label="" />
          </div>
          <div class="sk-card">
            <div class="sk-card-head">
              <span class="sk-bone" style="width: 96px; height: 16px;" />
              <span class="sk-bone is-pill" style="width: 64px; height: 22px;" />
            </div>
            <LoadingSkeleton variant="billing-subscription" :status="false" label="" />
          </div>
      <LoadingSkeleton variant="billing-catalog" :status="false" label="" />
      <LoadingSkeleton variant="billing-table" :rows="3" :status="false" label="" />
    </div>

    <!-- 6. PlatformUsers exact flush 248px rail + shared users-detail pane -->
    <div v-else-if="variant === 'rail-users'" class="sk-rail-shell is-users" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <span class="sk-bone" style="width: 84px; height: 18px;" />
          <span class="sk-bone is-pill" style="width: 26px; height: 20px;" />
        </div>
        <span class="sk-bone is-block" style="width: 100%; height: 34px;" />
        <div class="sk-list">
          <div v-for="i in 4" :key="i" class="sk-list-item">
            <span class="sk-bone is-circle" style="width: 30px; height: 30px;" />
            <div class="sk-list-copy">
              <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
              <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '11px' }" />
            </div>
          </div>
        </div>
      </aside>
      <div class="sk-rail-detail">
        <div class="sk-rail-detail-inner">
          <LoadingSkeleton variant="users-detail" :status="false" label="" />
        </div>
      </div>
    </div>

    <!-- 7. PlatformTenants exact flush 268px rail + shared platform-tenants-detail pane -->
    <div v-else-if="variant === 'rail-platform-tenants'" class="sk-rail-shell is-platform-tenants is-268" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <div class="sk-profile-pills" style="align-items: center;">
            <span class="sk-bone" style="width: 72px; height: 18px;" />
            <span class="sk-bone is-pill" style="width: 24px; height: 20px;" />
          </div>
          <span class="sk-bone" style="width: 44px; height: 14px;" />
        </div>
        <span class="sk-bone is-block" style="width: 100%; height: 34px;" />
        <div class="sk-rail-pills">
          <span class="sk-bone is-pill" style="width: 48px; height: 26px;" />
          <span class="sk-bone is-pill" style="width: 48px; height: 26px;" />
          <span class="sk-bone is-pill" style="width: 56px; height: 26px;" />
        </div>
        <span class="sk-bone is-block" style="width: 100%; height: 36px;" />
        <div class="sk-list">
          <div v-for="i in 3" :key="i" class="sk-list-item">
            <span class="sk-bone is-block" style="width: 28px; height: 28px; flex-shrink: 0;" />
            <div class="sk-list-copy">
              <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
              <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '11px' }" />
            </div>
          </div>
        </div>
      </aside>
      <div class="sk-rail-detail">
        <div class="sk-rail-detail-inner">
          <LoadingSkeleton variant="platform-tenants-detail" :status="false" label="" />
        </div>
      </div>
    </div>

    <!-- 8. PlatformApplicationsPage exact flush 248px rail + shared applications-detail pane -->
    <div v-else-if="variant === 'rail-role-policies'" class="sk-policy-layout" aria-hidden="true">
      <div class="sk-policy-rail">
        <span class="sk-bone sk-policy-rail-title" />
        <div class="sk-policy-nav">
          <span v-for="i in 3" :key="i" class="sk-bone is-block" />
        </div>
      </div>
      <div class="sk-policy-detail">
        <div class="sk-policy-header">
          <div><span class="sk-bone" style="width:96px;height:22px;" /><span class="sk-bone is-pill" style="width:180px;height:20px;" /></div>
          <div class="sk-policy-actions"><span class="sk-bone is-block" /><span class="sk-bone is-block" /></div>
        </div>
        <div class="sk-policy-card">
          <div class="sk-policy-topbar">
            <span class="sk-bone" style="width:190px;height:18px;" />
            <span class="sk-bone is-block" style="width:224px;height:32px;" />
          </div>
          <div class="sk-policy-filters">
            <span v-for="i in 4" :key="i" class="sk-bone is-pill" :style="{ width: i === 3 ? '83px' : '58px', height: '30px' }" />
          </div>
          <LoadingSkeleton variant="role-policy-matrix" :rows="6" :role-columns="5" :status="false" />
          <div class="sk-policy-footer"><span class="sk-bone" /><span class="sk-bone" /></div>
        </div>
      </div>
    </div>

    <div v-else-if="variant === 'role-policy-matrix'" class="sk-policy-matrix-wrapper" :class="{ 'has-toolbar': policyToolbar }" aria-hidden="true">
      <div v-if="policyToolbar" class="sk-policy-team-toolbar">
        <span class="sk-bone is-pill" style="width:242px;height:30px;" />
        <span class="sk-bone is-block" style="width:245px;height:32px;" />
      </div>
      <div class="sk-policy-matrix" :class="{ 'is-compact': roleColumns === 2, 'is-wide': roleColumns === 5 }">
        <div v-for="i in rowCount + 1" :key="i" class="sk-policy-row" data-collection-status :style="{ '--sk-policy-columns': roleColumns }">
          <div class="sk-list-copy">
            <span class="sk-bone" style="width:72%;height:13px;" />
            <span v-if="i > 1 && roleColumns !== 2" class="sk-bone" style="width:54%;height:11px;" />
          </div>
          <span v-for="n in roleColumns" :key="n" class="sk-bone" :class="{ 'is-pill': i > 1 }" :style="{ width: i === 1 ? '65%' : '22px', height: i === 1 ? '12px' : '22px' }" />
        </div>
      </div>
    </div>

    <div v-else-if="variant === 'rail-applications'" class="sk-rail-shell is-applications" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <span class="sk-bone" style="width: 72px; height: 18px;" />
          <span class="sk-bone is-pill" style="width: 24px; height: 20px;" />
        </div>
        <span class="sk-bone is-block" style="width: 100%; height: 34px;" />
        <span class="sk-bone is-block" style="width: 100%; height: 34px;" />
        <div class="sk-list">
          <div v-for="i in 3" :key="i" class="sk-list-item">
            <span class="sk-bone is-block" style="width: 28px; height: 28px; flex-shrink: 0;" />
            <div class="sk-list-copy">
              <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
              <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '11px' }" />
            </div>
          </div>
        </div>
      </aside>
      <div class="sk-rail-detail">
        <div class="sk-rail-detail-inner">
          <LoadingSkeleton variant="applications-detail" :status="false" label="" />
        </div>
      </div>
    </div>

    <!-- 9. PlatformAudit exact flush 244px category rail + 3 KPIs + filter bar inside white table card -->
    <div v-else-if="variant === 'rail-audit'" class="sk-rail-shell is-244 is-audit" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <div class="sk-profile-pills" style="align-items: center;">
            <span class="sk-bone" style="width: 72px; height: 18px;" />
            <span class="sk-bone is-pill" style="width: 24px; height: 20px;" />
          </div>
        </div>
        <span class="sk-bone" style="width: 52px; height: 11px; margin: 2px 4px 0;" />
        <div class="sk-list">
          <div v-for="i in 4" :key="i" class="sk-shell-nav-item">
            <span class="sk-bone" style="width: 15px; height: 15px; flex-shrink: 0;" />
            <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
          </div>
        </div>
        <span class="sk-bone" style="width: 52px; height: 11px; margin: 6px 4px 0;" />
        <div class="sk-rail-pills">
          <span class="sk-bone is-pill" style="width: 48px; height: 26px;" />
          <span class="sk-bone is-pill" style="width: 48px; height: 26px;" />
          <span class="sk-bone is-pill" style="width: 56px; height: 26px;" />
        </div>
      </aside>
      <div class="sk-rail-detail">
        <div class="sk-rail-detail-inner">
          <div class="sk-detail-head">
            <div class="sk-page-head">
              <span class="sk-bone" style="width: 120px; height: 28px;" />
              <span class="sk-bone" style="width: 330px; height: 14px;" />
            </div>
            <span class="sk-bone is-block" style="width: 92px; height: 34px;" />
          </div>
          <div class="sk-kpi-strip">
            <div v-for="i in 3" :key="i" class="sk-kpi-card">
              <span class="sk-bone" style="width: 96px; height: 12px;" />
              <span class="sk-bone" style="width: 40px; height: 24px;" />
              <span class="sk-bone" style="width: 82%; height: 11px;" />
            </div>
          </div>
          <div class="sk-table-box">
            <div class="sk-table-toolbar">
              <span class="sk-bone is-block" style="width: 310px; height: 34px;" />
              <div class="sk-profile-pills">
                <span class="sk-bone is-pill" style="width: 68px; height: 26px;" />
                <span class="sk-bone is-pill" style="width: 56px; height: 26px;" />
                <span class="sk-bone is-pill" style="width: 56px; height: 26px;" />
              </div>
            </div>
            <div class="sk-table-head is-6">
              <span v-for="c in 6" :key="c" class="sk-bone" style="width: 64%; height: 12px;" />
            </div>
            <div v-for="r in 5" :key="r" class="sk-table-row is-6">
              <span class="sk-bone" style="width: 82%; height: 13px;" />
              <span class="sk-bone" style="width: 78%; height: 13px;" />
              <span class="sk-bone" style="width: 68%; height: 13px;" />
              <span class="sk-bone" style="width: 74%; height: 13px;" />
              <span class="sk-bone is-pill" style="width: 50px; height: 20px;" />
              <span class="sk-bone" style="width: 48px; height: 13px; justify-self: end;" />
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Shared inner detail pane: TenantPage (Stage 1 + Stage 2 identical) -->
    <div v-else-if="variant === 'tenant-detail'" class="sk-detail" aria-hidden="true">
      <div class="sk-detail-head">
        <div class="sk-detail-head-left">
          <span class="sk-bone is-block" style="width: 44px; height: 44px; flex-shrink: 0;" />
          <div class="sk-page-head">
            <span class="sk-bone" style="width: 156px; height: 24px;" />
            <span class="sk-bone" style="width: 176px; height: 12px;" />
          </div>
        </div>
        <span class="sk-bone is-block" style="width: 96px; height: 38px;" />
      </div>
      <div class="sk-table-box">
        <div class="sk-table-toolbar">
          <div class="sk-profile-pills" style="gap: 18px; align-items: center;">
            <span class="sk-bone" style="width: 82px; height: 16px;" />
            <span class="sk-bone" style="width: 72px; height: 16px;" />
          </div>
          <span class="sk-bone is-block" style="width: 210px; height: 32px;" />
        </div>
        <div class="sk-table-subbar">
          <div class="sk-profile-pills">
            <span class="sk-bone is-pill" style="width: 56px; height: 26px;" />
            <span class="sk-bone is-pill" style="width: 64px; height: 26px;" />
            <span class="sk-bone is-pill" style="width: 64px; height: 26px;" />
            <span class="sk-bone is-pill" style="width: 56px; height: 26px;" />
          </div>
          <span class="sk-bone" style="width: 136px; height: 12px;" />
        </div>
        <div class="sk-table-head">
          <span class="sk-bone" style="width: 44px; height: 12px;" />
          <span class="sk-bone" style="width: 36px; height: 12px;" />
          <span class="sk-bone" style="width: 40px; height: 12px;" />
          <span class="sk-bone" style="width: 36px; height: 12px; justify-self: end;" />
        </div>
        <div v-for="i in 3" :key="i" class="sk-table-row">
          <div class="sk-cell-person">
            <span class="sk-bone is-circle" style="width: 30px; height: 30px;" />
            <div class="sk-list-copy">
              <span class="sk-bone" style="width: 112px; height: 13px;" />
              <span class="sk-bone" style="width: 148px; height: 11px;" />
            </div>
          </div>
          <span class="sk-bone is-pill" style="width: 44px; height: 22px;" />
          <span class="sk-bone is-pill" style="width: 56px; height: 22px;" />
          <span class="sk-bone is-block" style="width: 68px; height: 28px; justify-self: end;" />
        </div>
      </div>
    </div>

    <!-- Shared inner detail pane: PlatformUsers (Stage 1 + Stage 2 identical) -->
    <div v-else-if="variant === 'users-detail'" class="sk-detail" aria-hidden="true">
      <div class="sk-detail-head">
        <div class="sk-detail-head-left">
          <span class="sk-bone is-circle" style="width: 42px; height: 42px;" />
          <div class="sk-page-head">
            <div class="sk-profile-pills" style="align-items: center;">
              <span class="sk-bone" style="width: 112px; height: 24px;" />
              <span class="sk-bone is-pill" style="width: 72px; height: 22px;" />
            </div>
            <span class="sk-bone" style="width: 248px; height: 12px;" />
          </div>
        </div>
        <span class="sk-bone is-block" style="width: 80px; height: 36px;" />
      </div>
      <div class="sk-card">
        <div class="sk-page-head">
          <span class="sk-bone" style="width: 108px; height: 16px;" />
          <span class="sk-bone" style="width: 310px; height: 12px;" />
        </div>
        <div class="sk-inline-form">
          <span class="sk-bone is-block" style="flex: 1; height: 38px;" />
          <span class="sk-bone is-block" style="width: 132px; height: 38px;" />
        </div>
      </div>
      <div class="sk-card">
        <div class="sk-page-head">
          <span class="sk-bone" style="width: 120px; height: 16px;" />
          <span class="sk-bone" style="width: 240px; height: 12px;" />
        </div>
        <div class="sk-perm-grid">
          <div v-for="i in 6" :key="i" class="sk-perm-tile">
            <div class="sk-list-copy">
              <span class="sk-bone" style="width: 116px; height: 13px;" />
              <span class="sk-bone" style="width: 82%; height: 11px;" />
            </div>
            <span class="sk-bone is-block" style="width: 48px; height: 28px; flex-shrink: 0;" />
          </div>
        </div>
      </div>
    </div>

    <!-- Shared inner detail pane: PlatformTenants (Stage 1 + Stage 2 identical) -->
    <div v-else-if="variant === 'platform-tenants-detail'" class="sk-detail is-wide" aria-hidden="true">
      <div class="sk-detail-head">
        <div class="sk-detail-head-left">
          <span class="sk-bone is-block" style="width: 44px; height: 44px; flex-shrink: 0;" />
          <div class="sk-page-head">
            <div class="sk-profile-pills" style="align-items: center;">
              <span class="sk-bone" style="width: 140px; height: 24px;" />
              <span class="sk-bone is-pill" style="width: 68px; height: 22px;" />
              <span class="sk-bone is-pill" style="width: 30px; height: 22px;" />
            </div>
            <span class="sk-bone" style="width: 212px; height: 12px;" />
          </div>
        </div>
        <span class="sk-bone is-block" style="width: 82px; height: 36px;" />
      </div>
      <div class="sk-kpi-strip">
        <div v-for="i in 3" :key="i" class="sk-kpi-card">
          <span class="sk-bone" style="width: 68px; height: 12px;" />
          <span class="sk-bone" style="width: 96px; height: 22px;" />
          <span class="sk-bone" style="width: 80%; height: 11px;" />
        </div>
      </div>
      <div class="sk-facts-card">
        <div class="sk-group-head">
          <div class="sk-page-head">
            <span class="sk-bone" style="width: 108px; height: 15px;" />
            <span class="sk-bone" style="width: 260px; height: 12px;" />
          </div>
          <span class="sk-bone is-pill" style="width: 68px; height: 22px;" />
        </div>
        <div v-for="i in 5" :key="i" class="sk-fact-row">
          <span class="sk-bone" style="width: 112px; height: 13px;" />
          <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], maxWidth: '240px', height: '13px' }" />
        </div>
      </div>
    </div>

    <!-- Shared inner detail pane: PlatformApplicationsPage (Stage 1 + Stage 2 identical) -->
    <div v-else-if="variant === 'applications-detail'" class="sk-detail" aria-hidden="true">
      <div class="sk-detail-head">
        <div class="sk-detail-head-left">
          <span class="sk-bone is-block" style="width: 42px; height: 42px; flex-shrink: 0;" />
          <div class="sk-page-head">
            <div class="sk-profile-pills" style="align-items: center;">
              <span class="sk-bone" style="width: 112px; height: 24px;" />
              <span class="sk-bone is-pill" style="width: 68px; height: 22px;" />
            </div>
            <span class="sk-bone" style="width: 280px; height: 12px;" />
          </div>
        </div>
        <span class="sk-bone is-block" style="width: 132px; height: 38px;" />
      </div>
      <div class="sk-card">
        <span class="sk-bone" style="width: 108px; height: 16px;" />
        <div class="sk-inline-form">
          <span class="sk-bone is-block" style="flex: 1; height: 38px;" />
          <span class="sk-bone is-block" style="width: 124px; height: 38px;" />
          <span class="sk-bone is-block" style="width: 84px; height: 38px;" />
        </div>
      </div>
      <LoadingSkeleton variant="clients" :status="false" label="" />
    </div>

    <div v-else-if="variant === 'clients'" class="sk-clients-card" :class="{ 'sk-card': !embedded }" aria-hidden="true">
      <div v-if="!embedded" class="sk-page-head">
        <span class="sk-bone" style="width: 116px; height: 16px;" />
        <span class="sk-bone" style="width: 260px; height: 12px;" />
      </div>
      <div class="sk-billing-history">
        <div v-for="i in rowCount + 1" :key="i" class="sk-billing-history-row" :class="{ 'sk-table-head': i === 1 }">
          <span v-for="j in 6" :key="j" class="sk-bone" :style="{ width: '68%', height: i === 1 ? '11px' : '14px' }" />
        </div>
      </div>
    </div>

    <!-- Generic in-page right detail workbench skeleton -->
    <div v-else-if="variant === 'detail'" class="sk-detail" aria-hidden="true">
      <div class="sk-detail-head">
        <div class="sk-detail-head-left">
          <span class="sk-bone is-block" style="width: 44px; height: 44px; flex-shrink: 0;" />
          <div class="sk-page-head">
            <span class="sk-bone" style="width: 164px; height: 22px;" />
            <span class="sk-bone" style="width: 232px; height: 12px;" />
          </div>
        </div>
        <span class="sk-bone is-block" style="width: 88px; height: 34px;" />
      </div>
      <div class="sk-card">
        <div class="sk-card-head">
          <span class="sk-bone" style="width: 120px; height: 16px;" />
          <span class="sk-bone is-pill" style="width: 60px; height: 22px;" />
        </div>
        <span class="sk-bone" style="width: 88%; height: 13px;" />
        <span class="sk-bone" style="width: 74%; height: 13px;" />
      </div>
      <div class="sk-card">
        <span class="sk-bone" style="width: 108px; height: 16px;" />
        <span class="sk-bone" style="width: 92%; height: 13px;" />
        <span class="sk-bone" style="width: 66%; height: 13px;" />
      </div>
    </div>

    <!-- BillingBalanceCard exact in-place credit strip -->
    <div v-else-if="variant === 'billing-balance'" class="sk-billing-balance" aria-hidden="true">
      <div class="sk-billing-credit-main">
        <span class="sk-bone" style="width: 128px; height: 26px;" />
        <span class="sk-bone is-pill" style="width: 100%; height: 7px;" />
        <span class="sk-bone" style="width: 76%; height: 12px;" />
      </div>
      <div v-for="i in 2" :key="i" class="sk-billing-credit-mini">
        <span class="sk-bone" style="width: 56px; height: 12px;" />
        <span class="sk-bone" style="width: 74px; height: 18px;" />
      </div>
    </div>

    <!-- BillingSubscriptionCard exact in-place 2-col timeline -->
    <div v-else-if="variant === 'billing-subscription'" class="sk-billing-timeline" aria-hidden="true">
      <div v-for="i in 2" :key="i" class="sk-billing-node">
        <div class="sk-card-head">
          <span class="sk-bone" style="width: 72px; height: 12px;" />
          <span class="sk-bone is-pill" style="width: 52px; height: 20px;" />
        </div>
        <span class="sk-bone" style="width: 140px; height: 20px;" />
        <span class="sk-bone" style="width: 84%; height: 12px;" />
        <span class="sk-bone" style="width: 68%; height: 12px;" />
      </div>
    </div>

    <!-- BillingPlanCatalog exact in-place purchase strip -->
    <div v-else-if="variant === 'billing-catalog'" class="sk-billing-catalog" :class="{ 'sk-card': !embedded }" aria-hidden="true">
      <div v-if="!embedded" class="sk-card-head">
        <span class="sk-bone" style="width: 140px; height: 18px;" />
        <span class="sk-bone is-pill" style="width: 116px; height: 36px;" />
      </div>
      <div class="sk-billing-plan-grid">
        <div v-for="i in 2" :key="i" class="sk-card">
          <span class="sk-bone" style="width: 55%; height: 17px;" />
          <span class="sk-bone" style="width: 35%; height: 28px;" />
          <span class="sk-bone" style="width: 70%; height: 12px;" />
        </div>
      </div>
      <div class="sk-card-head">
        <span class="sk-bone" style="width: 33%; height: 16px;" />
        <span class="sk-bone is-block" style="width: 96px; height: 34px;" />
      </div>
    </div>

    <div v-else-if="variant === 'billing-history' || variant === 'billing-table'" class="sk-billing-history" aria-hidden="true">
      <div v-for="i in rowCount + 1" :key="i" class="sk-billing-history-row" :class="{ 'sk-table-head': i === 1 }">
        <span class="sk-bone" v-for="cell in 5" :key="cell" :style="{ width: cell === 1 ? '85%' : '68%', height: i === 1 ? '11px' : '14px' }" />
      </div>
    </div>

    <!-- PendingPage / PendingInvitationsCard / PendingTransfersCard exact item rows -->
    <div v-else-if="variant === 'pending-items'" class="sk-pending-list" aria-hidden="true">
      <div v-for="i in rowCount" :key="i" class="sk-pending-row">
        <span class="sk-bone is-block" style="width: 40px; height: 40px;" />
        <div class="sk-list-copy">
          <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '14px' }" />
          <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '12px' }" />
        </div>
        <div class="sk-pending-actions">
          <span class="sk-bone is-block" style="width: 56px; height: 32px;" />
          <span class="sk-bone is-block" style="width: 56px; height: 32px;" />
        </div>
      </div>
    </div>

    <!-- PlatformTenantMembers exact member rows -->
    <div v-else-if="variant === 'member-list'" class="sk-member-list" aria-hidden="true">
      <div v-for="i in rowCount" :key="i" class="sk-member-row">
        <div class="sk-list-copy">
          <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], maxWidth: '180px', height: '13px' }" />
          <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], maxWidth: '220px', height: '11px' }" />
        </div>
        <span class="sk-bone is-pill" style="width: 56px; height: 22px;" />
      </div>
    </div>

    <!-- Compact rail list -->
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

<style src="../styles/skeleton.css"></style>
