<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useAccountContext } from "../../shared/api/account-context.ts";
import TablePagination from "../../shared/components/TablePagination.vue";
import {
  isCancelled,
  isForbidden,
  isSessionError,
  platformBillingErrorMessage,
  readAbusePage,
  releaseAbuse,
  ScopedWriteKey,
} from "./platform-billing-api.ts";
import {
  abusePolicyLabel,
  abuseStatusLabel,
  abuseTriggerLabel,
  currentShanghaiDayKey,
  formatMicroCny,
  formatTimestamp,
  ownerSubjectLabel,
} from "./platform-billing-format.ts";
import type { AbuseItem, AbuseStats, AbuseStatus } from "./platform-billing-types.ts";

const props = defineProps<{ reloadSignal: number }>();
const emit = defineEmits<{
  expired: [error: unknown];
  notify: [message: string];
  forbidden: [];
}>();
const { client } = useAccountContext();

const statusFilters: ReadonlyArray<{ value: AbuseStatus | ""; label: string }> = [
  { value: "", label: "全部" },
  { value: "LIMITED", label: "受限" },
  { value: "NORMAL", label: "正常" },
];

const queryInput = ref("");
const appliedQuery = ref("");
const statusFilter = ref<AbuseStatus | "">("");
const size = ref(10);
const pageIndex = ref(0);
const pageCursors = ref<(string | null)[]>([null]);
const items = ref<AbuseItem[]>([]);
const nextCursor = ref<string | null>(null);
const stats = ref<AbuseStats | null>(null);
const timeZone = ref("Asia/Shanghai");
const dayKey = ref(currentShanghaiDayKey());
const loading = ref(false);
const loadingInitial = ref(true);
const error = ref("");
const actionNote = ref("");
let mounted = true;
let controller: AbortController | undefined;

const selected = ref<AbuseItem | null>(null);
const releaseDialog = ref<HTMLDialogElement>();
const releasing = ref(false);
const releaseError = ref("");
const releaseKey = new ScopedWriteKey();
let releaseTrigger: HTMLElement | null = null;

const filtered = computed(() => Boolean(appliedQuery.value || statusFilter.value));
const hasNext = computed(() => Boolean(nextCursor.value));

function report(cause: unknown) {
  if (isCancelled(cause)) return;
  if (isSessionError(cause)) {
    emit("expired", cause);
    return;
  }
  if (isForbidden(cause)) {
    emit("forbidden");
    return;
  }
  error.value = platformBillingErrorMessage(cause);
}

async function loadPage(index: number, reset = false) {
  controller?.abort();
  const request = new AbortController();
  controller = request;
  if (reset) {
    pageCursors.value = [null];
    index = 0;
  }
  const cursor = pageCursors.value[index] ?? null;
  loading.value = true;
  error.value = "";
  try {
    const page = await readAbusePage(
      client,
      { status: statusFilter.value, q: appliedQuery.value },
      size.value,
      cursor,
      request.signal,
    );
    if (!mounted || request.signal.aborted) return;
    items.value = page.items;
    nextCursor.value = page.nextCursor;
    stats.value = page.stats;
    timeZone.value = page.timeZone;
    dayKey.value = page.dayKey;
    pageIndex.value = index;
    if (page.nextCursor) pageCursors.value = [...pageCursors.value.slice(0, index + 1), page.nextCursor];
    else pageCursors.value = pageCursors.value.slice(0, index + 1);
  } catch (cause) {
    if (request.signal.aborted || !mounted) return;
    report(cause);
  } finally {
    if (!request.signal.aborted && mounted) {
      loading.value = false;
      loadingInitial.value = false;
    }
  }
}

function runSearch() {
  actionNote.value = "";
  appliedQuery.value = queryInput.value.trim();
  void loadPage(0, true);
}

function clearSearch() {
  actionNote.value = "";
  queryInput.value = "";
  appliedQuery.value = "";
  void loadPage(0, true);
}

function setStatus(value: AbuseStatus | "") {
  if (statusFilter.value === value) return;
  actionNote.value = "";
  statusFilter.value = value;
  void loadPage(0, true);
}

function resetFilters() {
  actionNote.value = "";
  queryInput.value = "";
  appliedQuery.value = "";
  statusFilter.value = "";
  void loadPage(0, true);
}

async function changePage(task: () => Promise<void> | void) {
  try {
    await task();
  } catch (cause) {
    report(cause);
  }
}

function previousPage() {
  if (loading.value || pageIndex.value <= 0) return;
  void loadPage(pageIndex.value - 1);
}

function nextPage() {
  if (loading.value || !nextCursor.value) return;
  void loadPage(pageIndex.value + 1);
}

function resizePage(value: number) {
  if (loading.value || value === size.value) return;
  size.value = value;
  void loadPage(0, true);
}

function changeSize(value: number) {
  void changePage(() => resizePage(value));
}

function openRelease(item: AbuseItem, event: MouseEvent) {
  releaseTrigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  selected.value = item;
  releaseError.value = "";
  actionNote.value = "";
  void nextTick(() => releaseDialog.value?.showModal());
}

function closeRelease() {
  releaseDialog.value?.close();
  selected.value = null;
  releaseError.value = "";
  releasing.value = false;
  if (releaseTrigger?.isConnected) releaseTrigger.focus();
  releaseTrigger = null;
}

async function confirmRelease() {
  if (!selected.value || releasing.value) return;
  releasing.value = true;
  releaseError.value = "";
  const target = selected.value;
  try {
    await releaseAbuse(client, target.id, releaseKey.keyFor({ id: target.id, action: "release" }));
    releaseKey.clear();
    actionNote.value = "已解除该主体的限流状态，连续断流与当日风险已清零。";
    emit("notify", "已解除限流");
    closeRelease();
    await loadPage(0, true);
  } catch (cause) {
    if (isSessionError(cause)) {
      emit("expired", cause);
      return;
    }
    if (isForbidden(cause)) {
      emit("forbidden");
      return;
    }
    releaseError.value = platformBillingErrorMessage(cause);
  } finally {
    releasing.value = false;
  }
}

watch(() => props.reloadSignal, () => {
  actionNote.value = "";
  void loadPage(0, true);
});

onMounted(() => void loadPage(0, true));
onBeforeUnmount(() => {
  mounted = false;
  controller?.abort();
  releaseDialog.value?.close();
});
</script>

<template>
  <div class="pb-risk">
    <p class="pb-time-scope">
      实时风控统计独立于月份筛选，按 {{ timeZone }} 自然日 {{ dayKey }} 更新；手机号与账号的限流状态实时生效。
    </p>

    <div class="pb-kpi-grid">
      <article class="pb-kpi-card" data-risk-kpi="limited">
        <span class="pb-kpi-label">受限主体</span>
        <strong class="pb-kpi-value">{{ stats ? stats.limitedCount : "—" }}</strong>
        <span class="pb-kpi-sub">当前处于 LIMITED 强制非流式策略</span>
      </article>
      <article class="pb-kpi-card" data-risk-kpi="consecutive">
        <span class="pb-kpi-label">连续断流</span>
        <strong class="pb-kpi-value">{{ stats ? stats.consecutiveAbortSubjects : "—" }}</strong>
        <span class="pb-kpi-sub">存在连续断流的主体 · 累计 {{ stats ? stats.consecutiveAbortsTotal : 0 }} 次</span>
      </article>
      <article class="pb-kpi-card" data-risk-kpi="daily-risk">
        <span class="pb-kpi-label">当日风险</span>
        <strong class="pb-kpi-value">{{ formatMicroCny(stats?.dailyRiskMicroCny ?? "0") }}</strong>
        <span class="pb-kpi-sub">统计日 {{ dayKey }}（{{ timeZone }}）</span>
      </article>
      <article class="pb-kpi-card" data-risk-kpi="released">
        <span class="pb-kpi-label">已解除</span>
        <strong class="pb-kpi-value">{{ stats ? stats.releasedCount : "—" }}</strong>
        <span class="pb-kpi-sub">已记录管理员解除的主体数</span>
      </article>
    </div>

    <div v-if="actionNote" class="pb-action-note" role="status">{{ actionNote }}</div>

    <section class="pb-card pb-risk-card" aria-label="风控名单">
      <form class="pb-toolbar" role="search" @submit.prevent="runSearch">
        <div class="pb-search-box">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
          </svg>
          <input
            v-model="queryInput"
            class="pb-search-input"
            type="search"
            maxlength="128"
            aria-label="搜索风控主体"
            placeholder="搜索风控 ID、主体或操作者…"
          />
        </div>
        <button type="submit" class="pb-btn pb-search-btn">搜索</button>
        <button v-if="queryInput || appliedQuery" type="button" class="pb-btn pb-btn-ghost pb-clear-search" @click="clearSearch">清除搜索</button>
        <div class="pb-filter-pills" role="group" aria-label="按风控状态筛选">
          <button
            v-for="option in statusFilters"
            :key="option.value || 'ALL'"
            type="button"
            class="pb-filter-pill"
            :class="{ 'is-active': statusFilter === option.value }"
            :aria-pressed="statusFilter === option.value"
            :data-status-filter="option.value || 'ALL'"
            @click="setStatus(option.value)"
          >{{ option.label }}</button>
        </div>
      </form>

      <div v-if="error" class="pb-alert pb-risk-alert" role="alert">
        <span>{{ error }}</span>
        <button type="button" class="pb-retry" @click="loadPage(pageIndex)">重试</button>
      </div>

      <div v-if="loadingInitial && !items.length" class="pb-loading-card" role="status">
        <span class="pb-loading-title">正在读取实时风控状态…</span>
        <span class="pb-skeleton-line" aria-hidden="true" />
        <span class="pb-skeleton-line" aria-hidden="true" />
        <span class="pb-skeleton-line" aria-hidden="true" />
      </div>

      <template v-else-if="items.length">
        <div v-if="loading" class="pb-refreshing" role="status">正在刷新风控名单…</div>
        <div class="console-table-wrap is-scrollable pb-table-wrap" tabindex="0" role="region" aria-label="风控名单列表">
          <table class="console-table pb-table pb-risk-table">
            <thead>
              <tr>
                <th>主体</th>
                <th>操作者</th>
                <th class="is-numeric">连续断流</th>
                <th class="is-numeric">当日风险</th>
                <th>状态</th>
                <th>策略</th>
                <th>触发 / 解除</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in items" :key="item.id" class="pb-risk-row" :data-abuse-id="item.id">
                <td>
                  <span>{{ ownerSubjectLabel(item.ownerKind, item.ownerId) }}</span>
                  <span class="pb-cell-sub pb-mono">{{ item.id }}</span>
                </td>
                <td>{{ item.actorUserId }}</td>
                <td class="is-numeric">{{ item.consecutiveAborts }}</td>
                <td class="is-numeric">{{ formatMicroCny(item.dailyRiskMicroCny) }}</td>
                <td><span class="pb-status-pill" :data-status="item.status">{{ abuseStatusLabel(item.status) }}</span></td>
                <td>{{ abusePolicyLabel(item.policy) }}</td>
                <td>
                  <span v-if="item.triggerReason" class="pb-cell-sub-block">
                    触发：{{ abuseTriggerLabel(item.triggerReason) }} · {{ formatTimestamp(item.triggeredAt) }}
                  </span>
                  <span v-if="item.releasedAt" class="pb-cell-sub-block">
                    已解除：{{ formatTimestamp(item.releasedAt) }}{{ item.releasedBy ? " · " + item.releasedBy : "" }}
                  </span>
                  <span v-if="!item.triggerReason && !item.releasedAt" class="pb-muted">未触发</span>
                </td>
                <td>
                  <button
                    v-if="item.status === 'LIMITED'"
                    type="button"
                    class="pb-btn pb-btn-small pb-btn-danger pb-release-btn"
                    @click="openRelease(item, $event)"
                  >解除限流</button>
                  <span v-else class="pb-muted">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <TablePagination
          menu-id="pb-abuse-size"
          label="风控名单分页"
          unit="条"
          :sizes="[10, 20, 50]"
          :size="size"
          :page="pageIndex + 1"
          :has-next="hasNext"
          :busy="loading"
          :count-text="'本页 ' + items.length + ' 条'"
          @previous="changePage(previousPage)"
          @next="changePage(nextPage)"
          @resize="changeSize"
        />
      </template>

      <div v-else-if="!error" class="pb-empty-state">
        <div class="pb-empty-title">{{ filtered ? "没有符合条件的风控记录" : "暂无风控记录" }}</div>
        <div class="pb-empty-desc">
          {{ filtered ? "请调整搜索关键词或状态筛选条件。" : "平台尚未记录到连续断流或当日风险异常。" }}
        </div>
        <button v-if="filtered" type="button" class="pb-btn pb-reset-filters" @click="resetFilters">重置筛选</button>
      </div>
    </section>

    <dialog
      ref="releaseDialog"
      class="pb-dialog pb-release-dialog"
      aria-labelledby="pb-release-title"
      @cancel.prevent="closeRelease"
    >
      <div v-if="selected" class="pb-dialog-body">
        <header class="pb-dialog-head">
          <h3 id="pb-release-title">解除限流确认</h3>
          <button type="button" class="pb-dialog-close" aria-label="关闭解除限流确认" :disabled="releasing" @click="closeRelease">×</button>
        </header>
        <div class="pb-dialog-content">
          <p class="pb-confirm-text">
            将解除主体 <strong>{{ ownerSubjectLabel(selected.ownerKind, selected.ownerId) }}</strong>（操作者 {{ selected.actorUserId }}）的限流状态。
            解除后将清零连续断流与当日风险，并恢复 NORMAL 策略；该操作会记录管理员审计。
          </p>
          <dl class="pb-fact-list">
            <div><dt>状态</dt><dd>{{ abuseStatusLabel(selected.status) }} · {{ abusePolicyLabel(selected.policy) }}</dd></div>
            <div><dt>连续断流</dt><dd>{{ selected.consecutiveAborts }} 次</dd></div>
            <div><dt>当日风险</dt><dd>{{ formatMicroCny(selected.dailyRiskMicroCny) }}</dd></div>
            <div><dt>统计日</dt><dd>{{ selected.dayKey }}</dd></div>
          </dl>
          <p v-if="releaseError" class="pb-alert" role="alert">{{ releaseError }}</p>
        </div>
        <footer class="pb-dialog-actions">
          <button type="button" class="pb-btn pb-cancel-release" autofocus :disabled="releasing" @click="closeRelease">取消</button>
          <button type="button" class="pb-btn pb-btn-danger pb-confirm-release" :disabled="releasing" @click="confirmRelease">
            {{ releasing ? "正在解除…" : "确认解除" }}
          </button>
        </footer>
      </div>
    </dialog>
  </div>
</template>

<style src="./platform-billing.css"></style>
