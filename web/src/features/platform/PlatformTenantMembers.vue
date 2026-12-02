<script setup lang="ts">
import TablePagination from "../../shared/components/TablePagination.vue";

import type { cursorPagination } from "../../shared/api/cursor-collection.ts";
import { roleLabel } from "../../shared/format/role-label.ts";
import type { PlatformTenantMember } from "./platform-tenants.ts";

defineProps<{
  members: readonly PlatformTenantMember[];
  count?: number;
  loading: boolean;
  pager: ReturnType<typeof cursorPagination<PlatformTenantMember>>;
}>();
const emit = defineEmits<{ error: [error: unknown] }>();
</script>

<template>
<section class="pt-card pm-card" aria-labelledby="pt-member-heading">
  <header class="pt-card-head">
    <div>
      <h3 id="pt-member-heading">团队成员<span v-if="count !== undefined"> · {{ count }} 人</span></h3>
      <p>查看当前成员与角色</p>
    </div>
    <span class="pt-pill is-neutral pm-pill">只读</span>
  </header>
  <div v-if="members.length || loading" :aria-busy="loading" class="console-table-wrap is-scrollable" style="--table-max-height:360px" tabindex="0" role="region" aria-label="团队成员列表">
    <table class="console-table">
      <thead><tr><th>成员姓名</th><th>邮箱</th><th>角色</th></tr></thead>
      <tbody>
        <template v-if="loading && !members.length">
          <tr v-for="i in Math.min(count ?? 3, 10)" :key="i" data-collection-status>
            <td v-for="col in 3" :key="col">
              <span v-if="i === 1 && col === 1" class="sk-sr-only" role="status">正在加载成员…</span>
              <span class="sk-bone" style="width:65%;height:13px" />
            </td>
          </tr>
        </template>
        <tr v-for="member in members" :key="member.membershipId">
          <td><strong>{{ member.displayName || member.userId }}</strong></td>
          <td><span class="pt-member-email" :title="member.email ?? undefined">{{ member.email ?? "—" }}</span></td>
          <td><span class="pt-pill is-neutral pm-pill">{{ roleLabel(member.role) }}</span></td>
        </tr>
      </tbody>
    </table>
  </div>
  <div v-else class="pt-empty-state is-compact pm-empty-state" role="status">
    暂无可显示的成员
  </div>
  <TablePagination menu-id="platform-member-size" label="团队成员分页" unit="人" :sizes="[10, 20, 50]"
      :size="pager.size.value" :page="pager.page.value" :has-next="pager.hasNext.value" :busy="loading"
      :count-text="'本页 ' + members.length + ' 人'" @previous="pager.previous" @next="pager.next().catch(error => emit('error', error))" @resize="limit => pager.resize(limit).catch(error => emit('error', error))" />
</section>
</template>

<style scoped>
.console-table tbody tr { height: 38px; }
.console-table td { padding-block: 7px; }
.pt-member-email { display: block; max-width: 34ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
