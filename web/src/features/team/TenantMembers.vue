<script setup lang="ts">
import { lazyComponent } from "../../shared/components/lazy-component.ts";
const BillingPanel = lazyComponent(() => import('../billing/index.ts'), { variant: "billing-body" });
import { ref, watch } from "vue";
import { loadTeamRolePermissions } from "../role-policy/index.ts";
import TenantMemberDialog from "./TenantMemberDialog.vue";
import TenantMemberTable from "./TenantMemberTable.vue";
import { tenantMembersContext, useTenantMembers, type Props, type Events } from "./use-tenant-members.ts";

const TeamRolePermissions = lazyComponent(loadTeamRolePermissions, { variant: "role-policy-matrix", rows: 6, policyToolbar: true, delay: 0 });

const props = defineProps<Props>();
const emit = defineEmits<Events>();
const tab = defineModel<"members" | "billing" | "permissions">("tab", { required: true });
const state = useTenantMembers(props, emit, tab);
tenantMembersContext.provide(state);
const { saving, active, manager, billingScope, roleLabel, query, open } = state;
const selectedRole = ref<"OWNER" | "ADMIN" | "MEMBER">("MEMBER");
const ownRole = ref<typeof selectedRole.value>("MEMBER");
const permissionSearch = ref("");
function viewPermissions(role: string) {
  selectedRole.value = role === "OWNER" || role === "ADMIN" ? role : "MEMBER";
  tab.value = "permissions";
}
watch(() => props.tenant.myRole, role => {
  ownRole.value = role === "OWNER" || role === "ADMIN" ? role : "MEMBER";
  selectedRole.value = ownRole.value;
}, { immediate: true });
function showOwnPermissions() {
  if (tab.value !== "permissions") viewPermissions(props.tenant.myRole);
}
</script>
<template>
  <section class="tenant-members" :aria-busy="tab === 'members' && (loading || saving)">
    <header class="tm-heading">
      <div class="tm-heading-left">
        <div class="tm-team-avatar">{{ tenant.name.slice(0,1) }}</div>
        <div class="tm-heading-copy">
          <div class="tm-heading-row">
            <h2>{{ tenant.name }}</h2>
            <span class="tm-pill" :class="active ? 'is-success' : 'is-neutral'"><i class="tm-pill-dot" aria-hidden="true"></i>{{ active ? '正常' : '已停用' }}</span>
          </div>
          <p>{{ roleLabel(tenant.myRole) }} · 本页 {{ members.length }} 位成员</p>
        </div>
      </div>
      <div class="tm-heading-actions">
        <button v-if="manager" type="button" class="tm-primary" :disabled="saving || busy || loading || refreshPending" @click="open('invite')">＋ 邀请成员</button>
        <button v-if="active && tenant.myRole !== 'OWNER'" type="button" class="tm-quiet tm-danger-soft" :disabled="saving || busy || loading || refreshPending" @click="open('leave')">退出团队</button>
      </div>
    </header>

    <div class="tm-card">
      <div class="tm-card-topbar">
        <nav class="tm-tabs" aria-label="团队管理">
          <div class="tm-tab-item" :class="{ 'is-active': tab === 'members' }">
            <button type="button" :aria-current="tab === 'members' ? 'page' : undefined" @click="tab = 'members'">成员管理</button>
          </div>
          <div class="tm-tab-item" :class="{ 'is-active': tab === 'billing' }">
            <button type="button" :aria-current="tab === 'billing' ? 'page' : undefined" @click="tab = 'billing'">套餐与账单</button>
          </div>
          <div class="tm-tab-item" :class="{ 'is-active': tab === 'permissions' }">
            <button type="button" :aria-current="tab === 'permissions' ? 'page' : undefined" @click="showOwnPermissions">角色权限</button>
          </div>
        </nav>

        <div v-if="tab !== 'billing'" class="tm-search-box">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input v-if="tab === 'members'" v-model="query" type="search" placeholder="搜索本页名称或邮箱" aria-label="搜索本页名称或邮箱" />
          <input v-else v-model="permissionSearch" type="search" placeholder="搜索功能权限名称或说明" aria-label="搜索功能权限名称或说明" />
        </div>
        <button v-else-if="tab === 'billing' && billingEnabled" type="button" class="tm-topbar-action" :disabled="busy" @click="emit('openBilling', tenant.tenantId)">
          账单中心全屏查看 →
        </button>
      </div>

      <div v-if="tab === 'billing' && billingEnabled" class="tm-billing-body">
        <BillingPanel
          :key="billingScope"
          :client="client"
          :viewer-id="viewerId"
          :tenant-id="tenant.tenantId"
          :owner-name="tenant.name"
          :role-label="roleLabel(tenant.myRole)"
          :can-read-orders="['OWNER', 'ADMIN'].includes(tenant.myRole)"
          :can-manage-orders="manager"
          :tenant-disabled="!active"
          :members-page="billingMembersPage"
          @expired="emit('expired', $event)"
          @order-access-denied="emit('orderAccessDenied')"
          @revalidate-tenant="emit('revalidateTenant')"
        />
      </div>

      <p v-else-if="tab === 'billing' && billingDenied" class="tm-alert" role="alert">
        团队已停用。仅团队所有者和管理员可以查看历史账单。
      </p>

      <TeamRolePermissions v-if="tab === 'permissions'" v-model:highlight="selectedRole" v-model:search="permissionSearch"
        :own-role="ownRole" :disabled-team="!active" />
      <TenantMemberTable @view-permissions="viewPermissions" />
    </div>

    <div v-if="tab === 'members'" class="tm-role-footnote">
      可在「角色权限」查看各角色当前可用的功能。
    </div>

    <p v-if="tab === 'permissions'" class="tm-role-footnote">角色与付费席位相互独立。</p>

    <TenantMemberDialog />
  </section>
</template>
<style src="./tenant-members.css"></style>
