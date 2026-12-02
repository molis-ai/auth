<script setup lang="ts">
import TablePagination from "../../shared/components/TablePagination.vue";

import { platformAuditContext } from "./use-platform-audit.ts";
import { targetKindLabel } from "./platform-audit.ts";

const preloadDrawer = () => import("./AuditEventDrawer.vue").catch(() => undefined);
const { selectedEvent, allEvents, busy, changePage, auditCollection, resetFilters, isFiltered, eventRows } = platformAuditContext.use();
</script>
<template>
  <div v-if="busy && !allEvents.length" class="pa-table-wrap console-table-wrap is-scrollable" style="--table-max-height: 620px; --table-min-width: 720px" tabindex="0" role="region" aria-label="审计日志列表" aria-busy="true">
    <table class="pa-table console-table">
      <thead>
        <tr>
          <th>发生时间</th>
          <th>操作类型</th>
          <th>操作人</th>
          <th>目标对象</th>
          <th>结果</th>
          <th class="pa-align-right">字段变更</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="i in 5" :key="'sk-' + i" data-collection-status>
          <td>
            <span v-if="i === 1" class="sk-sr-only" role="status">正在读取平台审计日志…</span>
            <div class="sk-cell-stack" aria-hidden="true">
              <span class="sk-bone" style="width: 96px; height: 13px;" />
              <span class="sk-bone" style="width: 58px; height: 11px;" />
            </div>
          </td>
          <td><span class="sk-bone" aria-hidden="true" style="width: 118px; height: 14px;" /></td>
          <td><span class="sk-bone" aria-hidden="true" style="width: 88px; height: 14px;" /></td>
          <td><span class="sk-bone" aria-hidden="true" style="width: 108px; height: 14px;" /></td>
          <td><span class="sk-bone is-pill" aria-hidden="true" style="width: 52px; height: 22px;" /></td>
          <td class="pa-align-right"><span class="sk-bone" aria-hidden="true" style="width: 48px; height: 13px; margin-left: auto;" /></td>
        </tr>
      </tbody>
    </table>
    <div class="sk-page-foot" aria-hidden="true"><span class="sk-bone" style="width:96px;height:14px" /></div>
  </div>

  <template v-else-if="allEvents.length">
    <div class="pa-table-wrap console-table-wrap is-scrollable" style="--table-max-height: 620px; --table-min-width: 720px" tabindex="0" role="region" aria-label="审计日志列表">
      <table class="pa-table console-table">
        <thead>
          <tr>
            <th>发生时间</th>
            <th>操作类型</th>
            <th>操作人</th>
            <th>目标对象</th>
            <th>结果</th>
            <th class="pa-align-right">字段变更</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="{ event: ev, timestamp, relative, operationMeta, actorLabel, targetTone } in eventRows"
            :key="ev.auditEventId" :data-event-id="ev.auditEventId" v-memo="[ev, selectedEvent?.auditEventId === ev.auditEventId]"
            :class="{ 'is-selected': selectedEvent?.auditEventId === ev.auditEventId }"
            tabindex="0"
            @pointerenter="preloadDrawer" @focus="preloadDrawer" @click="selectedEvent = ev"
            @keydown.space.prevent="selectedEvent = ev" @keydown.enter.prevent="selectedEvent = ev"
          >
            <td>
              <div class="pa-time-main pa-num pm-num">{{ timestamp }}</div>
              <div class="pa-time-rel pm-time-rel">{{ relative }}</div>
            </td>
            <td>
              <div class="pa-op-title pm-op-title">{{ operationMeta.label }}</div>
            </td>
            <td>
              <div class="pa-actor-name pm-actor-name">{{ actorLabel }}</div>
            </td>
            <td>
              <div class="pa-target-cell">
                <span class="pa-kind-tag" :class="'is-' + targetTone">
                  {{ targetKindLabel(ev.target.kind) }}
                </span>
                <span class="pa-mono pa-target-id pm-mono" :title="ev.target.id">{{ ev.target.id }}</span>
              </div>
              <div v-if="ev.tenantName || (ev.tenantId && ev.tenantId !== ev.target.id)" class="pa-time-rel pa-tenant-hint pm-time-rel">
                所属团队：{{ ev.tenantName ?? ev.tenantId }}
              </div>
            </td>
            <td>
              <span class="pa-pill pm-pill" :class="ev.result === 'SUCCEEDED' ? 'is-success' : 'is-danger'">
                {{ ev.result === "SUCCEEDED" ? "成功" : "已拒绝" }}
              </span>
            </td>
            <td class="pa-align-right pa-nowrap">
              <span v-if="ev.changes && ev.changes.length" class="pa-pill is-accent pa-num pm-pill pm-num">
                {{ ev.changes.length }} 项变更
              </span>
              <span v-else class="pa-no-diff">无字段差异</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <TablePagination menu-id="platform-audit-size" label="审计记录分页" unit="条" :sizes="[10, 20, 50]"
      :size="auditCollection.size.value" :page="auditCollection.page.value" :has-next="auditCollection.hasNext.value" :busy="busy"
      :count-text="'本页 ' + allEvents.length + ' 条'" @previous="auditCollection.previous" @next="changePage(auditCollection.next)" @resize="limit => changePage(() => auditCollection.resize(limit))" />
  </template>

  <div v-else class="pa-empty-state pm-empty-state">
    <div class="pa-empty-icon pm-empty-icon" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
        <path d="M14 2v6h6" />
      </svg>
    </div>
    <div class="pa-empty-title pm-empty-title">{{ isFiltered ? "没有匹配的审计事件" : "暂无平台审计记录" }}</div>
    <div class="pa-empty-desc pm-empty-desc">
      {{ isFiltered
        ? "请调整左侧分类、结果过滤或搜索关键词。"
        : "管理员更改用户权限、团队、应用或订阅后，记录会显示在这里。" }}
    </div>
    <button
      v-if="isFiltered"
      type="button"
      class="pa-btn pa-btn-secondary pm-button"
      @click="resetFilters"
    >
      重置全部筛选
    </button>
  </div>
</template>
