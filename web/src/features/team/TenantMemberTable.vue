<script setup lang="ts">
import { tenantMembersContext } from "./use-tenant-members.ts";

defineEmits<{ viewPermissions: [role: string] }>();
const { tab, emit, saving, active, manager, roleLabel, query, roleFilter, sort, roleCounts, rows, openMoreId, morePlacement, toggleMore, open, role, error, pageSizes, pageSizeMenu, selectPageSize, dialog, tenant, members, loading, busy, page, size, hasNext, refreshPending } = tenantMembersContext.use();
</script>
<template>
  <div v-show="tab === 'members'">
    <div v-if="members.length > 1" class="tm-filter-bar">
      <div class="tm-filter-pills" role="group" aria-label="按角色筛选">
        <button
          v-for="[key, label] in ([['ALL', '全部'], ['OWNER', '所有者'], ['ADMIN', '管理员'], ['MEMBER', '成员']] as const)"
          :key="key"
          type="button"
          class="tm-filter-pill"
          :class="{ 'is-active': roleFilter === key }"
          @click="roleFilter = key"
        >
          <span>{{ label }}</span>
          <span class="tm-filter-cnt">{{ roleCounts[key] }}</span>
        </button>
      </div>
      <span class="tm-filter-hint">点击表头可按名称或角色排序</span>
    </div>

    <p v-if="error && !dialog?.open" class="tm-alert" role="alert">{{ error }}</p>

    <div class="tm-table-wrap console-table-wrap is-scrollable" tabindex="0" role="region" aria-label="团队成员列表">
      <table>
        <thead>
          <tr>
            <th :aria-sort="sort === 'name' ? 'ascending' : undefined"><button @click="sort='name'">用户 {{ sort==='name'?'↑':'' }}</button></th>
            <th>状态</th>
            <th :aria-sort="sort === 'role' ? 'ascending' : undefined"><button @click="sort='role'">角色 {{ sort==='role'?'↑':'' }}</button></th>
            <th class="tm-actions">操作</th>
          </tr>
        </thead>
        <tbody>
          <template v-if="loading">
            <tr v-for="i in 4" :key="'sk-' + i" aria-busy="true" data-collection-status>
              <td data-collection-status>
                <span v-if="i === 1" class="sk-sr-only" role="status">正在加载成员…</span>
                <div class="sk-cell-person" aria-hidden="true">
                  <span class="sk-bone is-circle" style="width: 32px; height: 32px;" />
                  <div class="sk-list-copy">
                    <span class="sk-bone" style="width: 112px; height: 13px;" />
                    <span class="sk-bone" style="width: 156px; height: 11px;" />
                  </div>
                </div>
              </td>
              <td><span class="sk-bone" aria-hidden="true" style="width: 40px; height: 13px;" /></td>
              <td><span class="sk-bone is-pill" aria-hidden="true" style="width: 58px; height: 22px;" /></td>
              <td class="tm-actions"><span class="sk-bone is-block" aria-hidden="true" style="width: 68px; height: 28px; margin-left: auto;" /></td>
            </tr>
          </template>
          <tr v-else-if="!rows.length" data-collection-status>
            <td colspan="4" class="tm-empty" data-collection-status>
              {{ query || roleFilter !== 'ALL' ? '没有匹配的成员' : active ? '暂无成员' : '团队已停用' }}
              <button v-if="query || roleFilter !== 'ALL'" type="button" class="tm-clear-btn" @click="query = ''; roleFilter = 'ALL'">清除筛选</button>
            </td>
          </tr>
          <tr v-for="m in loading ? [] : rows" :key="m.membershipId">
            <td>
              <div class="tm-person">
                <span class="tm-initial">{{ (m.displayName || '未').slice(0,1).toUpperCase() }}</span>
                <div>
                  <strong>{{ m.displayName || '未设置名称' }}<span v-if="m.membershipId === tenant.membershipId" class="tm-self">（我）</span></strong>
                  <small>{{ m.email || '未绑定邮箱' }}</small>
                </div>
              </div>
            </td>
            <td><span class="tm-status">{{ m.status === 'ACTIVE' ? '正常' : m.status }}</span></td>
            <td><span class="tm-role-pill" :class="m.role === 'OWNER' ? 'is-owner' : m.role === 'ADMIN' ? 'is-admin' : 'is-member'">{{ roleLabel(m.role) }}</span></td>
            <td class="tm-actions">
              <div class="tm-row-actions">
                <template v-if="active && tenant.myRole === 'OWNER' && m.role !== 'OWNER'">
                  <button type="button" class="tm-row-btn" :disabled="saving || busy || refreshPending" @click="open('role', m)">修改角色</button>
                  <div class="tm-more-wrap">
                    <button
                      type="button"
                      class="tm-row-btn tm-more-trigger"
                      aria-label="更多操作"
                      :aria-expanded="openMoreId === m.membershipId"
                      :disabled="saving || busy || refreshPending"
                      @click.stop="toggleMore(m.membershipId, $event)"
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="5" cy="12" r="1.6" fill="currentColor" />
                        <circle cx="12" cy="12" r="1.6" fill="currentColor" />
                        <circle cx="19" cy="12" r="1.6" fill="currentColor" />
                      </svg>
                    </button>
                    <Teleport to="body" v-if="openMoreId === m.membershipId">
                    <div class="tm-more-menu" :style="morePlacement">
                      <button type="button" @click="open('transfer', m)">移交所有权</button>
                      <button
                        v-if="m.role === 'MEMBER' && m.membershipId !== tenant.membershipId"
                        type="button"
                        class="is-danger"
                        @click="open('remove', m)"
                      >移除</button>
                    </div>
                    </Teleport>
                  </div>
                </template>
                <button
                  v-else-if="manager && m.role === 'MEMBER' && m.membershipId !== tenant.membershipId"
                  type="button"
                  class="tm-row-btn tm-danger"
                  :disabled="saving || busy || refreshPending"
                  @click="open('remove', m)"
                >移除</button>
                <button type="button" class="tm-row-btn" @click="$emit('viewPermissions', m.role)">查看权限</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer class="tm-pagination">
      <span>本页 {{ rows.length }} 位成员</span>
      <div class="tm-page-controls">
        <button
          type="button"
          class="tm-page-size-trigger"
          popovertarget="tm-page-sizes"
          :disabled="busy || loading"
        >
          每页 {{ size }} 人
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
        </button>
        <div id="tm-page-sizes" ref="pageSizeMenu" class="tm-page-size-menu" popover role="group" aria-label="每页人数">
          <button
            v-for="option in pageSizes"
            :key="option"
            type="button"
            :aria-pressed="size === option"
            :disabled="busy || loading"
            @click="selectPageSize(option)"
          >
            {{ option }} 人
            <svg v-if="size === option" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8 3 3 7-6" /></svg>
          </button>
        </div>
        <nav class="tm-page-navigation" aria-label="成员分页">
          <button type="button" :disabled="page <= 1 || busy || loading" aria-label="上一页" @click="emit('previous')">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m10 4-4 4 4 4" /></svg>
          </button>
          <span>第 {{ page }} 页</span>
          <button type="button" :disabled="!hasNext || busy || loading" aria-label="下一页" @click="emit('next')">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
          </button>
        </nav>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.tm-more-menu {
  position: fixed; z-index: 30; min-width: 132px; box-sizing: border-box;
  padding: 5px; border-radius: 10px; background: var(--surface);
  border: 1px solid var(--line); box-shadow: 0 6px 20px rgba(25, 25, 27, 0.1);
  display: grid; gap: 2px; text-align: left;
}
.tm-more-menu button {
  width: 100%; height: 32px; min-height: 32px; padding: 0 10px; border: 0; border-radius: 7px;
  background: transparent; text-align: left; font-size: 12.5px; color: var(--ink); box-shadow: none;
}
@media (hover: hover) {
  .tm-more-menu button:hover:not(:disabled) { background: #f2f2f6; }
}
.tm-more-menu button.is-danger { color: #a62b33; }
@media (hover: hover) {
  .tm-more-menu button.is-danger:hover:not(:disabled) { background: #fdf1f2; }
}
</style>
