import { cursorCollection } from "../../shared/api/cursor-collection.ts";
import { useDebouncedSearch } from "../../shared/composables/use-debounced-search.ts";
import { useAccountContext } from "../../shared/api/account-context.ts";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AuthError } from "../../shared/api/account-client.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";

export type Props = {
  capabilities: string[];
  busy: boolean;
};

interface Application {
  applicationId: string;
  name: string;
  status: string;
  version: number;
  clientCount?: number;
}

export function usePlatformApplications(props: Props) {
  const { client, submitBusyWrite, mutate, discard, expireAccount, expireWithToast } = useAccountContext();

  const applicationSearch = ref("");

  const directory = cursorCollection<Application>(client);
  const applications = directory.items;
  const initialLoading = ref(true);
  const loading = computed(() => initialLoading.value || directory.loading.value);
  const message = ref("");
  const status = ref("");
  const { applied } = useDebouncedSearch(applicationSearch);
  const selectedApplication = ref<Application>();
  const createApplicationDialog = ref<HTMLDialogElement>();
  const createApplicationError = ref("");
  const platformClients = ref<{ openCreate: () => void; busy: boolean }>();
  const newApplicationName = ref(""),
    appName = ref(""),
    appStatus = ref("ACTIVE");

  watch(newApplicationName, () => discard("create-application"), { flush: "sync" });
  watch([appName, appStatus, () => selectedApplication.value?.applicationId, () => selectedApplication.value?.version],
    () => discard("edit-application"), { flush: "sync" });

  function can(capability: string) {
    return props.capabilities.includes(capability);
  }

  let active = true;
  async function load(append = false) {
    message.value = "";
    const params = new URLSearchParams();
    if (applied.value) params.set("q", applied.value);
    if (status.value) params.set("status", status.value);
    try {
      if (append) { await directory.more(); return; }
      const reading = directory.first("/platform/applications" + (params.size ? "?" + params : ""), 30, { revalidate: true });
      if (!selectedApplication.value && applications.value[0]) openApplication(applications.value[0]);
      if (!await reading || !active) return;
      const current = applications.value.find(a => a.applicationId === selectedApplication.value?.applicationId);
      if (!current && applications.value[0]) openApplication(applications.value[0]);
      else if (!current) selectedApplication.value = undefined;
      else if (current.version !== selectedApplication.value?.version) openApplication(current);
    } catch (error) {
      if (error instanceof AuthError && (error.status === 401 || error.status === 403)) selectedApplication.value = undefined;
      if (active && !expireAccount(error)) message.value = accountErrorMessage(error);
    } finally { initialLoading.value = false; }
  }
  onMounted(() => void load());
  watch([applied, status], () => void load());
  onBeforeUnmount(() => {
    active = false;
    directory.clear();
    selectedApplication.value = undefined;
    createApplicationDialog.value?.close();
  });

  function matchesFilters(application: Application) {
    const query = applied.value.toLowerCase();
    return (!status.value || application.status === status.value)
      && [application.name, application.applicationId].some(value => value.toLowerCase().includes(query));
  }

  function openApplication(a: Application) {
    selectedApplication.value = a;
    appName.value = a.name;
    appStatus.value = a.status;
  }
  function incrementClientCount(id: string) {
    const application = applications.value.find(a => a.applicationId === id);
    if (!application || application.clientCount === undefined) return;
    const saved = { ...application, clientCount: application.clientCount + 1 };
    directory.replace(a => a.applicationId === id, saved);
    if (selectedApplication.value?.applicationId === id) selectedApplication.value = saved;
  }
  function openCreateApplication() {
    if (props.busy) return;
    newApplicationName.value = "";
    createApplicationError.value = "";
    createApplicationDialog.value?.showModal();
  }
  function closeCreateApplication() {
    if (!props.busy) createApplicationDialog.value?.close();
  }
  async function createApplication() {
    const name = newApplicationName.value.trim();
    if (props.busy || !name) return;
    createApplicationError.value = "";
    try {
      await submitBusyWrite<Application>("/platform/applications", { name }, {
        action: "create-application",
        success: "应用已创建",
        refreshMessage: "应用已创建，但应用列表暂未刷新。",
        committed: created => {
          newApplicationName.value = "";
          directory.remove(a => a.applicationId === created.applicationId);
          created = { ...created, clientCount: created.clientCount ?? 0 };
          if (matchesFilters(created)) directory.prepend(created);
          createApplicationDialog.value?.close();
          openApplication(created);
        },
      });
    } catch (error) {
      if (error instanceof AuthError && error.code === "CANCELLED") return;
      if (!expireAccount(error)) createApplicationError.value = accountErrorMessage(error);
    }
  }
  function editApplication() {
    const application = selectedApplication.value;
    if (!application || !appName.value.trim()) return;
    return mutate<Application>("/platform/applications/" + application.applicationId, {
      name: appName.value.trim(), status: appStatus.value, expectedVersion: application.version,
    }, {
      method: "PATCH",
      action: "edit-application",
      success: "应用已保存",
      refreshMessage: "应用已保存，但应用列表暂未刷新。",
      committed: saved => {
        saved = { ...application, ...saved };
        if (matchesFilters(saved)) directory.replace(a => a.applicationId === saved.applicationId, saved);
        else directory.remove(a => a.applicationId === saved.applicationId);
        openApplication(saved);
      },
    });
  }
  return {
    applicationSearch, directory, applications, loading, message, status, selectedApplication,
    createApplicationDialog, createApplicationError, platformClients, newApplicationName, can, load,
    openApplication, incrementClientCount, openCreateApplication, closeCreateApplication,
    createApplication, editApplication, appName, appStatus, expireWithToast,
  };
}
