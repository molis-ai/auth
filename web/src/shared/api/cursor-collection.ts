import { computed, getCurrentScope, onScopeDispose, ref, shallowRef } from "vue";
import { AuthError, type AccountClient } from "./account-client.ts";

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

type CollectionClient = Pick<AccountClient, "request"> &
  Partial<Pick<AccountClient, "peekRead" | "invalidateReads">>;

export function cursorCollection<T>(client: CollectionClient) {
  const pages = shallowRef<Page<T>[]>([]);
  const items = computed(() => pages.value.flatMap(page => page.items));
  const nextCursor = computed(() => pages.value.at(-1)?.nextCursor ?? null);
  const loading = ref(false);
  let inFlight: AbortController | undefined;
  let path = "";
  let limit = 20;

  function cancel() {
    inFlight?.abort();
    inFlight = undefined;
    loading.value = false;
  }
  if (getCurrentScope()) onScopeDispose(cancel);

  function clear() {
    cancel();
    pages.value = [];
  }

  function pagePath(cursor: string | null, requestLimit = limit) {
    return path + (path.includes("?") ? "&" : "?") + "limit=" + requestLimit +
      (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
  }

  async function read(cursor: string | null, background = false, requestLimit = limit) {
    inFlight?.abort();
    const request = new AbortController();
    inFlight = request;
    loading.value = !background;
    try {
      const page = await client.request<Page<T>>(
        pagePath(cursor, requestLimit), undefined, "GET", undefined, request.signal,
      );
      if (request.signal.aborted) return false;
      if (cursor && page.nextCursor && pages.value.some(previous => previous.nextCursor === page.nextCursor)) {
        throw Error("分页状态发生变化，请刷新");
      }
      limit = requestLimit;
      pages.value = cursor ? [...pages.value, page] : [page];
      return true;
    } catch (error) {
      if (request.signal.aborted) return false;
      if (error instanceof AuthError && (error.status === 401 || error.status === 403)) pages.value = [];
      throw error;
    } finally {
      if (inFlight === request) {
        inFlight = undefined;
        loading.value = false;
      }
    }
  }

  function first(resource: string, size = 20, { revalidate = false, initialPage }: { revalidate?: boolean; initialPage?: Page<T> } = {}) {
    path = resource;
    limit = size;
    if (initialPage) {
      cancel();
      pages.value = [initialPage];
      return Promise.resolve(true);
    }
    if (revalidate) {
      const target = pagePath(null);
      const cached = client.peekRead?.<Page<T>>(target);
      if (cached) {
        pages.value = [cached];
        client.invalidateReads?.(target);
        return read(null, true);
      }
    }
    return read(null);
  }

  function more() {
    return !inFlight && nextCursor.value ? read(nextCursor.value) : Promise.resolve(false);
  }

  function remove(predicate: (item: T) => boolean) {
    pages.value = pages.value.map(page => ({
      ...page,
      items: page.items.filter(item => !predicate(item)),
    }));
  }

  function replace(predicate: (item: T) => boolean, value: T) {
    pages.value = pages.value.map(page => ({
      ...page,
      items: page.items.map(item => predicate(item) ? value : item),
    }));
  }

  function prepend(value: T) {
    const [firstPage, ...remaining] = pages.value;
    pages.value = [{ items: [value, ...(firstPage?.items ?? [])], nextCursor: firstPage?.nextCursor ?? null }, ...remaining];
  }

  return { pages, items, nextCursor, loading, first, more, clear, remove, replace, prepend,
    resize: (requestLimit: number) => read(null, false, requestLimit),
  };
}

/** Cursor responses are retained for back navigation. Only the selected page is rendered. */
export function cursorPagination<T>(client: CollectionClient) {
  const collection = cursorCollection<T>(client);
  const page = ref(1);
  const size = ref(10);
  const additions = shallowRef<T[]>([]);
  const ordered = computed(() => [...additions.value, ...collection.items.value]);
  const items = computed(() => additions.value.length
    ? ordered.value.slice((page.value - 1) * size.value, page.value * size.value)
    : collection.pages.value[page.value - 1]?.items ?? []);
  const cachedPages = computed(() => additions.value.length
    ? Math.ceil(ordered.value.length / size.value) : collection.pages.value.length);
  const hasNext = computed(() => page.value < cachedPages.value || Boolean(collection.nextCursor.value));
  let resource = "";

  function clear() {
    page.value = 1;
    additions.value = [];
    collection.clear();
  }

  async function first(path: string, limit = size.value, options?: { initialPage?: Page<T>; revalidate?: boolean }) {
    if (path !== resource || limit !== size.value) clear();
    page.value = 1;
    size.value = limit;
    resource = path;
    try {
      const loaded = await collection.first(path, limit, options);
      if (loaded) additions.value = [];
      return loaded;
    } catch (error) {
      if (error instanceof AuthError && (error.status === 401 || error.status === 403)) additions.value = [];
      throw error;
    }
  }

  async function next() {
    if (collection.loading.value || !hasNext.value) return;
    const target = page.value + 1;
    const needsRows = additions.value.length ? ordered.value.length < target * size.value : target > cachedPages.value;
    try {
      if (needsRows && collection.nextCursor.value && !await collection.more()) return;
    } catch (error) {
      if (error instanceof AuthError && (error.status === 401 || error.status === 403)) clear();
      throw error;
    }
    if (target <= cachedPages.value) page.value = target;
  }

  async function resize(limit: number) {
    if (limit === size.value || collection.loading.value) return;
    try {
      if (await collection.resize(limit)) {
        additions.value = [];
        page.value = 1;
        size.value = limit;
      }
    } catch (error) {
      if (error instanceof AuthError && (error.status === 401 || error.status === 403)) clear();
      throw error;
    }
  }

  function prepend(value: T) {
    additions.value = [value, ...additions.value];
    page.value = 1;
  }

  function replace(predicate: (item: T) => boolean, value: T) {
    additions.value = additions.value.map(item => predicate(item) ? value : item);
    collection.replace(predicate, value);
  }

  return { items, page, size, hasNext, first, clear, next, prepend, replace, loading: collection.loading,
    contains: (predicate: (item: T) => boolean) => ordered.value.some(predicate),
    previous: () => { if (!collection.loading.value && page.value > 1) page.value--; },
    resize,
  };
}
