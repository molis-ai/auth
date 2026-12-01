<script setup lang="ts">
import { grantNames, roleNames, type Capability, type GrantMatrix, type Role } from "./role-policy.ts";
import "../../shared/styles/console-table.css";
import "./role-policy-matrix.css";

defineProps<{
  capabilities: Capability[];
  grants: GrantMatrix;
  roles: readonly Role[];
  highlight?: Role;
  interactiveHighlight?: boolean;
  disabledColumn?: boolean;
}>();
defineEmits<{ highlight: [role: Role] }>();
</script>

<template>
  <div class="role-policy-table console-table-wrap" role="region" aria-label="角色权限表" tabindex="0">
    <table class="console-table">
      <thead>
        <tr>
          <th scope="col">功能权限</th>
          <th v-if="disabledColumn" scope="col">停用团队</th>
          <th v-for="role in roles" :key="role" scope="col" :class="{ 'role-highlight': highlight === role }">
            <button v-if="interactiveHighlight" type="button" class="role-column-button" :aria-pressed="highlight === role" @click="$emit('highlight', role)">{{ roleNames[role] }}</button>
            <template v-else>{{ roleNames[role] }}</template>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="capability in capabilities" :key="capability.code">
          <th scope="row">{{ capability.name }}<span class="table-secondary">{{ capability.code }}</span></th>
          <td v-if="disabledColumn"><span class="role-disabled-label">{{ capability.allowDisabled ? "仅管理者可读" : "停用时关闭" }}</span></td>
          <td v-for="role in roles" :key="role" :class="{ 'role-highlight': highlight === role }">
            <slot name="grant" :capability="capability" :role="role" :grant="grants[capability.code][role]">
              <span class="role-grant" :data-grant="grants[capability.code][role]" :aria-label="grantNames[grants[capability.code][role]]" :title="grantNames[grants[capability.code][role]]">
                {{ grants[capability.code][role] === "ALL" ? "✓" : grants[capability.code][role] === "SELF" ? "仅本人" : "—" }}
              </span>
            </slot>
          </td>
        </tr>
        <tr v-if="!capabilities.length"><td :colspan="roles.length + (disabledColumn ? 2 : 1)" class="console-muted">没有符合条件的权限</td></tr>
      </tbody>
    </table>
  </div>
</template>
