<script setup lang="ts">
import LoadingSkeleton, { type SkeletonVariant } from "./LoadingSkeleton.vue";

withDefaults(defineProps<{ variant: SkeletonVariant; rowCount?: number; roleColumns?: number; policyToolbar?: boolean; embedded?: boolean; hasSubject?: boolean }>(), { rowCount: 3, roleColumns: 4 });
const listPrimaryWidths = ["68%", "56%", "74%", "62%", "70%"];
const listSecondaryWidths = ["48%", "62%", "44%", "54%", "40%"];
</script>

<template>
    <!-- 6. PlatformUsers exact flush 248px rail + shared users-detail pane -->
    <div v-if="variant === 'rail-users'" class="sk-rail-shell is-users" aria-hidden="true">
      <aside class="sk-rail-aside">
        <div class="sk-rail-head">
          <span class="sk-bone" style="width: 84px; height: 18px;" />
          <span class="sk-bone is-pill" style="width: 26px; height: 20px;" />
        </div>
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
          <PlatformSkeleton variant="users-detail" />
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
        <span class="pt-rail-section-label sk-bone" style="width:64px;height:14px" />
        <div class="sk-list">
          <div v-for="i in 3" :key="i" class="sk-list-item">
            <span class="sk-bone is-block" style="width: 34px; height: 34px; flex-shrink: 0;" />
            <div class="sk-list-copy">
              <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], height: '13px' }" />
              <span class="sk-bone" :style="{ width: listSecondaryWidths[(i - 1) % listSecondaryWidths.length], height: '11px' }" />
            </div>
          </div>
        </div>
      </aside>
      <div class="sk-rail-detail">
        <div class="sk-rail-detail-inner">
          <PlatformSkeleton variant="platform-tenants-detail" />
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
          <PlatformSkeleton variant="role-policy-matrix" :row-count="6" :role-columns="5" />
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
        <span class="sk-bone is-block" style="width:100%;height:34px" />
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
          <PlatformSkeleton variant="applications-detail" />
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
          <div v-if="hasSubject" class="sk-bone" style="width:100%;height:72px" />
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
            <div class="sk-platform-table-wrap">
              <table class="sk-platform-table is-audit"><thead><tr><th v-for="c in 6" :key="c"><span class="sk-bone" /></th></tr></thead>
                <tbody><tr v-for="r in 5" :key="r"><td v-for="c in 6" :key="c"><span class="sk-bone" /></td></tr></tbody>
              </table>
            </div>
            <div class="sk-page-foot"><span class="sk-bone" style="width:96px;height:14px" /></div>
          </div>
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
        <span class="sk-bone" style="width:70px;height:13px;margin-bottom: 12px" />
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
          <div v-for="i in 12" :key="i" class="sk-perm-tile">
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
        <div v-for="i in 7" :key="i" class="sk-fact-row">
          <span class="sk-bone" style="width: 112px; height: 13px;" />
          <span class="sk-bone" :style="{ width: listPrimaryWidths[(i - 1) % listPrimaryWidths.length], maxWidth: '240px', height: '13px' }" />
        </div>
      </div>
      <div class="sk-card"><PlatformSkeleton variant="platform-members" /></div>
      <div class="sk-card"><LoadingSkeleton variant="rows" :status="false" /></div>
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
        <span class="sk-bone" style="width:70px;height:13px;margin-bottom: 12px" />
        <div class="sk-inline-form">
          <span class="sk-bone is-block" style="flex: 1; height: 38px;" />
          <span class="sk-bone is-block" style="width: 124px; height: 38px;" />
          <span class="sk-bone is-block" style="width: 84px; height: 38px;" />
        </div>
      </div>
      <PlatformSkeleton variant="clients" />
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

    <div v-else-if="variant === 'platform-billing'" class="sk-detail" aria-hidden="true">
      <div class="sk-detail-head">
        <div class="sk-page-head">
          <span class="sk-bone" style="width: 140px; height: 26px;" />
          <span class="sk-bone" style="width: 330px; height: 13px;" />
        </div>
        <div class="sk-profile-pills">
          <span class="sk-bone is-block" style="width: 180px; height: 36px;" />
          <span class="sk-bone is-block" style="width: 78px; height: 36px;" />
        </div>
      </div>
      <div class="sk-profile-pills">
        <span class="sk-bone" style="width: 86px; height: 18px;" />
        <span class="sk-bone" style="width: 96px; height: 18px;" />
        <span class="sk-bone" style="width: 96px; height: 18px;" />
      </div>
      <div class="sk-kpi-strip">
        <div v-for="i in 4" :key="i" class="sk-kpi-card">
          <span class="sk-bone" style="width: 68px; height: 12px;" />
          <span class="sk-bone" style="width: 96px; height: 22px;" />
          <span class="sk-bone" style="width: 80%; height: 11px;" />
        </div>
      </div>
      <div class="sk-card">
        <div class="sk-card-head">
          <span class="sk-bone" style="width: 108px; height: 15px;" />
          <span class="sk-bone is-pill" style="width: 76px; height: 22px;" />
        </div>
        <div class="sk-billing-history">
          <div v-for="i in 5" :key="i" class="sk-billing-history-row" :class="{ 'sk-table-head': i === 1 }">
            <span v-for="cell in 6" :key="cell" class="sk-bone" :style="{ width: '70%', height: i === 1 ? '11px' : '14px' }" />
          </div>
        </div>
      </div>
    </div>

    <div v-else-if="variant === 'platform-members'" class="sk-platform-table-wrap">
      <table class="sk-platform-table is-members">
        <thead><tr><th>成员姓名</th><th>邮箱</th><th>角色</th></tr></thead>
        <tbody><tr v-for="r in rowCount" :key="r"><td v-for="c in 3" :key="c"><span class="sk-bone" /></td></tr></tbody>
      </table>
    </div>
</template>
