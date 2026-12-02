import { useAccountContext } from "../../shared/api/account-context.ts";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AuthError } from "../../shared/api/account-client.ts";
import { cursorCollection, cursorPagination } from "../../shared/api/cursor-collection.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";
import {
  auditActorLabel,
  auditOperationMeta,
  copyToClipboard,
  formatAuditTimestamp,
  formatRelativeAuditTime,
  type AuditEvent,
} from "./platform-audit.ts";
import { platformTenantPath as teamPath, tenantOwner, type PlatformTenant, type PlatformTenantMember } from "./platform-tenants.ts";
import { useDebouncedSearch } from "../../shared/composables/use-debounced-search.ts";
import type PlatformTenantDialogs from "./PlatformTenantDialogs.vue";

import { createRequiredContext, type EmitFor } from "../../shared/composables/create-required-context.ts";

export type Props = {
  capabilities: readonly string[];
  initialTenantId?: string;
};
export type Events = {
  expired: [error: unknown];
  notify: [message: string];
  openAudit: [tenantId: string];
};
type Emit = EmitFor<Events>;

export function usePlatformTenants(props: Props, emit: Emit) {
  const { client, submitWrite } = useAccountContext();

  const canCreate = computed(() => props.capabilities.includes("TENANT_CREATE"));
  const canSetStatus = computed(() => props.capabilities.includes("TENANT_STATUS"));
  const hasUserRead = computed(() => props.capabilities.includes("USER_READ"));
  const hasAuditRead = computed(() => props.capabilities.includes("AUDIT_READ"));

  const tenantCollection = cursorCollection<PlatformTenant>(client);
  const tenants = tenantCollection.items;
  const nextCursor = tenantCollection.nextCursor;
  const loadingMore = computed(() => tenantCollection.loading.value && tenants.value.length > 0);

  const memberCollection = cursorPagination<PlatformTenantMember>(client);
  const members = memberCollection.items;
  const scopeLoading = ref(false);
  const scopeFailed = ref(false);
  const membersLoading = computed(() => scopeLoading.value || memberCollection.loading.value);
  const auditsLoading = computed(() => hasAuditRead.value && scopeLoading.value);
  const detail = ref<PlatformTenant>();
  const detailRequested = ref(Boolean(props.initialTenantId));
  const initialLoading = ref(true);
  const directoryLoading = computed(() => initialLoading.value || tenantCollection.loading.value);

  let scopeRead: AbortController | undefined;
  let scopeRequest = Promise.resolve();
  const auditEvents = ref<AuditEvent[]>([]);
  const selectedTenantId = ref(props.initialTenantId ?? "");
  const search = ref("");
  const { applied: appliedSearch, reset: resetSearch } = useDebouncedSearch(search);
  const statusFilter = ref<"ALL" | "ACTIVE" | "DISABLED">("ALL");
  const busy = ref(false);
  const message = ref("");
  const activeAuditEvent = ref<AuditEvent | null>(null);

  const dialogs = ref<InstanceType<typeof PlatformTenantDialogs>>();
  let active = true;

  const hasFilters = computed(() => statusFilter.value !== "ALL" || Boolean(appliedSearch.value));
  const selectedTenant = computed(() =>
    (detail.value?.tenantId === selectedTenantId.value ? detail.value : undefined)
      ?? tenants.value.find(team => team.tenantId === selectedTenantId.value)
      ?? (detailRequested.value ? null : tenants.value[0] ?? null),
  );
  const selectedOwner = computed(() => selectedTenant.value ? tenantOwner(selectedTenant.value) : null);
  const relatedAudits = auditEvents;
  const latestRelatedAudit = computed(() => relatedAudits.value[0] ?? null);
  watch(() => props.initialTenantId, tenantId => {
    if (!tenantId) return;
    detailRequested.value = true;
    selectedTenantId.value = tenantId;
  });

  async function run(task: () => Promise<void>) {
    if (busy.value) return;
    busy.value = true;
    message.value = "";
    try {
      await task();
    } catch (error) {
      if (!active || (error instanceof AuthError && error.code === "CANCELLED")) return;
      message.value = accountErrorMessage(error);
      emit("expired", error);
    } finally {
      if (active) busy.value = false;
    }
  }

  function reportError(error: unknown) {
    if (!active || (error instanceof AuthError && error.code === "CANCELLED")) return;
    message.value = accountErrorMessage(error);
    emit("expired", error);
  }

  async function loadScope(tenantId: string | undefined, keepMembers = false) {
    scopeRead?.abort();
    scopeFailed.value = false;
    scopeLoading.value = Boolean(tenantId);
    if (!keepMembers) {
      auditEvents.value = [];
      memberCollection.clear();
    }
    if (!tenantId) return;
    const request = new AbortController();
    scopeRead = request;
    const path = teamPath(tenantId);
    const resource = path + "?" + new URLSearchParams({ include: hasAuditRead.value ? "members,recentAudit" : "members" });
    type Detail = PlatformTenant & { members: {items: PlatformTenantMember[]; nextCursor: string | null}; recentAudit?: AuditEvent[] };
    let seeded = false;
    function apply(team: Detail) {
      detail.value = team;
      tenantCollection.replace(t => t.tenantId === tenantId, team);
      if (!seeded || (memberCollection.page.value === 1 && memberCollection.size.value === 10 && !memberCollection.loading.value)) {
        void memberCollection.first(path + "/members", 10, { initialPage: team.members });
        seeded = true;
      }
      auditEvents.value = team.recentAudit ?? [];
    }
    try {
      const cached = client.peekRead<Detail>(resource);
      if (cached) {
        apply(cached);
        scopeLoading.value = false;
        client.invalidateReads(resource);
      }
      const team = await client.request<Detail>(resource, undefined, "GET", undefined, request.signal);
      if (!request.signal.aborted) apply(team);
    } catch (error) {
      if (!request.signal.aborted) {
        scopeFailed.value = true;
        detailRequested.value = false;
        auditEvents.value = [];
        memberCollection.clear();
        reportError(error);
      }
    } finally {
      if (scopeRead === request) scopeLoading.value = false;
    }
  }

  async function load(showFeedback = false) {
    const params = new URLSearchParams();
    if (statusFilter.value !== "ALL") params.set("status", statusFilter.value);
    if (appliedSearch.value) params.set("q", appliedSearch.value);
    const path = params.size ? `/platform/tenants?${params}` : "/platform/tenants";
    const tenantId = selectedTenantId.value || selectedTenant.value?.tenantId;
    const [loaded] = await Promise.all([
      tenantCollection.first(path, 30, { revalidate: true }),
      showFeedback && tenantId ? loadScope(tenantId, true) : Promise.resolve(),
    ]);
    if (loaded && showFeedback && active && !scopeFailed.value) emit("notify", "已同步最新平台团队列表");
  }

  function applyCommitted(team: PlatformTenant) {
    const previous = selectedTenant.value;
    const matchesId = (row: PlatformTenant) => row.tenantId === team.tenantId;
    const updated = { ...(previous && matchesId(previous) ? previous : undefined), ...team };
    selectedTenantId.value = team.tenantId;
    detailRequested.value = true;
    detail.value = updated;
    if (statusFilter.value === "ALL" || statusFilter.value === team.status) {
      tenantCollection.replace(matchesId, updated);
    } else {
      tenantCollection.remove(matchesId);
    }
    if (previous?.tenantId === team.tenantId) scopeRequest = loadScope(team.tenantId, true);
  }

  async function refreshCommitted(_team: PlatformTenant, created: boolean) {
    await nextTick();
    if (!active) return;
    if (created || hasFilters.value) await load();
    await scopeRequest;
  }

  function selectTenant(tenantId: string) {
    detail.value = undefined;
    detailRequested.value = false;
    selectedTenantId.value = tenantId;
  }

  function resetFilters() {
    resetSearch();
    statusFilter.value = "ALL";
  }

  async function copyField(value: string, label: string) {
    const ok = await copyToClipboard(value);
    emit("notify", ok ? `已复制${label}` : `${label}：${value}`);
  }

  watch([appliedSearch, statusFilter], () => {
    message.value = "";
    selectTenant("");
    tenantCollection.clear();
    void load().catch(reportError);
  });
  watch(() => selectedTenantId.value || selectedTenant.value?.tenantId, tenantId => {
    activeAuditEvent.value = null;
    scopeRequest = loadScope(tenantId);
  }, { immediate: true });
  onMounted(() => {
    void load().catch(reportError).finally(() => { initialLoading.value = false; });
  });
  onBeforeUnmount(() => {
    active = false;
    scopeRead?.abort();
    tenantCollection.clear();
    memberCollection.clear();
  });
  const preloadDialogs = () => import("./PlatformTenantDialogs.vue").catch(() => undefined);
  return { scopeFailed, auditsLoading, preloadDialogs, client, submitWrite, canCreate, canSetStatus, hasUserRead, hasAuditRead, tenantCollection, tenants, nextCursor, loadingMore, members, membersLoading, memberCollection, detailRequested, directoryLoading, busy, message, relatedAudits, latestRelatedAudit, activeAuditEvent, selectedTenant, selectedOwner, search, statusFilter, dialogs, hasFilters, tenantOwner, selectTenant, resetFilters, reportError, run, load, copyField, formatAuditTimestamp, formatRelativeAuditTime, auditOperationMeta, auditActorLabel, applyCommitted, refreshCommitted, emit };
}

export const platformTenantsContext = createRequiredContext<ReturnType<typeof usePlatformTenants>>("PlatformTenants");
