<script setup lang="ts">
import { formatAuditTimestamp } from "../../shared/format/date.ts";
import { copyToClipboard } from "../../shared/format/clipboard.ts";
import "./platform-primitives.css";
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import {
  auditActorLabel,
  auditOperationMeta,
  auditFieldLabel,
  auditValueLabel,
  targetKindLabel,
  targetKindTone,
  type AuditEvent,
} from "./platform-audit.ts";

const props = defineProps<{
  event: AuditEvent | null;
  canOpenTenant: boolean;
}>();

const emit = defineEmits<{
  close: [];
  notify: [message: string];
  openTenant: [tenantId: string];
}>();

const operationInfo = computed(() =>
  props.event ? auditOperationMeta(props.event.operation) : null,
);
const isSucceeded = computed(() => props.event?.result === "SUCCEEDED");
const expanded = ref(false);
const rawJson = computed(() => expanded.value && props.event ? JSON.stringify(props.event, null, 2) : "");
const changes = computed(() => (props.event?.changes ?? []).map(change => ({
  field: auditFieldLabel(change.field),
  beforeText: auditValueLabel(change.field, change.before),
  afterText: auditValueLabel(change.field, change.after),
})));

async function copyId(value: string, label: string) {
  const ok = await copyToClipboard(value);
  emit("notify", ok ? `已复制${label}` : `${label}：${value}`);
}

const closeButton = ref<HTMLButtonElement>();
function closeOutside(event: MouseEvent) {
  if (event.target !== dialog.value || !dialog.value) return;
  const rect = dialog.value.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom) emit("close");
}
function trapTab(event: KeyboardEvent) {
  const stops = dialog.value?.querySelectorAll<HTMLElement>("button:enabled,summary");
  if (!stops?.length) return;
  const first = stops[0]!;
  const last = stops[stops.length - 1]!;
  const destination = event.shiftKey ? last : first;
  if (document.activeElement === (event.shiftKey ? first : last)) {
    event.preventDefault();
    destination.focus();
  }
}
const dialog = ref<HTMLDialogElement>();
let previousFocus: HTMLElement | null = null;
onMounted(async () => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  await nextTick();
  dialog.value?.showModal();
  closeButton.value?.focus();
});
onBeforeUnmount(() => {
  dialog.value?.close();
  if (previousFocus?.isConnected) previousFocus.focus();
});
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" v-if="event && operationInfo" class="ad-drawer"
      aria-labelledby="ad-drawer-title" @keydown.tab="trapTab" @cancel.prevent="emit('close')" @click="closeOutside">
        <header class="ad-head">
          <div class="ad-head-copy">
            <div class="ad-head-row">
              <h3 id="ad-drawer-title">{{ operationInfo.label }}</h3>
              <span class="ad-pill pm-pill" :class="isSucceeded ? 'is-success' : 'is-danger'">
                {{ isSucceeded ? "执行成功" : "已拒绝" }}
              </span>
            </div>

          </div>
          <button type="button" class="ad-close" aria-label="关闭审计详情" ref="closeButton" @click="emit('close')">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </header>

        <div class="ad-body">
          <section class="ad-section">
            <h4 class="ad-section-title">操作信息</h4>
            <div class="ad-meta-grid">
              <div class="ad-meta-box is-full">
                <div class="ad-meta-label">审计记录 ID</div>
                <div class="ad-meta-row">
                  <span class="ad-mono ad-meta-ink">{{ event.auditEventId }}</span>
                  <button type="button" class="ad-link-btn" @click="copyId(event.auditEventId, '事件 ID')">复制</button>
                </div>
              </div>

              <div v-if="event.reason" class="ad-meta-box is-full">
                <div class="ad-meta-label">操作原因</div>
                <div class="ad-meta-val">{{ event.reason }}</div>
              </div>

              <div v-if="event.requestId" class="ad-meta-box is-full">
                <div class="ad-meta-label">请求编号</div>
                <div class="ad-meta-row">
                  <span class="ad-mono ad-meta-ink">{{ event.requestId }}</span>
                  <button type="button" class="ad-link-btn" @click="copyId(event.requestId, '请求编号')">复制</button>
                </div>
              </div>

              <div class="ad-meta-box">
                <div class="ad-meta-label">发生时间</div>
                <div class="ad-meta-val ad-num">{{ formatAuditTimestamp(event.occurredAt) }}</div>
              </div>

              <div class="ad-meta-box">
                <div class="ad-meta-label">操作人</div>
                <div class="ad-meta-val">
                  <div class="ad-actor-primary">{{ auditActorLabel(event) }}</div>
                  <div v-if="event.actorDisplayName" class="ad-mono">{{ event.actorUserId }}</div>
                </div>
              </div>

              <div class="ad-meta-box">
                <div class="ad-meta-label">目标类型</div>
                <div class="ad-meta-val">
                  <span class="ad-kind-tag" :class="'is-' + targetKindTone(event.target.kind)">
                    {{ targetKindLabel(event.target.kind) }}
                  </span>
                </div>
              </div>

              <div class="ad-meta-box">
                <div class="ad-meta-label">目标 ID</div>
                <div class="ad-meta-val ad-mono ad-meta-ink">{{ event.target.id }}</div>
              </div>

              <div class="ad-meta-box is-full">
                <div class="ad-meta-label">关联团队</div>
                <div class="ad-meta-row">
                  <template v-if="event.tenantId">
                    <span class="ad-meta-val">
                      <strong>{{ event.tenantName ?? event.tenantId }}</strong>
                      <span v-if="event.tenantName && event.tenantName !== event.tenantId" class="ad-mono"> ({{ event.tenantId }})</span>
                    </span>
                    <button
                      v-if="canOpenTenant"
                      type="button"
                      class="ad-link-btn"
                      @click="emit('close'); emit('openTenant', event.tenantId)"
                    >
                      前往该团队 →
                    </button>
                  </template>
                  <span v-else class="ad-muted-empty">与团队无关</span>
                </div>
              </div>
            </div>
          </section>

          <section class="ad-section">
            <h4 class="ad-section-title">变更明细</h4>
            <table v-if="changes.length" class="ad-diff-table">
              <thead>
                <tr>
                  <th style="width: 28%;">字段</th>
                  <th style="width: 36%;">变更前</th>
                  <th style="width: 36%;">变更后</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(change, idx) in changes" :key="change.field + '-' + idx">
                  <td class="ad-mono ad-diff-field">{{ change.field }}</td>
                  <td>
                    <span v-if="change.beforeText !== null" class="ad-diff-before">
                      {{ change.beforeText }}
                    </span>
                    <span v-else class="ad-diff-null">— (空)</span>
                  </td>
                  <td>
                    <span v-if="change.afterText !== null" class="ad-diff-after">
                      {{ change.afterText }}
                    </span>
                    <span v-else class="ad-diff-null">— (空)</span>
                  </td>
                </tr>
              </tbody>
            </table>
            <div v-else class="ad-empty-diff">
              {{ isSucceeded
                ? "本次操作没有可显示的字段变更。"
                : "操作已被拒绝，未更改数据。" }}
            </div>
          </section>

          <section class="ad-section">
            <details class="ad-details" @toggle="expanded = ($event.currentTarget as HTMLDetailsElement).open">
              <summary>查看原始记录</summary>
              <pre v-if="expanded" class="ad-json">{{ rawJson }}</pre>
            </details>
          </section>
        </div>
    </dialog>
  </Teleport>
</template>

<style>
.ad-drawer::backdrop { background: var(--pm-overlay); backdrop-filter: blur(2px); }
html:has(.ad-drawer[open]) { overflow: hidden; }
.ad-drawer {
  position: fixed; inset: 0 0 0 auto; margin: 0; padding: 0; border: 0;
  width: min(500px, 100vw); max-width: 100vw; height: 100dvh; max-height: 100dvh;
  background: var(--surface); color: var(--ink); box-shadow: var(--pm-shadow);
  font: 13px/1.55 var(--auth-font-family);
}
.ad-drawer[open] { display: flex; flex-direction: column; }
.ad-head, .ad-meta-row, .ad-head-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ad-head { padding: 18px 22px; border-bottom: 1px solid var(--line); }
.ad-head-row, .ad-meta-row { flex-wrap: wrap; }
.ad-head h3, .ad-section h4 { margin: 0; }
.ad-close { display: grid; place-items: center; min-width: 32px; height: 32px; }
.ad-close, .ad-link-btn { border: 0; background: transparent; color: var(--accent); }
.ad-body { display: grid; align-content: start; gap: 18px; overflow: auto; padding: 18px 22px; }
.ad-section { display: grid; gap: 8px; min-width: 0; }
.ad-meta-grid { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 10px; }
.ad-meta-box, .ad-empty-diff { min-width: 0; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--pm-subtle); }
.ad-meta-box.is-full { grid-column: 1 / -1; }
.ad-meta-box, .ad-diff-table td { overflow-wrap: anywhere; }
.ad-meta-label, .ad-muted-empty, .ad-diff-null, .ad-section-title { color: var(--muted); }
.ad-meta-label { font-size: 12px; }
.ad-mono, .ad-json { font-family: var(--pm-mono); }
.ad-kind-tag, .ad-diff-before, .ad-diff-after { padding: 2px 6px; border-radius: 5px; }
.ad-kind-tag { color: var(--accent); background: var(--accent-soft); }
.ad-diff-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.ad-diff-table :is(th,td) { padding: 8px 10px; border-bottom: 1px solid var(--line); text-align: left; }
.ad-diff-table th { background: var(--pm-subtle); }
.ad-diff-before { color: var(--pm-danger); background: var(--pm-danger-bg); text-decoration: line-through; }
.ad-diff-after { color: var(--pm-success); background: var(--pm-success-bg); }
.ad-details summary { cursor: pointer; }
.ad-json { overflow: auto; padding: 12px; border-radius: 8px; color: var(--line); background: var(--primary); }
@media (max-width: 640px) {
  .ad-meta-grid { grid-template-columns: 1fr; }
  .ad-drawer :is(button,summary) { min-height: 44px; }
}
</style>
