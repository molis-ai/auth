<script setup lang="ts">
import { ref } from "vue";

const props = defineProps<{
  menuId: string;
  label: string;
  unit: string;
  countText: string;
  sizes: readonly number[];
  size: number;
  page: number;
  pages?: number;
  hasNext: boolean;
  busy?: boolean;
}>();
const emit = defineEmits<{ resize: [size: number]; previous: []; next: [] }>();
const menu = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();

function selectSize(size: number) {
  menu.value?.hidePopover();
  if (size !== props.size) {
    emit("resize", size);
  }
  trigger.value?.focus();
}
</script>

<template>
  <footer class="tm-pagination" :style="{ '--page-size-anchor': '--' + menuId }">
    <span>{{ countText }}</span>
    <div class="tm-page-controls">
      <button ref="trigger" type="button" class="tm-page-size-trigger" :popovertarget="menuId" :disabled="busy">
        每页 {{ size }} {{ unit }}
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
      </button>
      <div :id="menuId" ref="menu" class="tm-page-size-menu" popover role="group" :aria-label="unit === '人' ? '每页人数' : '每页项数'">
        <button v-for="option in sizes" :key="option" type="button" :aria-pressed="size === option" :disabled="busy" @click="selectSize(option)" @keydown.enter.prevent="selectSize(option)">
          {{ option }} {{ unit }}
          <svg v-if="size === option" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8 3 3 7-6" /></svg>
        </button>
      </div>
      <nav class="tm-page-navigation" :aria-label="label">
        <button type="button" :disabled="page <= 1 || busy" aria-label="上一页" @click="emit('previous')">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m10 4-4 4 4 4" /></svg>
        </button>
        <span>第 {{ page }}{{ pages ? ' / ' + pages : '' }} 页</span>
        <button type="button" :disabled="!hasNext || busy" aria-label="下一页" @click="emit('next')">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
        </button>
      </nav>
    </div>
  </footer>
</template>

<style scoped src="./table-pagination.css"></style>
