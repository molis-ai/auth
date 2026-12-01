<script setup lang="ts">
import { onBeforeUnmount, ref, useId, watch } from "vue";
import { grantNames, roleNames, type Capability, type GrantMatrix, type Role } from "./types.ts";
import "../../shared/styles/console-table.css";
import "./role-policy.css";

const props = defineProps<{
  capabilities: Capability[];
  grants: GrantMatrix;
  roles: readonly Role[];
  highlight?: Role;
  ownRole?: Role;
  interactiveHighlight?: boolean;
  disabledColumn?: boolean;
}>();
defineEmits<{ highlight: [role: Role] }>();

const tooltip = ref<HTMLElement>();
const tipId = useId();
let activeCell: HTMLElement | undefined;

function hideTip() {
  activeCell?.removeAttribute("aria-describedby");
  activeCell = undefined;
  tooltip.value?.hidePopover();
  window.removeEventListener("scroll", hideTip, true);
  window.removeEventListener("resize", hideTip);
}

function showTip(event: Event) {
  const trigger = (event.target as HTMLElement).closest<HTMLElement>("[data-permission-tip]");
  const tip = tooltip.value;
  if (!tip || !trigger || trigger === activeCell) return;
  const cell = trigger.closest("td");
  const row = cell?.parentElement;
  if (!cell || !row) return;
  hideTip();
  activeCell = trigger;
  trigger.setAttribute("aria-describedby", tipId);
  tip.textContent = trigger.dataset.permissionTip ?? "";
  tip.showPopover();
  const rect = trigger.getBoundingClientRect();
  const alignRight = cell === row.lastElementChild;
  const below = row === row.parentElement?.firstElementChild || rect.top < tip.offsetHeight + 14;
  const top = below ? rect.bottom + 6 : rect.top - tip.offsetHeight - 6;
  const left = alignRight ? rect.right - tip.offsetWidth : rect.left + (rect.width - tip.offsetWidth) / 2;
  tip.style.top = Math.max(6, Math.min(top, innerHeight - tip.offsetHeight - 6)) + "px";
  tip.style.left = Math.max(6, Math.min(left, innerWidth - tip.offsetWidth - 6)) + "px";
  window.addEventListener("scroll", hideTip, true);
  window.addEventListener("resize", hideTip);
}

function leaveTip(event: FocusEvent | PointerEvent) {
  if (activeCell?.contains(event.relatedTarget as Node | null)) return;
  const target = event.target as HTMLElement;
  if (activeCell?.contains(target)) hideTip();
}

watch(() => [props.grants, props.capabilities], hideTip);
onBeforeUnmount(hideTip);
</script>

<template>
  <div class="role-policy-surface role-policy-grid">
    <div class="role-policy-table console-table-wrap is-scrollable" role="region" aria-label="角色权限表" tabindex="0"
      @pointerover="showTip" @pointerout="leaveTip" @focusin="showTip" @focusout="leaveTip" @keydown.escape="hideTip">
      <table class="console-table">
        <thead>
          <tr>
            <th scope="col">功能权限</th>
            <th v-if="disabledColumn" scope="col" class="role-policy-retention">停用团队</th>
            <th v-for="role in roles" :key="role" scope="col" :data-role="role" :class="{ 'role-highlight': highlight === role }">
              <button v-if="interactiveHighlight" type="button" class="role-column-button" :data-role="role"
                :aria-pressed="highlight === role" @click="$emit('highlight', role)">{{ roleNames[role] }}<small v-if="ownRole === role">我的</small></button>
              <template v-else>{{ roleNames[role] }}</template>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="capability in capabilities" :key="capability.code" :data-capability="capability.code">
            <th scope="row">
              <strong>{{ capability.name }}</strong>
              <span class="table-secondary">{{ capability.description }}</span>
            </th>
            <td v-if="disabledColumn">
              <span class="role-disabled-label" :class="{ 'is-retained': capability.allowDisabled }">{{ capability.allowDisabled ? "只读保留" : "自动暂停" }}</span>
            </td>
            <td v-for="role in roles" :key="role" :data-role="role" :class="{ 'role-highlight': highlight === role }">
              <slot name="grant" :capability="capability" :role="role" :grant="grants[capability.code][role]">
                <span class="role-grant" tabindex="0" :data-grant="grants[capability.code][role]"
                  :aria-label="grantNames[grants[capability.code][role]]"
                  :data-permission-tip="`${roleNames[role]} · ${grantNames[grants[capability.code][role]]}`">
                  {{ grants[capability.code][role] === "ALL" ? "✓" : grants[capability.code][role] === "SELF" ? "仅本人" : "—" }}
                </span>
              </slot>
            </td>
          </tr>
          <tr v-if="!capabilities.length" data-collection-status>
            <td :colspan="roles.length + (disabledColumn ? 2 : 1)" class="tm-empty" data-collection-status>
              没有符合条件的权限 <slot name="empty" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div :id="tipId" ref="tooltip" class="role-policy-tip" popover="manual" role="tooltip"></div>
  </div>
</template>
