<script lang="ts">
export type SkeletonVariant =
  | "shell"
  | "profile"
  | "rail-security"
  | "rail-list"
  | "rail-pending"
  | "rail-billing"
  | "rail-detail"
  | "rail-audit"
  | "detail"
  | "billing-balance"
  | "billing-subscription"
  | "billing-catalog"
  | "billing-history"
  | "pending-items"
  | "member-list"
  | "section"
  | "list"
  | "rows"
  | "media"
  | "inline";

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
    case "platform-tenants":
    case "applications":
      return "rail-detail";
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
  width?: string;
  height?: string;
  status?: boolean;
}>(), {
  variant: "profile",
  label: "正在加载…",
  status: true,
});

const isRailVariant = computed(() => props.variant.startsWith("rail-"));
const shellInnerVariant = computed(() => skeletonVariantForPage(props.page));
const shellInnerIsRail = computed(() => shellInnerVariant.value.startsWith("rail-"));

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

    <!-- AccountProfile exact 960px centered layout -->
    <div v-else-if="variant === 'profile'" class="sk-profile" aria-hidden="true">
      <div class="sk-page-head">
        <span class="sk-bone" style="width: 92px; height: 26px;" />
        <span class="sk-bone" style="width: 276px; height: 13px;" />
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
        <div v-for="i in 4" :key="i" class="sk-fact-row">
          <span class="sk-bone" style="width: 56px; height: 13px;" />
          <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], maxWidth: '220px', height: '13px' }" />
        </div>
      </div>
    </div>

    <!-- AccountSecurityPage exact flush rail + 4 login method rows -->
    <div v-else-if="variant === 'rail-security'" class="sk-rail-shell" aria-hidden="true">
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
            <span class="sk-bone" style="width: 96px; height: 24px;" />
            <span class="sk-bone" style="width: 260px; height: 13px;" />
          </div>
          <div class="sk-method-list">
            <div v-for="i in 4" :key="i" class="sk-method-row">
              <div class="sk-method-left">
                <span class="sk-bone is-block" style="width: 34px; height: 34px; flex-shrink: 0;" />
                <div class="sk-list-copy">
                  <span class="sk-bone" style="width: 112px; height: 14px;" />
                  <span class="sk-bone" style="width: 210px; height: 12px;" />
                </div>
              </div>
              <span class="sk-bone is-block" style="width: 72px; height: 32px; flex-shrink: 0;" />
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- TenantPage exact flush 248px rail + member table workbench -->
    <div v-else-if="variant === 'rail-list'" class="sk-rail-shell" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <span class="sk-bone" style="width: 72px; height: 18px;" />
          <span class="sk-bone is-pill" style="width: 26px; height: 20px;" />
        </div>
        <span class="sk-bone is-block" style="width: 100%; height: 34px;" />
        <span class="sk-bone is-block" style="width: 100%; height: 34px;" />
        <div class="sk-list">
          <div v-for="i in 4" :key="i" class="sk-list-item">
            <span class="sk-bone is-circle" style="width: 28px; height: 28px;" />
            <div class="sk-list-copy">
              <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
              <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '11px' }" />
            </div>
          </div>
        </div>
      </aside>
      <div class="sk-rail-detail">
        <div class="sk-rail-detail-inner">
          <div class="sk-detail-head">
            <div class="sk-detail-head-left">
              <span class="sk-bone is-block" style="width: 44px; height: 44px; flex-shrink: 0;" />
              <div class="sk-page-head">
                <span class="sk-bone" style="width: 156px; height: 22px;" />
                <span class="sk-bone" style="width: 220px; height: 12px;" />
              </div>
            </div>
            <span class="sk-bone is-block" style="width: 96px; height: 34px;" />
          </div>
          <div class="sk-detail-tabs">
            <span class="sk-bone" style="width: 72px; height: 18px;" />
            <span class="sk-bone" style="width: 84px; height: 18px;" />
          </div>
          <div class="sk-table-box">
            <div class="sk-table-head">
              <span class="sk-bone" style="width: 48px; height: 12px;" />
              <span class="sk-bone" style="width: 40px; height: 12px;" />
              <span class="sk-bone" style="width: 40px; height: 12px;" />
              <span class="sk-bone" style="width: 40px; height: 12px;" />
            </div>
            <div v-for="i in 4" :key="i" class="sk-table-row">
              <div class="sk-cell-person">
                <span class="sk-bone is-circle" style="width: 30px; height: 30px;" />
                <div class="sk-list-copy">
                  <span class="sk-bone" style="width: 72%; height: 13px;" />
                  <span class="sk-bone" style="width: 90%; height: 11px;" />
                </div>
              </div>
              <span class="sk-bone" style="width: 44px; height: 13px;" />
              <span class="sk-bone is-pill" style="width: 58px; height: 22px;" />
              <span class="sk-bone is-block" style="width: 68px; height: 28px;" />
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- PendingPage exact flush 248px rail + 3 summary chips + pending item list -->
    <div v-else-if="variant === 'rail-pending'" class="sk-rail-shell" aria-hidden="true">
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
        <div class="sk-rail-detail-inner">
          <div class="sk-detail-head">
            <div class="sk-page-head">
              <span class="sk-bone" style="width: 112px; height: 24px;" />
              <span class="sk-bone" style="width: 240px; height: 13px;" />
            </div>
            <span class="sk-bone is-block" style="width: 68px; height: 32px;" />
          </div>
          <div class="sk-summary-strip">
            <div v-for="i in 3" :key="i" class="sk-summary-chip">
              <div class="sk-page-head">
                <span class="sk-bone" style="width: 72px; height: 12px;" />
                <span class="sk-bone" style="width: 48px; height: 22px;" />
              </div>
              <span class="sk-bone is-circle" style="width: 32px; height: 32px;" />
            </div>
          </div>
          <div class="sk-facts-card">
            <div class="sk-pending-list">
              <div v-for="i in 3" :key="i" class="sk-pending-row">
                <span class="sk-bone is-circle" style="width: 40px; height: 40px;" />
                <div class="sk-list-copy">
                  <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '14px' }" />
                  <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '12px' }" />
                </div>
                <div class="sk-pending-actions">
                  <span class="sk-bone is-block" style="width: 64px; height: 32px;" />
                  <span class="sk-bone is-block" style="width: 64px; height: 32px;" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- BillingCenterPage exact flush 244px rail + balance/subscription/plan cards -->
    <div v-else-if="variant === 'rail-billing'" class="sk-rail-shell is-244" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <span class="sk-bone" style="width: 88px; height: 18px;" />
        </div>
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
          <div class="sk-detail-head">
            <div class="sk-page-head">
              <span class="sk-bone" style="width: 140px; height: 24px;" />
              <span class="sk-bone" style="width: 248px; height: 13px;" />
            </div>
            <span class="sk-bone is-block" style="width: 88px; height: 34px;" />
          </div>
          <div class="sk-card">
            <div class="sk-card-head">
              <span class="sk-bone" style="width: 120px; height: 16px;" />
              <span class="sk-bone" style="width: 136px; height: 12px;" />
            </div>
            <div class="sk-billing-balance">
              <div class="sk-billing-credit-main">
                <span class="sk-bone" style="width: 124px; height: 26px;" />
                <span class="sk-bone is-pill" style="width: 100%; height: 8px;" />
                <span class="sk-bone" style="width: 78%; height: 12px;" />
              </div>
              <div v-for="i in 3" :key="i" class="sk-billing-credit-mini">
                <span class="sk-bone" style="width: 56px; height: 12px;" />
                <span class="sk-bone" style="width: 72px; height: 18px;" />
              </div>
            </div>
          </div>
          <div class="sk-card">
            <div class="sk-card-head">
              <span class="sk-bone" style="width: 96px; height: 16px;" />
              <span class="sk-bone is-pill" style="width: 64px; height: 22px;" />
            </div>
            <div class="sk-billing-timeline">
              <div v-for="i in 2" :key="i" class="sk-billing-node">
                <span class="sk-bone" style="width: 84px; height: 12px;" />
                <span class="sk-bone" style="width: 148px; height: 20px;" />
                <span class="sk-bone" style="width: 90%; height: 12px;" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- PlatformUsers / PlatformTenants / PlatformApplicationsPage exact flush rail + detail workbench -->
    <div v-else-if="variant === 'rail-detail'" class="sk-rail-shell" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <span class="sk-bone" style="width: 84px; height: 18px;" />
          <span class="sk-bone is-pill" style="width: 26px; height: 20px;" />
        </div>
        <span class="sk-bone is-block" style="width: 100%; height: 34px;" />
        <div class="sk-list">
          <div v-for="i in 5" :key="i" class="sk-list-item">
            <span class="sk-bone is-circle" style="width: 28px; height: 28px;" />
            <div class="sk-list-copy">
              <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
              <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '11px' }" />
            </div>
          </div>
        </div>
      </aside>
      <div class="sk-rail-detail">
        <div class="sk-rail-detail-inner">
          <div class="sk-detail-head">
            <div class="sk-detail-head-left">
              <span class="sk-bone is-circle" style="width: 48px; height: 48px;" />
              <div class="sk-page-head">
                <span class="sk-bone" style="width: 164px; height: 22px;" />
                <span class="sk-bone" style="width: 236px; height: 12px;" />
              </div>
            </div>
            <span class="sk-bone is-block" style="width: 92px; height: 34px;" />
          </div>
          <div class="sk-card">
            <div class="sk-card-head">
              <span class="sk-bone" style="width: 120px; height: 16px;" />
              <span class="sk-bone is-pill" style="width: 64px; height: 22px;" />
            </div>
            <span class="sk-bone" style="width: 88%; height: 13px;" />
            <span class="sk-bone" style="width: 72%; height: 13px;" />
          </div>
          <div class="sk-card">
            <span class="sk-bone" style="width: 112px; height: 16px;" />
            <span class="sk-bone" style="width: 94%; height: 13px;" />
            <span class="sk-bone" style="width: 68%; height: 13px;" />
          </div>
        </div>
      </div>
    </div>

    <!-- PlatformAudit exact flush 244px category rail + 4 KPIs + filter bar + 6-col table -->
    <div v-else-if="variant === 'rail-audit'" class="sk-rail-shell is-244" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <span class="sk-bone" style="width: 72px; height: 18px;" />
          <span class="sk-bone is-pill" style="width: 28px; height: 20px;" />
        </div>
        <div class="sk-list">
          <div v-for="i in 6" :key="i" class="sk-shell-nav-item">
            <span class="sk-bone" style="width: 15px; height: 15px; flex-shrink: 0;" />
            <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
          </div>
        </div>
      </aside>
      <div class="sk-rail-detail">
        <div class="sk-rail-detail-inner">
          <div class="sk-page-head">
            <span class="sk-bone" style="width: 120px; height: 24px;" />
            <span class="sk-bone" style="width: 268px; height: 13px;" />
          </div>
          <div class="sk-kpi-strip">
            <div v-for="i in 4" :key="i" class="sk-kpi-card">
              <span class="sk-bone" style="width: 64px; height: 12px;" />
              <span class="sk-bone" style="width: 52px; height: 22px;" />
              <span class="sk-bone" style="width: 84%; height: 11px;" />
            </div>
          </div>
          <div class="sk-table">
            <div class="sk-table-filters">
              <span class="sk-bone is-block" style="width: 220px; height: 34px;" />
              <span class="sk-bone is-block" style="width: 120px; height: 34px;" />
              <span class="sk-bone is-block" style="width: 120px; height: 34px;" />
            </div>
            <div class="sk-table-box">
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
    </div>

    <!-- In-page right detail workbench skeleton (avatar head + 2 calm cards) -->
    <div v-else-if="variant === 'detail'" class="sk-detail" aria-hidden="true">
      <div class="sk-detail-head">
        <div class="sk-detail-head-left">
          <span class="sk-bone is-circle" style="width: 48px; height: 48px;" />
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
        <span class="sk-bone is-pill" style="width: 100%; height: 8px;" />
        <span class="sk-bone" style="width: 76%; height: 12px;" />
      </div>
      <div v-for="i in 3" :key="i" class="sk-billing-credit-mini">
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
    <div v-else-if="variant === 'billing-catalog'" class="sk-billing-purchase" aria-hidden="true">
      <div class="sk-page-head" style="flex: 1; min-width: 180px;">
        <div class="sk-profile-pills" style="align-items: center;">
          <span class="sk-bone" style="width: 116px; height: 18px;" />
          <span class="sk-bone is-pill" style="width: 48px; height: 20px;" />
        </div>
        <span class="sk-bone" style="width: 210px; height: 13px;" />
      </div>
      <span class="sk-bone is-block" style="width: 104px; height: 38px;" />
    </div>

    <!-- BillingHistoryCard exact in-place order/ledger rows -->
    <div v-else-if="variant === 'billing-history'" class="sk-billing-history" aria-hidden="true">
      <div v-for="i in rowCount" :key="i" class="sk-billing-history-row">
        <div class="sk-card-head">
          <div class="sk-profile-pills" style="align-items: center;">
            <span class="sk-bone is-pill" style="width: 68px; height: 20px;" />
            <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], minWidth: '110px', height: '13px' }" />
          </div>
          <span class="sk-bone" style="width: 72px; height: 15px;" />
        </div>
        <span class="sk-bone" style="width: 180px; height: 11px;" />
      </div>
    </div>

    <!-- PendingPage / PendingInvitationsCard / PendingTransfersCard exact item rows -->
    <div v-else-if="variant === 'pending-items'" class="sk-pending-list" aria-hidden="true">
      <div v-for="i in rowCount" :key="i" class="sk-pending-row">
        <span class="sk-bone is-circle" style="width: 40px; height: 40px;" />
        <div class="sk-list-copy">
          <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '14px' }" />
          <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '12px' }" />
        </div>
        <div class="sk-pending-actions">
          <span class="sk-bone is-block" style="width: 64px; height: 32px;" />
          <span class="sk-bone is-block" style="width: 64px; height: 32px;" />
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
