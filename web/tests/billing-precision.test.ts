import { disclosureCredits, purchaseKind, remainingService } from "../src/features/billing/billing-types.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  creditPercent, deriveCreditBalances, divideMinorRounded, formatCredits, formatLedgerChanges,
  formatLedgerHeadline, formatMoney, formatSignedCredits, isUnsignedDecimal, parseSignedDecimal,
  parseUnsignedDecimal, planSavingsMinor, refundDisplay,
} from "../src/features/billing/billing-precision.ts";

test("credit formatting keeps legal zero, two decimals and exact grouping across large integers", () => {
  assert.equal(formatCredits("0"), "0.00");
  assert.equal(formatCredits("5000000000"), "50.00");
  assert.equal(formatCredits("100000000000"), "1,000.00");
  assert.equal(formatCredits("141680000"), "1.42");
  assert.equal(formatCredits("545100000"), "5.45");
  assert.equal(formatCredits("500000"), "0.01");
  assert.equal(formatCredits("499999"), "0.00");
  assert.equal(formatCredits("9007199254740993"), "90,071,992.55");
  assert.equal(formatCredits("9223372036854775807"), "92,233,720,368.55");
});

test("signed credit formatting preserves negative deltas and positive signs without Number loss", () => {
  assert.equal(formatSignedCredits("0"), "0.00");
  assert.equal(formatSignedCredits("100000000"), "+1.00");
  assert.equal(formatSignedCredits("-100000000"), "-1.00");
  assert.equal(formatSignedCredits("1500000"), "+0.02");
  assert.equal(formatSignedCredits("-1500000"), "-0.02");
  assert.equal(formatSignedCredits("499999"), "0.00");
  assert.equal(formatSignedCredits("-499999"), "0.00");
  assert.equal(formatSignedCredits("-10000000000000001"), "-100,000,000.00");
  assert.equal(formatSignedCredits("-9223372036854775808"), "-92,233,720,368.55");
  assert.equal(formatSignedCredits(-(2n ** 80n)), "-12,089,258,196,146,291.75");
});

test("missing and malformed decimal values stay distinct from a legal zero", () => {
  for (const value of [undefined, null, "", 0, 100, "01", "-0", "+1", "1.0", "1e3", " 1", "1 ", "ümlaut", "99999999999999999999"]) {
    assert.equal(parseUnsignedDecimal(value), null, String(value));
    assert.equal(formatCredits(value), "—", String(value));
  }
  for (const value of [undefined, null, "", 0, "-0", "+1", "-01", "1.0", "1e3", "-9223372036854775809"]) {
    assert.equal(parseSignedDecimal(value), null, String(value));
    assert.equal(formatSignedCredits(value), "—", String(value));
  }
  assert.equal(formatCredits("9223372036854775807"), "92,233,720,368.55");
  assert.equal(parseSignedDecimal("-9223372036854775808"), -9223372036854775808n);
  assert.equal(isUnsignedDecimal("0"), true);
  assert.equal(isUnsignedDecimal(0), false);
  assert.equal(isUnsignedDecimal(undefined), false);
  assert.equal(formatMoney(undefined, "CNY"), "—");
  assert.equal(formatMoney(10, "CNY"), "—");
});

test("minor currency formatting and annual division stay exact for large amounts", () => {
  assert.equal(formatMoney("0", "CNY"), "¥0.00");
  assert.equal(formatMoney("1000", "CNY"), "¥10.00");
  assert.equal(formatMoney("63000", "CNY"), "¥630.00");
  assert.equal(formatMoney("9223372036854775807", "CNY"), "¥92,233,720,368,547,758.07");
  assert.equal(formatMoney("1000", "JPY"), "JP¥1,000");
  assert.equal(formatMoney("1000", "not-a-currency"), "—");
  assert.equal(divideMinorRounded("10000", 12), 833n);
  assert.equal(divideMinorRounded("20000", 12), 1667n);
  assert.equal(divideMinorRounded("63000", 12), 5250n);
  assert.equal(divideMinorRounded("1000", 0), null);
  assert.equal(planSavingsMinor("1000", "10000"), 2000n);
  assert.equal(planSavingsMinor("3000", "63000"), 0n);
  assert.equal(planSavingsMinor("1000", undefined), null);
});

test("balance buckets handle missing optional fields, derived consumption and huge units", () => {
  assert.deepEqual(deriveCreditBalances({
    available: "50000000000", granted: "50000000000", reserved: "0", consumed: "0",
    currentCreditPeriod: { startsAt: 1, expiresAt: 2 },
  }), { available: 50000000000n, granted: 50000000000n, reserved: 0n, consumed: 0n, percent: 100 });
  assert.deepEqual(deriveCreditBalances({ available: "0", currentCreditPeriod: null }), {
    available: 0n, granted: 0n, reserved: 0n, consumed: 0n, percent: 0,
  });
  assert.deepEqual(deriveCreditBalances({
    available: "10000000000", currentCreditPeriod: { startsAt: 1, expiresAt: 2 },
  }, "50000000000"), {
    available: 10000000000n, granted: 50000000000n, reserved: 0n, consumed: 40000000000n, percent: 20,
  });
  assert.deepEqual(deriveCreditBalances({
    available: "49000000000", granted: "50000000000", reserved: "500000000", currentCreditPeriod: { startsAt: 1, expiresAt: 2 },
  }), {
    available: 49000000000n, granted: 50000000000n, reserved: 500000000n, consumed: 500000000n, percent: 98,
  });
  assert.deepEqual(deriveCreditBalances({
    available: "10", granted: "5", reserved: "0", currentCreditPeriod: { startsAt: 1, expiresAt: 2 },
  }), { available: 10n, granted: 5n, reserved: 0n, consumed: 0n, percent: 100 });
  const large = deriveCreditBalances({
    available: "9007199254740993", granted: "10000000000000000", reserved: "7",
    currentCreditPeriod: { startsAt: 1, expiresAt: 2 },
  });
  assert.equal(large.available, 9007199254740993n);
  assert.equal(large.granted, 10000000000000000n);
  assert.equal(large.consumed, 10000000000000000n - 9007199254740993n - 7n);
  assert.equal(creditPercent(8000000000000000000n, 9000000000000000000n), 89);
  assert.equal(creditPercent(1n, 0n), 0);
  assert.equal(creditPercent(1n, 1000n), 0);
});

test("ledger helpers keep negative balance changes, missing fields and all-zero rows explicit", () => {
  const consume = {
    kind: "CONSUME", deltaGranted: "0", deltaAvailable: "-100000000", deltaReserved: "0",
    deltaConsumed: "100000000", deltaExpired: "0",
  };
  assert.equal(formatLedgerChanges(consume), "可用 -1.00 · 实耗 +1.00");
  assert.deepEqual(formatLedgerHeadline(consume), { text: "-1.00 积分", tone: "neg" });
  assert.deepEqual(formatLedgerHeadline({
    kind: "EXPIRE", deltaAvailable: "-5000000000", deltaExpired: "5000000000",
  }), { text: "-50.00 积分", tone: "muted" });
  assert.deepEqual(formatLedgerHeadline({
    kind: "ADJUST_REFUND", deltaAvailable: "9007199254740993", deltaConsumed: "-9007199254740993",
  }), { text: "+90,071,992.55 积分", tone: "pos" });
  assert.deepEqual(formatLedgerHeadline({ kind: "SETTLE", deltaConsumed: "200000000" }), {
    text: "-2.00 积分", tone: "neg",
  });
  assert.deepEqual(formatLedgerHeadline({ kind: "EXPIRE", deltaExpired: "200000000" }), {
    text: "-2.00 积分", tone: "muted",
  });
  assert.deepEqual(formatLedgerHeadline({ kind: "SETTLE" }), { text: "0.00 积分", tone: "muted" });
  assert.equal(formatLedgerChanges({ kind: "SETTLE" }), "");
  assert.equal(formatLedgerChanges({ deltaGranted: "5000000000", deltaAvailable: "0", deltaReserved: "-5000000000" }),
    "发放 +50.00 · 预留 -50.00");
});

test("refund eligibility display distinguishes future refunds from active months", () => {
  const now = 1_800_000_000_000;
  const period = (startsAt: number, revokedAt: number | null = null) =>
    ({ startsAt, endsAt: startsAt + 2_592_000_000, revokedAt });
  assert.equal(refundDisplay({ status: "PAID", refundable: true, servicePeriod: period(now + 1) }, now), "REFUNDABLE");
  assert.equal(refundDisplay({ status: "PAID", refundable: false, servicePeriod: period(now) }, now), "ACTIVE_LOCKED");
  assert.equal(refundDisplay({ status: "PAID", refundable: false, servicePeriod: period(now - 1) }, now), "ACTIVE_LOCKED");
  assert.equal(refundDisplay({ status: "PAID", refundable: false, servicePeriod: period(now + 1) }, now), "NONE");
  const activePeriod = { startsAt: now + 60_000, endsAt: now + 60_000 + 2_592_000_000 };
  assert.equal(refundDisplay({
    status: "PAID", refundable: false, servicePeriod: { ...activePeriod, revokedAt: null },
  }, now, activePeriod), "ACTIVE_LOCKED");
  assert.equal(refundDisplay({
    status: "PAID", refundable: false, servicePeriod: period(now - 1),
  }, now, activePeriod), "ACTIVE_LOCKED");
  assert.equal(refundDisplay({
    status: "PAID", refundable: false, servicePeriod: { ...activePeriod, revokedAt: null },
  }, now, activePeriod), "ACTIVE_LOCKED");
  assert.equal(refundDisplay({
    status: "PAID",
    refundable: false,
    servicePeriod: { startsAt: activePeriod.endsAt, endsAt: activePeriod.endsAt + 2_592_000_000, revokedAt: null },
  }, now, activePeriod), "NONE");
  assert.equal(refundDisplay({ status: "PAID", refundable: false, servicePeriod: period(now - 1, now - 1) }, now), "NONE");
  assert.equal(refundDisplay({ status: "REFUNDED", refundable: false, servicePeriod: period(now - 1) }, now), "NONE");
  assert.equal(refundDisplay({ status: "PENDING_PAYMENT", refundable: false, servicePeriod: null }, now), "NONE");
  assert.equal(refundDisplay({ status: "EXPIRED", refundable: false, servicePeriod: null }, now), "NONE");
  assert.equal(refundDisplay(undefined, now), "NONE");
});

test("active offers use explicit rank, even across versions or inverse prices", () => {
  const current = { tierRank: 2, planId: "base", planVersion: 1 };
  const next = { ...current, planVersion: 2 };
  assert.equal(purchaseKind(current, next), "renew");
  assert.equal(purchaseKind(current, { ...next, tierRank: 1 }), null);
  assert.equal(purchaseKind(current, { ...next, tierRank: 3 }), "upgrade");
  assert.equal(purchaseKind(current, { ...next, planId: "parallel" }), null);
  assert.equal(purchaseKind(current, { planId: "higher", tierRank: 3 }), "upgrade");
  assert.equal(purchaseKind(current, { planId: "lower", tierRank: 1 }), null);
  assert.equal(purchaseKind(null, { planId: "lower", tierRank: 1 }), "start");
  for (const tierRank of [undefined, "2", 0, NaN, 2.5, Infinity] as unknown as number[]) {
    assert.equal(purchaseKind(current, { ...next, tierRank }), null);
    assert.equal(purchaseKind({ ...current, tierRank }, next), null);
  }
});

test("remaining service uses billing calendar months and discloses partial days", () => {
  const end = Date.parse("2028-03-31T00:00:00Z");
  const at = (date: string) => remainingService(end, Date.parse(date), "YEAR", "Asia/Shanghai");
  assert.equal(remainingService(Date.UTC(2027, 2, 30), Date.UTC(2027, 0, 31), "YEAR", "UTC"), "1 个月 28 天");
  assert.equal(remainingService(Date.UTC(2027, 2, 14, 16), Date.UTC(2027, 2, 13, 17), "MONTH", "America/New_York"), "1 天");
  assert.equal(at("2028-02-29T00:00:00Z"), "1 个月 0 天");
  assert.equal(at("2027-04-26T00:00:00Z"), "11 个月 4 天");
  assert.equal(at("2028-03-30T23:59:59Z"), "0 个月 不足 1 天");
  assert.equal(at("2028-03-31T00:00:00Z"), "已到期");
  assert.equal(remainingService(end, end - 86400000 * 3, "MONTH", "UTC"), "3 天");
});

test("upgrade disclosures never round away credit units", () => {
  assert.equal(disclosureCredits("0"), "0.00");
  assert.equal(disclosureCredits("1"), "0.00000001");
  assert.equal(disclosureCredits("545100000"), "5.451");
  assert.equal(disclosureCredits("100000000000"), "1,000.00");
  assert.equal(disclosureCredits("9223372036854775807"), "92,233,720,368.54775807");
  assert.equal(disclosureCredits(""), "—");
});

test("stale initial checkout and expired refund eligibility refresh before another order", async t => {
  const { createRenderer, h, reactive } = await import("vue");
  const { provideAccountContext } = await import("../src/shared/api/account-context.ts");
  const { useBillingSubject } = await import("../src/features/billing/use-billing-subject.ts");
  const renderer = createRenderer({
    insert() {}, remove() {}, patchProp() {}, setElementText() {}, setText() {},
    createComment: () => ({}), createElement: () => ({}), createText: () => ({}),
    parentNode: () => null, nextSibling: () => null,
  });
  const now = Date.now();
  const period = { planId: "base", tierRank: 2, startsAt: now - 1000, endsAt: now + 60_000 };
  const higher = { planId: "higher", ownerKind: "USER", tierRank: 3, planVersion: 1 };
  let currentPeriod: typeof period | null = null;
  let futurePeriod: typeof period | null = null;
  const writes: string[] = [];
  const client = {
    invalidateReads() {},
    async request(path: string, body: unknown, method: string) {
      if (method === "POST") { writes.push(path); throw new Error("unexpected write"); }
      switch (path.split("?")[0]) {
        case "/billing/catalog/plans": return { items: [higher] };
        case "/billing/subscriptions": return { currentPeriod, futurePeriod };
        case "/billing/credits/balance": return { available: "1" };
        case "/billing/orders/upcoming": return { id: "upcoming", refundable: false };
        default: return { items: [], nextCursor: null };
      }
    },
  };
  let panel!: ReturnType<typeof useBillingSubject>;
  const props = reactive({ client, viewerId: "buyer", ownerName: "buyer", roleLabel: "", canReadOrders: true, canManageOrders: true });
  const child = { setup() {
    panel = useBillingSubject(props as Parameters<typeof useBillingSubject>[0], () => {});
    return () => null;
  } };
  const app = renderer.createApp({ setup() {
    provideAccountContext({ clearToast() {}, notify() {} } as Parameters<typeof provideAccountContext>[0]);
    return () => h(child);
  } });
  app.mount({});
  t.after(() => app.unmount());
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(panel.subscription.value?.currentPeriod, null);
  currentPeriod = period;
  await panel.createOrder();
  assert.equal(panel.upgrading.value, true);
  assert.equal(panel.reviewingUpgrade.value, false);
  assert.equal(panel.balance.value?.available, "1");
  await panel.createOrder();
  assert.equal(panel.reviewingUpgrade.value, true);
  futurePeriod = { ...period, startsAt: period.endsAt, endsAt: period.endsAt + 60_000 };
  await panel.createOrder();
  assert.equal(panel.hasFuturePeriod.value, true);
  currentPeriod = futurePeriod;
  futurePeriod = null;
  await panel.openOrder("refund", "upcoming");
  assert.equal(panel.hasFuturePeriod.value, false);
  assert.equal(panel.subscription.value?.currentPeriod?.startsAt, period.endsAt);
  assert.equal(panel.reviewingUpgrade.value, false);
  assert.deepEqual(writes, []);
});

import { entitlementSummary, syncFeatures } from "../src/features/billing/billing-entitlements.ts";

const personal = { syncEnabled: true, storageLimitBytes: "5368709120", historyRetentionDays: "30", seatLimit: null };

test("personal catalog and service periods use their own retention and distinguish pinned versions", () => {
  for (const days of ["30", "90", "47", "99000000"]) {
    const rights = { ...personal, historyRetentionDays: days };
    const catalog = syncFeatures(rights, "USER", "catalog").join(" · ");
    assert.equal(catalog, `云同步 5 GiB · 个人空间 Pages 文档和 PPT 演示稿的编辑历史保留 ${days} 天 · 连续编辑可能合并为一条历史记录，历史稿占用云空间 · 用户固定版本不受该期限限制`);
    assert.equal(entitlementSummary(rights, "USER"), catalog);
  }
});

test("team catalog omits history while paid periods retain the contractual term and availability", () => {
  for (const days of ["180", "365"]) {
    const rights = { ...personal, historyRetentionDays: days, seatLimit: "2" };
    assert.deepEqual(syncFeatures(rights, "TENANT", "catalog"), ["云同步 5 GiB"]);
    assert.equal(entitlementSummary(rights, "TENANT"), `云同步 5 GiB · 已购套餐约定保留 ${days} 天版本历史，团队通用文档编辑历史尚未开放 · 2 个席位`);
  }
});

test("disabled sync, zero and malformed retention advertise no history", () => {
  for (const kind of ["USER", "TENANT"] as const) {
    for (const days of ["0", "-1", "030", "9007199254740992", "9223372036854775807", "9223372036854775808", 30]) {
      const rights = { ...personal, historyRetentionDays: days as string };
      assert.deepEqual(syncFeatures(rights, kind, "catalog"), ["云同步 5 GiB"]);
      assert.equal(entitlementSummary(rights, kind), "云同步 5 GiB");
      assert.equal(rights.historyRetentionDays, days);
    }
    const disabled = { ...personal, syncEnabled: false };
    assert.deepEqual(syncFeatures(disabled, kind, "catalog"), ["云同步未启用"]);
    assert.equal(entitlementSummary(disabled, kind), "云同步未启用");
    assert.equal(entitlementSummary(undefined, kind), "");
  }
});


test("personal retention must have a representable deadline, even for safe integer day counts", () => {
  for (const historyRetentionDays of ["100000000", "9007199254740991"]) {
    const rights = { ...personal, historyRetentionDays };
    assert.deepEqual(syncFeatures(rights, "USER", "catalog"), ["云同步 5 GiB"]);
    assert.equal(entitlementSummary(rights, "USER"), "云同步 5 GiB");
    assert.equal(rights.historyRetentionDays, historyRetentionDays);
  }
});
