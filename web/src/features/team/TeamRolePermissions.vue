<script setup lang="ts">
import { computed, ref } from "vue";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import {
  RolePolicyMatrix, teamRoles, userPolicyPath, useRolePolicies, type Role, type TeamRole,
} from "../role-policy/index.ts";
import "./team-role-permissions.css";

const highlight = defineModel<TeamRole>("highlight", { required: true });
const { scopes, loading, error, retry } = useRolePolicies(userPolicyPath);
const selected = ref("team-management");
const search = ref("");
const differences = ref(false);
const scope = computed(() => scopes.value.find(item => item.scopeId === selected.value));
const capabilities = computed(() => {
  const current = scope.value;
  if (!current) return [];
  const query = search.value.trim().toLowerCase();
  return current.capabilities.filter(item => {
    if (query && !item.name.toLowerCase().includes(query) && !item.code.includes(query)) return false;
    return !differences.value || new Set(teamRoles.map(role => current.grants[item.code][role])).size > 1;
  });
});
function selectRole(role: Role) {
  if (role !== "SELF") highlight.value = role;
}
</script>

<template>
  <section class="team-role-permissions" aria-label="团队角色权限">
    <div class="team-role-toolbar">
      <nav aria-label="权限模块">
        <template v-if="scopes.length">
          <button v-for="module in scopes" :key="module.scopeId" type="button" :aria-pressed="module.scopeId === selected"
            @click="selected = module.scopeId">{{ module.name }}</button>
        </template>
        <LoadingSkeleton v-else-if="loading" variant="inline" width="242px" height="30px" label="正在加载模块…" />
      </nav>
      <div class="team-role-filters">
        <input v-model="search" type="search" placeholder="搜索功能权限" aria-label="搜索功能权限" :disabled="loading" />
        <label><input v-model="differences" type="checkbox" :disabled="loading" /> 仅看角色差异项</label>
      </div>
    </div>
    <LoadingSkeleton v-if="loading" variant="role-policy-matrix" :rows="6" label="正在加载角色权限…" />
    <p v-else-if="error" class="tm-alert" role="alert">{{ error }} <button type="button" @click="retry">重试</button></p>
    <template v-else-if="scope">
      <RolePolicyMatrix :capabilities="capabilities" :grants="scope.grants" :roles="teamRoles"
        :highlight="highlight" disabled-column interactive-highlight @highlight="selectRole" />
      <p class="console-muted team-role-note">角色权限与付费席位相互独立。<template v-if="scope.scopeId === 'molis-work'"> Molis Work 接入后应用此配置。</template></p>
    </template>
  </section>
</template>
