import { computed, ref, watch, type Ref, type WatchSource } from "vue";
import type { Capability } from "./types.ts";

export const policyPageSizes = [5, 10, 20] as const;

export function matchesPermission(capability: Capability, search: string) {
  const query = search.trim().toLocaleLowerCase();
  return capability.name.toLocaleLowerCase().includes(query)
    || capability.description.toLocaleLowerCase().includes(query);
}

export function usePolicyPage(capabilities: Readonly<Ref<Capability[]>>, filters: WatchSource[]) {
  const page = ref(1);
  const size = ref(10);
  const pages = computed(() => Math.max(1, Math.ceil(capabilities.value.length / size.value)));
  const rows = computed(() => capabilities.value.slice((page.value - 1) * size.value, page.value * size.value));
  watch([...filters, size], () => { page.value = 1; }, { flush: "sync" });
  watch(pages, lastPage => { page.value = Math.min(page.value, lastPage); }, { flush: "sync" });
  return { page, size, pages, rows };
}
