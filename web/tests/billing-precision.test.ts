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
