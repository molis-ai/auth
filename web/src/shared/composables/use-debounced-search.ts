import { ref, watch, type Ref } from "vue";

export function useDebouncedSearch(query: Ref<string>) {
  const applied = ref(query.value.trim());
  let timer: ReturnType<typeof setTimeout> | undefined;

  watch(query, (value, _, onCleanup) => {
    const next = value.trim();
    if (next === applied.value) return;
    timer = setTimeout(() => { applied.value = next; }, 250);
    onCleanup(() => clearTimeout(timer));
  });

  function reset() {
    clearTimeout(timer);
    query.value = "";
    applied.value = "";
  }

  return { applied, reset };
}
