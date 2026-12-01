<script setup lang="ts">
import { computed, ref } from "vue";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import TablePagination from "../../shared/components/TablePagination.vue";
import RolePolicyMatrix from "./RolePolicyMatrix.vue";
import { userPolicyPath, useRolePolicies } from "./role-policy-store.ts";
import { teamRoles, type Role, type TeamRole } from "./types.ts";
import { matchesPermission, policyPageSizes, usePolicyPage } from "./use-policy-page.ts";

defineProps<{ ownRole: TeamRole; disabledTeam: boolean }>();
const highlight = defineModel<TeamRole>("highlight", { required: true });
const search = defineModel<string>("search", { required: true });
const { scopes, loading, error, retry } = useRolePolicies(userPolicyPath);
const selected = ref("team-management");
const scope = computed(() => scopes.value.find(item => item.scopeId === selected.value));
const capabilities = computed(() =>
  scope.value?.capabilities.filter(item => matchesPermission(item, search.value)) ?? [],
);
const { page, size, pages, rows } = usePolicyPage(capabilities, [selected, search]);

function selectRole(role: Role) {
  if (role !== "SELF") highlight.value = role;
}
</script>

<template>
  <section class="team-role-permissions role-policy-surface" aria-label="团队角色权限">
    <div class="tm-filter-bar">
      <div class="tm-filter-pills" role="group" aria-label="权限模块">
        <button v-for="module in scopes" :key="module.scopeId" type="button" class="tm-filter-pill"
          :class="{ 'is-active': module.scopeId === selected }" :aria-pressed="module.scopeId === selected"
          @click="selected = module.scopeId">{{ module.name }} <span class="tm-filter-cnt">{{ module.capabilities.length }}</span></button>
        <LoadingSkeleton v-if="!scopes.length && loading" variant="inline" width="280px" height="30px" label="正在加载模块…" />
      </div>
      <span class="tm-filter-hint">点击表头可高亮角色列</span>
    </div>
    <p v-if="disabledTeam" class="role-policy-disabled">团队已停用。所有者与管理员仍可查看标记为「只读保留」的项目。</p>
    <LoadingSkeleton v-if="loading" variant="role-policy-matrix" :rows="6" label="正在加载角色权限…" />
    <p v-else-if="error" class="tm-alert" role="alert">{{ error }} <button type="button" @click="retry">重试</button></p>
    <template v-else-if="scope">
      <RolePolicyMatrix :capabilities="rows" :grants="scope.grants" :roles="teamRoles" :own-role="ownRole"
        :highlight="highlight" disabled-column interactive-highlight @highlight="selectRole">
        <template #empty><button type="button" class="tm-clear-btn" @click="search = ''">清除筛选</button></template>
      </RolePolicyMatrix>
      <TablePagination menu-id="team-role-page-sizes" label="团队权限分页" unit="项" :count-text="`本页 ${rows.length} 项 · 共 ${capabilities.length} 项`"
        :sizes="policyPageSizes" :size="size" :page="page" :pages="pages" :has-next="page < pages"
        @resize="size = $event" @previous="page--" @next="page++" />
    </template>
  </section>
</template>
