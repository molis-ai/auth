<script lang="ts">
let closeCurrentTip: (() => void) | undefined;
</script>

<script setup lang="ts">
import { onBeforeUnmount, ref, useId, watch } from "vue";

const props = withDefaults(defineProps<{
  text: string;
  label: string;
  align?: "center" | "start" | "end";
}>(), { align: "center" });

const tipId = "info-tip-" + useId();
const trigger = ref<HTMLButtonElement>();
const bubble = ref<HTMLElement>();
const open = ref(false);
const placement = ref<{ left: number; top: number; side: "above" | "below" }>();
let pinned = false;
let hovering = false;
let keyboardFocused = false;
let closeTimer: ReturnType<typeof setTimeout> | undefined;

function dismiss() {
  clearTimeout(closeTimer);
  if (closeCurrentTip === dismiss) closeCurrentTip = undefined;
  pinned = false;
  hovering = false;
  open.value = false;
}

function show() {
  clearTimeout(closeTimer);
  if (open.value) return;
  closeCurrentTip?.();
  closeCurrentTip = dismiss;
  placement.value = undefined;
  open.value = true;
}

function toggle() {
  if (open.value && pinned) dismiss();
  else {
    show();
    pinned = true;
  }
}

function enter(event: PointerEvent) {
  if (event.pointerType !== "mouse") return;
  hovering = true;
  show();
}

function leave(event: PointerEvent) {
  if (event.pointerType !== "mouse") return;
  hovering = false;
  clearTimeout(closeTimer);
  if (!pinned && !keyboardFocused) closeTimer = setTimeout(dismiss, 160);
}

function focus() {
  // Pointer focus must leave the first tap free to open the tip.
  if (!trigger.value?.matches(":focus-visible")) return;
  keyboardFocused = true;
  show();
}

function blur() {
  keyboardFocused = false;
  if (!hovering && !pinned) dismiss();
}

function positionTip() {
  if (!trigger.value || !bubble.value) return;
  const anchor = trigger.value.getBoundingClientRect();
  const { width, height } = bubble.value.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  if (anchor.bottom <= 0 || anchor.top >= clientHeight || anchor.right <= 0 || anchor.left >= clientWidth) {
    dismiss();
    return;
  }

  const margin = 16;
  const gap = 8;
  const alignedLeft = props.align === "start" ? anchor.left
    : props.align === "end" ? anchor.right - width
    : anchor.left + (anchor.width - width) / 2;
  const above = anchor.top - gap - height;
  const below = anchor.bottom + gap;
  const opensBelow = above < margin && (below + height <= clientHeight - margin ||
    anchor.top < clientHeight - anchor.bottom);
  placement.value = {
    left: Math.max(margin, Math.min(alignedLeft, clientWidth - margin - width)),
    top: Math.max(margin, Math.min(opensBelow ? below : above, clientHeight - margin - height)),
    side: opensBelow ? "below" : "above",
  };
}

watch(open, (visible, _, onCleanup) => {
  if (!visible) return;
  const listeners = new AbortController();
  const { signal } = listeners;
  positionTip();
  document.addEventListener("pointerdown", event => {
    const path = event.composedPath();
    if ((trigger.value && path.includes(trigger.value)) || (bubble.value && path.includes(bubble.value))) return;
    dismiss();
  }, { capture: true, signal });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") dismiss();
  }, { signal });
  window.addEventListener("resize", positionTip, { signal });
  window.addEventListener("scroll", positionTip, { capture: true, passive: true, signal });
  onCleanup(() => listeners.abort());
}, { flush: "post" });

onBeforeUnmount(dismiss);
</script>

<template>
  <span class="info-tip">
    <button
      ref="trigger"
      type="button"
      class="info-tip-trigger"
      :aria-label="label"
      :aria-expanded="open"
      :aria-describedby="open ? tipId : undefined"
      @pointerenter="enter"
      @pointerleave="leave"
      @focus="focus"
      @blur="blur"
      @click="toggle"
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true">
        <circle cx="8" cy="8" r="6.5" />
        <path d="M8 7.4v3.6M8 5h.01" />
      </svg>
    </button>
    <Teleport to="body">
      <span
        v-if="open"
        :id="tipId"
        ref="bubble"
        class="info-tip-bubble"
        role="tooltip"
        :data-side="placement?.side"
        :style="placement ? { left: placement.left + 'px', top: placement.top + 'px' } : { visibility: 'hidden' }"
        @pointerenter="enter"
        @pointerleave="leave"
      >{{ text }}</span>
    </Teleport>
  </span>
</template>

<style scoped>
.info-tip { display: inline-flex; flex: none; vertical-align: middle; }
.info-tip .info-tip-trigger {
  display: inline-grid; place-items: center; flex: none;
  width: 24px; height: 24px; min-height: 24px; padding: 0; margin: 0;
  border: 0; border-radius: 4px; background: transparent; color: #8b8b96; cursor: help;
}
.info-tip .info-tip-trigger:focus-visible { background: transparent; color: var(--ink); }
@media (hover: hover) {
  .info-tip .info-tip-trigger:enabled:hover { background: transparent; color: var(--ink); }
}
.info-tip .info-tip-trigger:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.info-tip-bubble {
  position: fixed; z-index: 40; box-sizing: border-box;
  width: max-content; max-width: min(260px, calc(100vw - 32px));
  padding: 9px 12px; border: 1px solid #dcdcde; border-radius: 9px;
  background: var(--surface); box-shadow: 0 8px 24px rgba(25, 25, 27, 0.12);
  color: #36363d; font-size: 12px; font-weight: 400; line-height: 1.55;
  text-align: left; overflow-wrap: anywhere;
}
/* Bridge the gap so the bubble stays open while the pointer moves into it. */
.info-tip-bubble::after { content: ""; position: absolute; inset-inline: 0; height: 9px; }
.info-tip-bubble[data-side="above"]::after { top: 100%; }
.info-tip-bubble[data-side="below"]::after { bottom: 100%; }
</style>
