<script setup lang="ts">
import { computed } from "vue";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import { RolePolicyMatrix, userPolicyPath, useRolePolicies, type TeamRole } from "../role-policy/index.ts";
import "./team-role-permissions.css";

defineProps<{ role: TeamRole }>();
const roles = ["ADMIN", "MEMBER"] as const;
const { scopes, loading, error, retry } = useRolePolicies(userPolicyPath);
const preview = computed(() => scopes.value.flatMap(scope => {
  const item = scope.capabilities.find(item => scope.grants[item.code].ADMIN !== scope.grants[item.code].MEMBER);
  return item ? [{ ...item, name: scope.name + " · " + item.name }] : [];
}));
const grants = computed(() => Object.assign({}, ...scopes.value.map(scope => scope.grants)));
</script>

<template>
  <section class="team-role-preview" aria-label="角色权限速览">
    <p>角色权限速览</p>
    <LoadingSkeleton v-if="loading" variant="role-policy-matrix" :rows="3" :role-columns="2" label="正在加载角色权限…" />
    <p v-else-if="error" class="tm-alert" role="alert">{{ error }} <button type="button" @click="retry">重试</button></p>
    <RolePolicyMatrix v-else :capabilities="preview" :grants="grants" :roles="roles" :highlight="role" />
  </section>
</template>
