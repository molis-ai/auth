<script setup lang="ts">
import { roleLabel } from "../../shared/format/role-label.ts";
import { useAccountContext } from "../../shared/api/account-context.ts";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { AuthError } from "../../shared/api/account-client.ts";
import { cursorCollection } from "../../shared/api/cursor-collection.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";
import type { WriteOptions } from "../../shared/api/idempotent-submit.ts";
import TenantMembers from "./TenantMembers.vue";
import { syncCreatedTenant } from "./tenant-selection.ts";
import "./tenant-page.css";

type Tenant = {
  tenantId: string;
  name: string;
  status: string;
  myRole: string;
  membershipId: string;
  membershipVersion: number;
  version: number;
};
type Member = {
  displayName: string;
  email: string | null;
  membershipId: string;
  userId: string;
  role: string;
  status: string;
  version: number;
};
const { client, mutate, submitBusyWrite: submitWrite, discard } = useAccountContext();
const props = defineProps<{
  viewerId: string;
  billingEnabled: boolean;
  busy: boolean;
  refreshPending: (action: string) => boolean;
}>();
const emit = defineEmits<{ expired: [error: unknown]; dispose: []; clearToast: []; openBilling: [tenantId: string] }>();
const canInviteByPhone = document.querySelector<HTMLMetaElement>(
  'meta[name="molis-tenant-invite-channels"]',
)?.content.split(" ").includes("PHONE") ?? false;

const directory = cursorCollection<Tenant>(client);
const memberDirectory = cursorCollection<Member>(client);
const { loading: tenantsLoading, nextCursor: moreTenants } = directory;
const { loading: membersLoading } = memberDirectory;
let directoryRead = 0;
const billingMembership = ref<string>();
const selectedTenant = ref<Tenant>();
const teamTab = ref<"members" | "billing" | "permissions">("members");
const disabledBillingDenied = computed(() => selectedTenant.value?.status === "DISABLED" &&
  !["OWNER", "ADMIN"].includes(selectedTenant.value.myRole));
const tenantSearch = ref("");
const tenants = computed(() => {
  const loaded = directory.items.value;
  const selected = selectedTenant.value;
  const choices = selected && !loaded.some(tenant => tenant.tenantId === selected.tenantId)
    ? [...loaded, selected] : loaded;
  const query = tenantSearch.value.trim().toLowerCase();
  return choices.filter(tenant => tenant.name.toLowerCase().includes(query));
});
const memberPage = ref(1);
const memberSize = ref(10);
const members = computed(() => memberDirectory.pages.value[memberPage.value - 1]?.items ?? []);
const moreMembers = computed(() =>
  memberPage.value < memberDirectory.pages.value.length || Boolean(memberDirectory.nextCursor.value),
);
const creationMode = ref("");
const tenantName = ref("");
const tenantCreateDialog = ref<HTMLDialogElement>();
let disposed = false;

type Section = "policy" | "directory" | "members" | "billing";
const errors = reactive<Partial<Record<Section, { message: string; retry: () => Promise<void> }>>>({});
async function read(section: Section, task: () => Promise<unknown>, restart = task) {
  if (disposed) return;
  delete errors[section];
  try {
    await task();
  } catch (error) {
    if (disposed || (error instanceof AuthError && error.code === "CANCELLED")) return;
    emit("expired", error);
    const retry = error instanceof AuthError && error.code === "INVALID_REQUEST" ? restart : task;
    errors[section] = { message: accountErrorMessage(error), retry: () => read(section, retry, restart) };
  }
}

const tenantPath = (id: string) => "/tenants/" + encodeURIComponent(id);
async function refreshDirectory(reconcileSelection = true) {
  if (disposed) return;
  const request = ++directoryRead;
  if (!(await directory.first("/tenants", 20, { revalidate: true })) || request !== directoryRead) return;
  const selected = selectedTenant.value;
  if (!reconcileSelection || !selected) return;
  let latest: Tenant | undefined;
  try {
    latest = await lookupTenant(selected.tenantId);
  } catch (error) {
    if (disposed || request !== directoryRead || selectedTenant.value !== selected) return;
    if (!(error instanceof AuthError && error.code === "TENANT_DISABLED")) throw error;
    latest = { ...selected, status: "DISABLED" };
  }
  if (disposed || request !== directoryRead || selectedTenant.value !== selected) return;
  selectedTenant.value = latest;
  if (latest?.status !== "ACTIVE") clearMembers();
  else if (latest.membershipId !== selected.membershipId || latest.myRole !== selected.myRole || selected.status !== "ACTIVE") {
    clearMembers();
    await read("members", () => reloadMembers(latest));
  }
}
watch([teamTab, () => selectedTenant.value?.tenantId], async ([tab, tenantId], _, onCleanup) => {
  billingMembership.value = undefined;
  delete errors.billing;
  if (tab !== "billing" || !tenantId || !props.billingEnabled) return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const isCurrent = () => !controller.signal.aborted && !disposed &&
    teamTab.value === "billing" && selectedTenant.value?.tenantId === tenantId;
  await read("billing", async () => {
    if (!isCurrent()) return;
    let latest: Tenant;
    try {
      latest = await client.request<Tenant>(
        tenantPath(tenantId), undefined, "GET", undefined, controller.signal,
      );
    } catch (error) {
      if (!isCurrent()) return;
      const selected = selectedTenant.value;
      if (!(error instanceof AuthError && error.code === "TENANT_DISABLED" && selected)) throw error;
      // The detail endpoint returns this code only after confirming active membership.
      latest = { ...selected, status: "DISABLED" };
      directory.replace(tenant => tenant.tenantId === tenantId, latest);
      clearMembers();
    }
    if (!isCurrent()) return;
    selectedTenant.value = latest;
    billingMembership.value = tenantId;
  });
});
function clearMembers() {
  delete errors.members;
  memberPage.value = 1;
  memberDirectory.clear();
}
async function reloadMembers(tenant: Tenant) {
  if (disposed || selectedTenant.value?.tenantId !== tenant.tenantId || (tenant.status !== "ACTIVE" && tenant.myRole === "MEMBER")) return;
  if (await memberDirectory.first(tenantPath(tenant.tenantId) + "/members", memberSize.value)) {
    memberPage.value = 1;
  }
}
function selectTenant(tenant: Tenant) {
  if (selectedTenant.value?.tenantId === tenant.tenantId) return;
  selectedTenant.value = tenant;
  memberSize.value = 10;
  clearMembers();
  return read("members", () => reloadMembers(tenant));
}
function changeMemberSize(size: number) {
  memberSize.value = size;
  clearMembers();
  const tenant = selectedTenant.value;
  if (tenant) void read("members", () => reloadMembers(tenant));
}
async function nextMemberPage() {
  if (membersLoading.value) return;
  if (memberPage.value < memberDirectory.pages.value.length) {
    memberPage.value++;
  } else {
    await read("members", async () => {
      if (await memberDirectory.more()) memberPage.value++;
    }, async () => {
      if (selectedTenant.value) await reloadMembers(selectedTenant.value);
    });
  }
}
async function lookupTenant(id: string) {
  const loaded = directory.items.value.find(tenant => tenant.tenantId === id);
  if (loaded) return loaded;
  try {
    return await client.request<Tenant>(tenantPath(id));
  } catch (error) {
    if (error instanceof AuthError && error.status === 404) return undefined;
    throw error;
  }
}

function left(id: string) {
  if (selectedTenant.value?.tenantId === id) {
    selectedTenant.value = undefined;
    clearMembers();
  }
  directory.remove(tenant => tenant.tenantId === id);
}
watch(() => tenantName.value.trim(), () => discard("create-tenant"), { flush: "sync" });
function openTenantCreate() {
  tenantName.value = "";
  emit("clearToast");
  tenantCreateDialog.value?.showModal();
}
function closeTenantCreate() {
  if (props.busy) return;
  tenantCreateDialog.value?.close();
  tenantName.value = "";
  emit("clearToast");
}
function createTenant() {
  const name = tenantName.value.trim();
  if (!name) return;
  return mutate<Tenant>("/tenants", { name }, {
    action: "create-tenant",
    success: "团队已创建",
    refreshMessage: "团队已创建，但团队列表或成员暂未刷新。",
    committed: created => {
      tenantCreateDialog.value?.close();
      tenantName.value = "";
      tenantSearch.value = "";
      selectedTenant.value = created;
      memberSize.value = 10;
      clearMembers();
    },
    after: async created => {
      await refreshDirectory(false);
      if (disposed || selectedTenant.value?.tenantId !== created.tenantId) return;
      const current = await lookupTenant(created.tenantId);
      await syncCreatedTenant(created.tenantId, current ? [current] : [], selectedTenant,
        clearMembers, reloadMembers);
    },
  });
}

onMounted(() => {
  void read("policy", async () => {
    creationMode.value = (await client.request<{ mode: string }>("/tenant-creation-policy")).mode;
  });
  void read("directory", async () => {
    await refreshDirectory();
    if (!disposed && !selectedTenant.value && directory.items.value[0]) {
      await selectTenant(directory.items.value[0]);
    }
  });
});
onBeforeUnmount(() => {
  disposed = true;
  directory.clear();
  memberDirectory.clear();
  discard("create-tenant");
  emit("dispose");
});
</script>

<template>
  <section class="console-card collection-page tenant-page">
    <div class="collection-layout">
      <aside class="collection-list" aria-label="团队列表" :aria-busy="tenantsLoading">
        <div class="tenant-rail-head">
          <h1>我的团队</h1>
          <span class="tenant-rail-count">{{ tenants.length }}</span>
        </div>
        <input v-model="tenantSearch" type="search" aria-label="搜索已加载的团队" placeholder="搜索团队…" />
        <button v-if="creationMode === 'SELF_SERVICE'" class="tenant-create-trigger" :disabled="busy" @click="openTenantCreate">＋ 创建团队</button>
        <p v-else-if="creationMode" class="tenant-policy-note">团队由平台创建并分配。</p>
        <div v-if="errors.policy" role="alert">{{ errors.policy.message }} <button @click="errors.policy.retry()">重试</button></div>
        <dialog ref="tenantCreateDialog" class="tenant-create-dialog" aria-labelledby="tenant-create-title" @cancel.prevent="closeTenantCreate">
          <form @submit.prevent="createTenant">
            <header><h2 id="tenant-create-title">创建团队</h2><button type="button" aria-label="关闭创建团队" :disabled="busy" @click="closeTenantCreate">×</button></header>
            <label for="tenant-create-name">团队名称</label>
            <input id="tenant-create-name" v-model="tenantName" maxlength="80" required autofocus autocomplete="off" :disabled="busy" placeholder="例如：产品研发团队" />
            <p>创建后，你将成为该团队的所有者，可以邀请成员加入。</p>
            <footer><button type="button" :disabled="busy" @click="closeTenantCreate">取消</button><button type="submit" :disabled="busy || !tenantName.trim()">{{ busy ? '正在创建…' : '创建' }}</button></footer>
          </form>
        </dialog>

        <div class="tenant-rail-group">
          <p class="tenant-rail-label">团队目录</p>
          <nav class="tenant-directory" aria-label="选择团队">
            <button
              v-for="tenant in tenants"
              :key="tenant.tenantId"
              class="console-row collection-item tenant-choice" data-local-hover
              :class="{ selected: selectedTenant?.tenantId === tenant.tenantId }"
              :aria-current="selectedTenant?.tenantId === tenant.tenantId ? 'true' : undefined"
              :disabled="busy"
              @click="selectTenant(tenant)"
            >
              <i class="tenant-choice-avatar" aria-hidden="true">{{ tenant.name.slice(0, 1) }}</i>
              <div class="tenant-choice-body">
                <div class="tenant-choice-top">
                  <span class="tenant-choice-name">{{ tenant.name }}</span>
                  <i class="tenant-choice-dot" :class="tenant.status === 'ACTIVE' ? 'is-on' : 'is-off'" aria-hidden="true"></i>
                </div>
                <span class="tenant-choice-meta">{{ roleLabel(tenant.myRole) }} · {{ tenant.status === 'ACTIVE' ? '正常' : '已停用' }}</span>
              </div>
            </button>
          </nav>
        </div>

        <LoadingSkeleton v-if="tenantsLoading && !tenants.length" variant="list" :rows="3" label="正在加载团队…" />
        <div v-else-if="errors.directory" role="alert">{{ errors.directory.message }} <button @click="errors.directory.retry()">重试</button></div>
        <p v-else-if="!tenantsLoading && !tenants.length" class="console-muted">{{ tenantSearch ? "已加载的团队中没有匹配项。" : "还没有团队，可前往「待处理」查看收到的邀请。" }}</p>
        <button v-if="moreTenants && !errors.directory" class="tenant-load-more" :disabled="busy || tenantsLoading" @click="read('directory', directory.more, refreshDirectory)">{{ tenantsLoading ? "正在加载…" : "加载更多团队" }}</button>

      </aside>
      <div class="collection-detail">
        <div class="tenant-detail-inner">
          <LoadingSkeleton v-if="!selectedTenant && tenantsLoading" variant="tenant-detail" label="正在加载团队…" />
          <p v-else-if="!selectedTenant" class="collection-empty">选择一个团队，查看成员与管理设置</p>
          <div v-if="teamTab === 'members' && errors.members" role="alert">{{ errors.members.message }} <button @click="errors.members.retry()">重试</button></div>
          <div v-if="teamTab === 'billing' && errors.billing" role="alert">{{ errors.billing.message }} <button @click="errors.billing.retry()">重试</button></div>
          <TenantMembers
            v-if="selectedTenant"
            :key="selectedTenant.tenantId"
            v-model:tab="teamTab"
            :client="client"
            :viewer-id="viewerId"
            :billing-enabled="billingEnabled && billingMembership === selectedTenant.tenantId && !disabledBillingDenied"
            :billing-denied="billingEnabled && billingMembership === selectedTenant.tenantId && disabledBillingDenied"
            :tenant="selectedTenant"
            :members="members"
            :billing-members-page="!membersLoading && memberSize === 10 ? memberDirectory.pages.value[0] : undefined"
            :loading="membersLoading"
            :busy="busy"
            :page="memberPage"
            :size="memberSize"
            :has-next="moreMembers"
            :can-invite-by-phone="canInviteByPhone"
            :refresh-pending="refreshPending('tenant-member:' + selectedTenant.tenantId)"
            :submit-write="submitWrite"
            :discard="discard"
            :reload="reloadMembers"
            :leave="refreshDirectory"
            @expired="emit('expired', $event)"
            @order-access-denied="read('directory', refreshDirectory)"
            @revalidate-tenant="read('directory', refreshDirectory)"
            @open-billing="emit('openBilling', $event)"
            @left="left"
            @previous="memberPage--"
            @next="nextMemberPage"
            @resize="changeMemberSize"
          />
        </div>
      </div>
    </div>
  </section>
</template>
