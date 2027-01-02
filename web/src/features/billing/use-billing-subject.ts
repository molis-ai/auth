import { purchaseImpact, noticeText, type CloudLifecycle } from "./cloud-lifecycle.ts";
import { dateFormatter as sharedDateFormatter } from "../../shared/format/date.ts";
import { toRefs } from "vue";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import { AuthError, type AccountClient } from "../../shared/api/account-client.ts";
import { useAccountContext } from "../../shared/api/account-context.ts";
import { purchaseKind } from "./billing-types.ts";
import type {
  BillingBalance, BillingInterval, BillingLedgerEntry, BillingOrder, BillingPlan,
  BillingSeatsSummary, BillingSubscription, CreateBillingOrder,
} from "./billing-types.ts";
import { cursorCollection } from "../../shared/api/cursor-collection.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";
import { markApiDegraded } from "../../shared/telemetry.ts";
import { IdempotentSubmit } from "../../shared/api/idempotent-submit.ts";
import {
  deriveCreditBalances, formatCredits, formatLedgerChanges, formatLedgerHeadline, formatMoney,
  formatSignedCredits, isUnsignedDecimal, planSavingsMinor, refundDisplay,
} from "./billing-precision.ts";

import { createRequiredContext, type EmitFor } from "../../shared/composables/create-required-context.ts";

export type Props = {
  client: AccountClient;
  viewerId: string;
  ownerName: string;
  tenantId?: string;
  roleLabel: string;
  canReadOrders: boolean;
  canManageOrders: boolean;
  tenantDisabled?: boolean;
  membersPage?: { items: { userId: string; displayName: string; email: string | null; role: string; status: string }[]; nextCursor: string | null };
};
export type Events = {
  expired: [error: AuthError];
  orderAccessDenied: [];
  revalidateTenant: [];
  summary: [subject: string, value: { active: boolean | null; available: string | null }];
};
type Emit = EmitFor<Events>;

const credits = { format: formatCredits };
const signedCredits = { format: formatSignedCredits };

export function useBillingSubject(props: Props, emit: Emit) {
  const { notify, clearToast } = useAccountContext();
  const ownerKind = props.tenantId === undefined ? "USER" : "TENANT";
  const ownerId = props.tenantId ?? props.viewerId;
  const query = new URLSearchParams({ product: "WORK", ownerKind, ownerId });
  const path = (suffix: string) => "/billing" + suffix + "?" + query;
  const submissions = new IdempotentSubmit();
  submissions.setAccount(props.viewerId);

  let readScope = new AbortController();
  const lifetime = new AbortController();
  const readClient: Pick<AccountClient, "request"> = {
    request: <T,>(resource: string, _body?: unknown, _method?: string, _key?: string, signal?: AbortSignal) =>
      props.client.request<T>(resource, undefined, "GET", undefined,
        signal ? AbortSignal.any([readScope.signal, signal]) : readScope.signal),
  };
  const orders = cursorCollection<BillingOrder>(readClient);
  const ledger = cursorCollection<BillingLedgerEntry>(readClient);
  const { items: orderRows, nextCursor: nextOrders } = orders;
  const { items: ledgerRows, nextCursor: nextLedger } = ledger;
  const subscription = shallowRef<BillingSubscription>();
  const balance = shallowRef<BillingBalance>();
  const plans = shallowRef<BillingPlan[]>();
  const seats = shallowRef<BillingSeatsSummary>();
  const cloud = shallowRef<CloudLifecycle>();
  const cloudPath = "/work/subscription/lifecycle";
  const cloudQuery = "?" + new URLSearchParams({ ownerKind, ownerId });
  const cloudNotice = computed(() => canManage.value && cloud.value ? noticeText(cloud.value, localTime) : "");
  const impact = computed(() => quote.value && subscription.value
    ? purchaseImpact(quote.value.entitlements, cloud.value?.usedBytes, props.tenantId, seats.value, !!subscription.value.currentPeriod)
    : undefined);

  async function loadCloud() {
    if (!canManage.value) return;
    const signal = readScope.signal;
    try {
      const result = await readClient.request<CloudLifecycle>(cloudPath + cloudQuery);
      if (!signal.aborted && canManage.value) cloud.value = result;
    } catch {
      if (!signal.aborted) cloud.value = undefined;
    }
  }
  async function acknowledgeCloud(noticeId: string) {
    const current = cloud.value;
    if (current?.noticeId !== noticeId || current.acknowledged || !cloudNotice.value) return;
    const signal = readScope.signal;
    try {
      const result = await props.client.request<{ acknowledged: boolean }>(cloudPath + "/ack" + cloudQuery,
        { noticeId }, "POST", undefined, signal);
      if (!signal.aborted && cloud.value === current && result.acknowledged) cloud.value = { ...current, acknowledged: true };
    } catch {
      // Keep the reminder visible. A later visit retries the acknowledgement.
    }
  }
  const teamOrdersDenied = ref(false);
  const canReadOrders = computed(() => props.canReadOrders && !teamOrdersDenied.value);
  const canManage = computed(() => canReadOrders.value && props.canManageOrders && !props.tenantDisabled);
  const visibleLedger = computed(() => ownerKind === "TENANT" && !canReadOrders.value
    ? ledgerRows.value.filter(entry => entry.actorUserId === props.viewerId && memberLedgerKinds.has(entry.kind))
    : ledgerRows.value);
  const memberLedgerKinds = new Set(["HOLD", "SETTLE", "RELEASE", "CONSUME"]);

  type Section = "subscription" | "balance" | "catalog" | "orders" | "ledger" | "seats";
  const loading = reactive(new Set<Section>());
  const initialLoading = ref(true);
  let balanceRead = Promise.resolve();
  let ledgerLoaded = false;
  const errors = reactive<Partial<Record<Section, { message: string; code?: string; retry: () => void }>>>({});
  const accessError = ref("");
  const panelError = computed(() => {
    if (accessError.value) return accessError.value;
    const outage = errors.subscription;
    const sections: Section[] = ["subscription", "balance", activeHistoryTab.value];
    if (!props.tenantDisabled) sections.push("catalog");
    return outage && (outage.code === "BILLING_UNAVAILABLE" || outage.code === "AUTH_UNAVAILABLE") &&
      sections.every(section => errors[section]?.code === outage.code) ? outage.message : "";
  });
  const saving = ref(false);
  const openingOrder = ref("");
  const actionError = ref("");
  const seatError = ref("");
  const dialog = ref<HTMLDialogElement>();
  const confirmation = shallowRef<{ action: "mock-pay" | "refund"; order: BillingOrder; planName: string }>();

  const interval = ref<BillingInterval>("MONTH");
  const planId = ref("");
  const historyTab = ref<"orders" | "ledger">(props.canReadOrders ? "orders" : "ledger");
  const orderFilter = ref<"ALL" | BillingOrder["status"]>("ALL");

  const activeHistoryTab = computed<"orders" | "ledger">(() => (canReadOrders.value ? historyTab.value : "ledger"));
  const filteredOrders = computed(() =>
    orderFilter.value === "ALL"
      ? orderRows.value
      : orderRows.value.filter(order => order.status === orderFilter.value),
  );

  const availablePlans = computed(() => {
    const current = subscription.value?.currentPeriod;
    return (plans.value ?? []).filter(plan => plan.ownerKind === ownerKind && purchaseKind(current ?? null, plan));
  });
  const quote = computed(() => availablePlans.value.find(plan => plan.planId === planId.value) ?? availablePlans.value[0]);
  const upgrading = computed(() => Boolean(quote.value && subscription.value?.currentPeriod &&
    purchaseKind(subscription.value.currentPeriod, quote.value) === "upgrade"));
  const hasFuturePeriod = computed(() => Boolean(subscription.value?.futurePeriod));
  const yearlySavingsMinor = computed(() => quote.value
    ? planSavingsMinor(quote.value.monthlyPriceMinor, quote.value.yearlyPriceMinor)
    : null);
  const hasYearlySavings = computed(() => (yearlySavingsMinor.value ?? 0n) > 0n);

  const creditState = computed(() =>
    deriveCreditBalances(balance.value, subscription.value?.currentPeriod?.monthlyCredits));
  const grantedCredits = computed(() => creditState.value.granted);
  const reservedCredits = computed(() => creditState.value.reserved);
  const consumedCredits = computed(() => creditState.value.consumed);
  const creditPercent = computed(() => creditState.value.percent);
  const hasGrantedCredits = computed(() => grantedCredits.value > 0n);
  const hasReservedCredits = computed(() => reservedCredits.value > 0n);

  const avatarText = computed(() => props.ownerName.trim().slice(0, 1) || "M");
  const subjectBadgeText = computed(() => (ownerKind === "USER" ? "个人账本" : "团队账本"));

  watch([subscription, balance], ([nextSub, nextBal]) => {
    emit("summary", ownerKind === "USER" ? "personal" : ownerId, {
      active: nextSub ? Boolean(nextSub.currentPeriod) : null,
      available: nextBal ? nextBal.available : null,
    });
  });

  watch(canReadOrders, allowed => {
    if (!allowed) historyTab.value = "ledger";
  });

  const orderLabels: Record<BillingOrder["status"], string> = {
    PENDING_PAYMENT: "待付款", PAID: "支付成功", EXPIRED: "订单超时", REFUNDED: "已退款",
  };
  const ledgerLabels: Record<BillingLedgerEntry["kind"], string> = {
    GRANT: "发放", HOLD: "预扣", SETTLE: "结算", RELEASE: "释放", CONSUME: "消费", EXPIRE: "到期失效", REVOKE: "撤销",
  };
  const orderFilters: ReadonlyArray<readonly ["ALL" | BillingOrder["status"], string]> = [
    ["ALL", "全部"],
    ["PENDING_PAYMENT", "待付款"],
    ["PAID", "支付成功"],
    ["EXPIRED", "订单超时"],
    ["REFUNDED", "已退款"],
  ];
  const billingErrors: Record<string, string> = {
    TENANT_DISABLED: "团队已停用，暂时无法查看团队账单。",
    BILLING_UNAVAILABLE: "账务服务暂时不可用，请重试。",
    NOT_FOUND: "账务记录或购买主体已不存在，或当前账号无法访问。",
    INVALID_TIMEZONE: "浏览器提供的时区无效，请检查设备时区后重试。",
    ORDER_EXPIRED: "订单超时。可按当前报价重新下单。",
    ORDER_NOT_REFUNDABLE: "该订单当前不可退款，请查看最新订单状态。",
    RENEWAL_ALREADY_PURCHASED: "已购买下期服务，本单仍待付款，请核对最新订阅。",
    PLAN_DISCONTINUED: "该套餐已停售，请查看最新可售套餐。",
    SEAT_ALREADY_ASSIGNED: "该成员已有席位，已刷新当前分配。",
    SEAT_LIMIT_REACHED: "团队席位已满，请先回收一个席位。",
    SUBSCRIPTION_REQUIRED: "开通含席位的团队套餐后可分配席位。",
    SEAT_REQUIRED: "请联系团队管理员分配席位。",
    RESULT_UNKNOWN: "暂时无法确认结果。重试同一操作会沿用原请求。",
  };

  const viewerZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dateTime = sharedDateFormatter("en-CA", {
    timeZone: viewerZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "longOffset",
  });
  const zoneOffset = (() => {
    const parts = Object.fromEntries(dateTime.formatToParts(Date.now()).map(({ type, value }) => [type, value]));
    return parts.timeZoneName === "GMT" ? "UTC+00:00" : parts.timeZoneName.replace("GMT", "UTC");
  })();

  function localTime(timestamp: number) {
    const parts = Object.fromEntries(dateTime.formatToParts(timestamp).map(({ type, value }) => [type, value]));
    const offset = parts.timeZoneName === "GMT" ? "UTC+00:00" : parts.timeZoneName.replace("GMT", "UTC");
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}（${viewerZone}，${offset}）`;
  }
  function money(minor: unknown, currency: string) {
    return formatMoney(minor, currency);
  }
  function intervalName(value: BillingInterval) {
    return value === "MONTH" ? "月付" : "年付";
  }
  function orderPlanName(order: BillingOrder) {
    const matches = (plan: { planId: string; planVersion: number }) =>
      plan.planId === order.planId && plan.planVersion === order.planVersion;
    const period = [subscription.value?.currentPeriod, subscription.value?.futurePeriod]
      .find(item => item && matches(item));
    return plans.value?.find(matches)?.name ?? period?.planName ?? order.planId;
  }
  function ledgerChanges(entry: BillingLedgerEntry) {
    return formatLedgerChanges(entry);
  }
  function ledgerHeadlineDelta(entry: BillingLedgerEntry): { text: string; tone: "pos" | "neg" | "muted" } {
    return formatLedgerHeadline(entry);
  }
  function orderRefundDisplay(order: BillingOrder) {
    return refundDisplay(order, Date.now(), subscription.value?.currentPeriod);
  }
  function message(error: unknown) {
    return (error instanceof AuthError && billingErrors[error.code]) || accountErrorMessage(error);
  }

  function resetReads() {
    readScope.abort();
    readScope = new AbortController();
    loading.clear();
    for (const section of Object.keys(errors) as Section[]) delete errors[section];
    subscription.value = undefined;
    balance.value = undefined;
    plans.value = undefined;
    seats.value = undefined;
    cloud.value = undefined;
    orders.clear();
    ledger.clear();
    ledgerLoaded = false;
  }
  function accessChanged(error: unknown, fromOrder: boolean, subjectRead: boolean) {
    if (!(error instanceof AuthError)) return false;
    if (error.status === 401) {
      resetReads();
      emit("expired", new AuthError("SESSION_EXPIRED", error.status, error.requestId));
      return true;
    }
    if (ownerKind !== "TENANT") return false;
    if (error.code === "FORBIDDEN" && fromOrder && canReadOrders.value) {
      teamOrdersDenied.value = true;
      closeConfirmation();
      actionError.value = "";
      emit("orderAccessDenied");
      void refresh();
      return true;
    }
    if (error.code === "TENANT_DISABLED" && props.tenantDisabled && subjectRead) return false;
    if (error.code === "TENANT_DISABLED" || (subjectRead && [403, 404].includes(error.status))) {
      resetReads();
      closeConfirmation();
      actionError.value = "";
      accessError.value = message(error);
      if (error.code === "TENANT_DISABLED") emit("revalidateTenant");
      return true;
    }
    return false;
  }

  async function read(section: Section, task: () => Promise<unknown>) {
    if (loading.has(section) || lifetime.signal.aborted) return;
    const signal = readScope.signal;
    loading.add(section);
    delete errors[section];
    try {
      await task();
    } catch (error) {
      if (signal.aborted || accessChanged(error, section === "orders", true)) return;
      const endpoints = {
        subscription: "/billing/subscriptions", balance: "/billing/credits/balance", catalog: "/billing/catalog/plans",
        orders: "/billing/orders", ledger: "/billing/credits/ledger", seats: "/billing/seats",
      };
      markApiDegraded(endpoints[section], error instanceof AuthError ? error.requestId : "");
      errors[section] = {
        message: message(error), code: error instanceof AuthError ? error.code : undefined,
        retry: () => void read(section, task),
      };
    } finally {
      if (!signal.aborted) loading.delete(section);
    }
  }

  function loadSubscription() {
    return read("subscription", async () => {
      const signal = readScope.signal;
      const result = await readClient.request<BillingSubscription>(path("/subscriptions"));
      if (!signal.aborted) subscription.value = result;
    });
  }
  function loadBalance() {
    return read("balance", async () => {
      const signal = readScope.signal;
      const result = await readClient.request<BillingBalance>(path("/credits/balance"));
      if (!isUnsignedDecimal(result?.available)) throw new AuthError("INVALID_RESPONSE");
      if (!signal.aborted) balance.value = result;
    });
  }
  function loadCatalog() {
    return read("catalog", async () => {
      const signal = readScope.signal;
      const result = await readClient.request<{ items: BillingPlan[] }>(path("/catalog/plans"));
      if (!signal.aborted) plans.value = result.items;
    });
  }
  function loadSeats() {
    return read("seats", async () => {
      const signal = readScope.signal;
      const result = await readClient.request<BillingSeatsSummary>(path("/seats"));
      if (!signal.aborted) seats.value = result;
    });
  }
  function loadOrders() {
    return read("orders", () => orders.first(path("/orders")));
  }
  function loadLedger() {
    const signal = readScope.signal;
    return read("ledger", async () => {
      if (await ledger.first(path("/credits/ledger")) && !signal.aborted) ledgerLoaded = true;
    });
  }
  function refreshFromControl() {
    props.client.invalidateReads("/billing/catalog/plans");
    if (props.tenantDisabled) emit("revalidateTenant");
    return refresh();
  }
  async function refresh() {
    resetReads();
    accessError.value = "";
    if (props.tenantDisabled && !canReadOrders.value) {
      accessError.value = billingErrors.TENANT_DISABLED;
      return;
    }
    const signal = readScope.signal;
    const reads = [loadSubscription(), loadCloud()];
    if (!props.tenantDisabled) reads.push(loadCatalog());
    if (canReadOrders.value) reads.push(loadOrders());
    if (ownerKind === "TENANT") reads.push(loadSeats());
    // Active balance reads synchronize due Credit periods before ledger reads the corresponding entries.
    balanceRead = loadBalance();
    reads.push(balanceRead);
    if (activeHistoryTab.value === "ledger") reads.push(loadActiveLedger(signal));
    await Promise.all(reads);
    if (!signal.aborted) initialLoading.value = false;
  }

  async function loadActiveLedger(signal = readScope.signal) {
    await balanceRead;
    if (!signal.aborted && activeHistoryTab.value === "ledger" && !ledgerLoaded && !loading.has("ledger")) await loadLedger();
  }
  watch(activeHistoryTab, tab => {
    if (tab === "ledger" && !ledgerLoaded && !errors.ledger)
      void loadActiveLedger();
  });
  let orderExpiryTimer: ReturnType<typeof setTimeout> | undefined;
  const maxTimeoutMs = 2 ** 31 - 1;
  function scheduleOrderExpiry(deadline: number) {
    const delay = deadline - Date.now();
    if (delay <= 0) {
      void loadOrders();
      return;
    }
    orderExpiryTimer = setTimeout(() => scheduleOrderExpiry(deadline), Math.min(maxTimeoutMs, delay));
  }
  watch(orderRows, rows => {
    clearTimeout(orderExpiryTimer);
    const now = Date.now();
    const next = Math.min(...rows
      .filter(order => order.status === "PENDING_PAYMENT" && order.paymentExpiresAt > now)
      .map(order => order.paymentExpiresAt));
    if (Number.isFinite(next)) scheduleOrderExpiry(next);
  });

  function closeConfirmation() {
    dialog.value?.close();
    confirmation.value = undefined;
  }
  function cancelConfirmation() {
    if (!saving.value) {
      closeConfirmation();
      actionError.value = "";
    }
  }
  function showConfirmation(action: "mock-pay" | "refund", order: BillingOrder) {
    const pending = { action, order, planName: orderPlanName(order) };
    confirmation.value = pending;
    void nextTick(() => {
      if (confirmation.value === pending) dialog.value?.showModal();
    });
  }
  async function openOrder(action: "mock-pay" | "refund", orderId: string) {
    if (!canManage.value || saving.value || openingOrder.value) return;
    openingOrder.value = orderId;
    actionError.value = "";
    clearToast();
    const signal = readScope.signal;
    try {
      const order = await props.client.request<BillingOrder>(
        path("/orders/" + encodeURIComponent(orderId)), undefined, "GET", undefined, signal,
      );
      if (signal.aborted) return;
      if (action === "mock-pay" && order.status !== "PENDING_PAYMENT") {
        actionError.value = order.status === "EXPIRED" ? billingErrors.ORDER_EXPIRED! : "订单状态已更新，请核对订单列表。";
        await loadOrders();
      } else if (action === "refund" && !order.refundable) {
        actionError.value = billingErrors.ORDER_NOT_REFUNDABLE!;
        await refreshFromControl();
      } else {
        showConfirmation(action, order);
      }
    } catch (error) {
      if (!signal.aborted && !accessChanged(error, true, false)) actionError.value = message(error);
    } finally {
      openingOrder.value = "";
    }
  }

  async function write(resource: string, body: unknown, committed: (order: BillingOrder) => void) {
    if (!canManage.value || saving.value || openingOrder.value || accessError.value) return;
    saving.value = true;
    actionError.value = "";
    clearToast();
    const signal = lifetime.signal;
    try {
      const order = await submissions.send(resource, "POST", resource, body,
        key => props.client.request<BillingOrder>(resource, body, "POST", key, signal));
      if (signal.aborted || !canManage.value || accessError.value) return;
      committed(order);
      void refresh();
    } catch (error) {
      if (signal.aborted || accessChanged(error, true, false)) return;
      actionError.value = message(error);
      if (error instanceof AuthError && [
        "ORDER_EXPIRED", "ORDER_NOT_REFUNDABLE", "RENEWAL_ALREADY_PURCHASED",
        "PLAN_DISCONTINUED", "IDEMPOTENCY_CONFLICT",
      ].includes(error.code)) {
        closeConfirmation();
        void refresh();
      }
    } finally {
      saving.value = false;
    }
  }
  async function changeSeat(action: "assign" | "revoke", userId: string) {
    if (ownerKind !== "TENANT" || !canManage.value || saving.value || accessError.value) return false;
    const target = action === "assign" ? "/seats" : `/seats/${encodeURIComponent(userId)}/revoke`;
    const resource = path(target);
    const body = action === "assign" ? { userId } : {};
    const signal = lifetime.signal;
    saving.value = true;
    seatError.value = "";
    clearToast();
    try {
      await submissions.send(resource, "POST", resource, body,
        key => props.client.request(resource, body, "POST", key, signal));
      if (signal.aborted || !canManage.value) return false;
      notify(action === "assign" ? "席位已分配" : "席位已回收");
      await loadSeats();
      return true;
    } catch (error) {
      if (signal.aborted || accessChanged(error, true, false)) return false;
      seatError.value = message(error);
      if (error instanceof AuthError && [409, 404].includes(error.status)) await loadSeats();
      return false;
    } finally {
      saving.value = false;
    }
  }

  const reviewingUpgrade = ref(false);
  const checkingQuote = ref(false);
  watch([planId, interval, subscription, balance, plans, canManage], () => {
    reviewingUpgrade.value = false;
  }, { flush: "sync" });

  function quoteSnapshot() {
    return JSON.stringify([subscription.value, quote.value, interval.value, upgrading.value && balance.value, impact.value]);
  }

  async function createOrder() {
    if (!impact.value?.ready || !canManage.value || !subscription.value || hasFuturePeriod.value || !quote.value || checkingQuote.value ||
        saving.value || openingOrder.value || confirmation.value) return;
    if (upgrading.value && !reviewingUpgrade.value) {
      reviewingUpgrade.value = true;
      return;
    }
    // Another page may have activated service even if this page still
    // shows an initial purchase. Never submit against an in-flight read.
    if (loading.has("subscription") || loading.has("catalog") || loading.has("balance") || loading.has("seats")) return;
    const previous = quoteSnapshot();
    const signal = readScope.signal;
    checkingQuote.value = true;
    props.client.invalidateReads("/billing/catalog/plans");
    try {
      await Promise.all([loadSubscription(), loadCatalog(), loadBalance(), loadCloud(),
        ownerKind === "TENANT" && !subscription.value.currentPeriod ? loadSeats() : undefined]);
    } finally {
      checkingQuote.value = false;
    }
    if (signal.aborted || !canManage.value || errors.subscription || errors.catalog ||
        (upgrading.value && (errors.balance || !balance.value))) return;
    const current = subscription.value.currentPeriod;
    if (!quote.value?.entitlements || !impact.value?.ready || (ownerKind === "TENANT" && !current && errors.seats) || previous !== quoteSnapshot() || hasFuturePeriod.value ||
        (current && current.endsAt <= Date.now())) {
      actionError.value = "订阅或报价已更新，请重新核对后下单。";
      return;
    }
    const input: CreateBillingOrder = { planId: quote.value.planId, interval: interval.value, billingTimeZone: viewerZone,
      ...(quote.value.entitlements.syncEnabled && { cloudHistoryDisclosureAccepted: true }) };
    void write(path("/orders"), input, order => {
      historyTab.value = "orders";
      orderFilter.value = "ALL";
      showConfirmation("mock-pay", order);
    });
  }
  function confirmOrder() {
    const pending = confirmation.value;
    if (!pending) return;
    const { action, order } = pending;
    void write(path(`/orders/${encodeURIComponent(order.id)}/${action}`), {}, updated => {
      closeConfirmation();
      notify(orderLabels[updated.status]);
    });
  }

  onMounted(() => void refresh());
  onBeforeUnmount(() => {
    lifetime.abort();
    readScope.abort();
    clearTimeout(orderExpiryTimer);
    submissions.setAccount(undefined);
    closeConfirmation();
  });

  const { ownerName, viewerId } = toRefs(props);
  return { impact, cloudNotice, cloud, acknowledgeCloud, ownerKind, avatarText, subjectBadgeText, viewerZone, zoneOffset, panelError, saving, openingOrder, loading, initialLoading, refreshFromControl, actionError, confirmation, canReadOrders, canManage, seats, seatError, changeSeat, balance, credits, grantedCredits, reservedCredits, consumedCredits, creditPercent, hasGrantedCredits, hasReservedCredits, localTime, errors, subscription, plans, quote, upgrading, reviewingUpgrade, checkingQuote, hasFuturePeriod, money, interval, intervalName, yearlySavingsMinor, hasYearlySavings, availablePlans, planId, createOrder, orderLabels, orderFilters, orderFilter, orderRows, filteredOrders, nextOrders, nextLedger, activeHistoryTab, historyTab, openOrder, ledger, orders, read, visibleLedger, ledgerChanges, ledgerHeadlineDelta, ledgerLabels, signedCredits, orderRefundDisplay, orderPlanName, dialog, cancelConfirmation, confirmOrder, ownerName, viewerId };
}

export const billingPanelContext = createRequiredContext<ReturnType<typeof useBillingSubject>>("BillingPanel");
