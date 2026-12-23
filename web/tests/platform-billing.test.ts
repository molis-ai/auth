import test from "node:test";
import assert from "node:assert/strict";
import { AccountClient } from "../src/shared/api/account-client.ts";
import {
  abusePath,
  abuseReleasePath,
  callPath,
  callsPath,
  encodeQueryValue,
  isForbidden,
  isSessionError,
  newIdempotencyKey,
  orderPath,
  orderRefundPath,
  ordersPath,
  overviewPath,
  platformBillingErrorMessage,
  pricingPath,
  ScopedWriteKey,
  statementsPath,
} from "../src/features/platform-billing/platform-billing-api.ts";
import {
  abusePolicyLabel,
  abuseStatusLabel,
  attributionLabel,
  budgetDirection,
  budgetDirectionLabel,
  costSourceLabel,
  currentShanghaiDayKey,
  currentShanghaiMonth,
  formatBpsPercent,
  formatCreditsFromUnits,
  formatMicroCny,
  formatMoneyMinor,
  formatMonthLabel,
  formatMultiplier,
  formatSignedCreditsFromUnits,
  formatSignedMicroCny,
  formatSignedMoneyMinor,
  formatSignedTokens,
  formatTimestamp,
  formatTokens,
  intervalLabel,
  isValidMonth,
  orderStatusLabel,
  overviewCostState,
  overviewCostStateLabel,
  parseSignedDecimal,
  parseUnsignedDecimal,
  sharePercent,
  shiftMonth,
  statementCostDisplay,
  statementCurrencyMark,
  usageSourceLabel,
} from "../src/features/platform-billing/platform-billing-format.ts";
import {
  statementDraftRows,
  validateStatementRows,
} from "../src/features/platform-billing/platform-billing-validate.ts";

test("decimal parsing accepts only canonical int64 strings", () => {
  for (const value of ["0", "1", "9223372036854775807", "10000000000000001"]) {
    assert.equal(parseUnsignedDecimal(value)! >= 0n, true, value);
  }
  for (const value of ["", "00", "01", "-1", "+1", "1.0", "1e3", " 1", "1 ", "9223372036854775808", 1, null]) {
    assert.equal(parseUnsignedDecimal(value), null, String(value));
  }
  assert.equal(parseSignedDecimal("-9223372036854775808"), -9223372036854775808n);
  assert.equal(parseSignedDecimal("-0"), null);
  assert.equal(parseSignedDecimal("-01"), null);
  assert.equal(parseSignedDecimal("-9223372036854775809"), null);
});

test("money, micro-CNY and credit units format without Number coercion", () => {
  assert.equal(formatMoneyMinor("67600", "CNY"), "¥676.00");
  assert.equal(formatMoneyMinor("10000000000000001", "CNY"), "¥100,000,000,000,000.01");
  assert.equal(formatMoneyMinor("invalid", "CNY"), "—");
  assert.equal(formatMoneyMinor("100", "bad"), "—");
  assert.equal(formatMicroCny("444782609"), "¥444.78");
  assert.equal(formatMicroCny("40000"), "¥0.04");
  assert.equal(formatMicroCny("0"), "¥0.00");
  assert.equal(formatMicroCny("-1"), "—");
  assert.equal(formatCreditsFromUnits("141680000"), "1.42");
  assert.equal(formatCreditsFromUnits("400000000000"), "4,000.00");
  assert.equal(formatSignedCreditsFromUnits("-141680000"), "-1.42");
  assert.equal(formatSignedCreditsFromUnits("141680000"), "+1.42");
  assert.equal(formatSignedCreditsFromUnits("0"), "0.00");
});

test("model billed credits display uses two-decimal credits instead of raw minimum units", () => {
  const flash = `${formatCreditsFromUnits("8000000000")} 积分`;
  assert.equal(flash, "80.00 积分");
  assert.equal(flash.includes("单位"), false);
  assert.equal(flash.includes("8,000,000,000"), false);
  const pro = `${formatCreditsFromUnits("7800000000")} 积分`;
  assert.equal(pro, "78.00 积分");
  assert.equal(formatCreditsFromUnits("0"), "0.00");
  assert.equal(formatCreditsFromUnits("141680000"), "1.42");
  assert.equal(formatCreditsFromUnits("400000000000"), "4,000.00");
  assert.equal(formatCreditsFromUnits("10000000000000001"), "100,000,000.00");
  for (const invalid of [undefined, null, "", "1e8", "-1", "-141680000", 80, "8,000,000,000"]) {
    assert.equal(formatCreditsFromUnits(invalid), "—", String(invalid));
  }
});

test("signed money and micro-CNY formatting distinguishes negatives, zero and invalid values", () => {
  assert.equal(formatSignedMoneyMinor("-2000", "CNY"), "-¥20.00");
  assert.equal(formatSignedMoneyMinor("0", "CNY"), "¥0.00");
  assert.equal(formatSignedMoneyMinor("67600", "CNY"), "¥676.00");
  assert.equal(formatSignedMoneyMinor("-10000000000000001", "CNY"), "-¥100,000,000,000,000.01");
  assert.equal(formatSignedMoneyMinor("invalid", "CNY"), "—");
  assert.equal(formatSignedMoneyMinor("-0", "CNY"), "—");
  assert.equal(formatSignedMoneyMinor(undefined, "CNY"), "—");
  assert.equal(formatSignedMoneyMinor("-2000", "bad"), "—");
  assert.equal(formatSignedMicroCny("-140000000"), "-¥140.00");
  assert.equal(formatSignedMicroCny("-444785000"), "-¥444.79");
  assert.equal(formatSignedMicroCny("-1"), "¥0.00");
  assert.equal(formatSignedMicroCny("0"), "¥0.00");
  assert.equal(formatSignedMicroCny("444782609"), "¥444.78");
  assert.equal(formatSignedMicroCny("invalid"), "—");
  assert.equal(formatSignedMicroCny(null), "—");
});

test("statement display always formats CNY minor and annotates original currency separately", () => {
  for (const currency of ["USD", "JPY", "USDT", "CNY"]) {
    assert.deepEqual(statementCostDisplay("20000", currency), {
      amount: "¥200.00",
      currencyMark: `原币 ${currency}`,
    });
  }
  assert.deepEqual(statementCostDisplay("10000000000000001", "USDT"), {
    amount: "¥100,000,000,000,000.01",
    currencyMark: "原币 USDT",
  });
  assert.deepEqual(statementCostDisplay("20000", null), { amount: "¥200.00", currencyMark: "" });
  assert.deepEqual(statementCostDisplay("20000", "bad-cur"), { amount: "¥200.00", currencyMark: "" });
  assert.deepEqual(statementCostDisplay("-1", "USD"), { amount: "—", currencyMark: "原币 USD" });
  assert.equal(statementCurrencyMark("USDT"), "原币 USDT");
  assert.equal(statementCurrencyMark("usdt"), "");
  assert.equal(statementCurrencyMark("123456789"), "");
});

test("overview source state keeps empty, estimated and statement months distinct", () => {
  assert.equal(overviewCostState({ hasData: false, costSource: "STATEMENT" }), "EMPTY");
  assert.equal(overviewCostStateLabel("EMPTY"), "无账务数据");
  assert.equal(overviewCostState({ hasData: true, costSource: "STATEMENT" }), "STATEMENT");
  assert.equal(overviewCostStateLabel("STATEMENT"), "月账单");
  assert.equal(overviewCostState({ hasData: true, costSource: "ESTIMATED_ROLLUP" }), "ESTIMATED_ROLLUP");
  assert.equal(overviewCostStateLabel("ESTIMATED_ROLLUP"), "暂估");
});

test("token, margin and share formatting distinguishes signs and non-positive revenue", () => {
  assert.equal(formatTokens("1250000"), "1,250,000");
  assert.equal(formatTokens("10000000000000001"), "10,000,000,000,000,001");
  assert.equal(formatSignedTokens("250000"), "+250,000");
  assert.equal(formatSignedTokens("-250000"), "-250,000");
  assert.equal(formatSignedTokens("0"), "0");
  assert.equal(formatBpsPercent(1051), "10.51%");
  assert.equal(formatBpsPercent(5266), "52.66%");
  assert.equal(formatBpsPercent(-50), "-0.50%");
  assert.equal(formatBpsPercent(null), "不可计算");
  assert.equal(formatMultiplier("1.15"), "1.15");
  assert.equal(formatMultiplier(undefined, 11500), "1.15");
  assert.equal(budgetDirection("250000"), "OVER");
  assert.equal(budgetDirection("-1"), "UNDER");
  assert.equal(budgetDirection("0"), "EVEN");
  assert.equal(budgetDirection("bad"), "INVALID");
  assert.equal(budgetDirectionLabel("OVER"), "超出预算");
  assert.equal(sharePercent("300000000", "320000000"), 93.7);
  assert.equal(sharePercent("320000000", "320000000"), 100);
  assert.equal(sharePercent("0", "0"), 0);
});

test("month stepper and Shanghai clocks are deterministic", () => {
  assert.equal(isValidMonth("2026-12"), true);
  for (const value of ["2026-13", "2026-00", "0000-01", "2026-1", ""]) {
    assert.equal(isValidMonth(value), false, value);
  }
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-06", 0), "2026-06");
  assert.equal(shiftMonth("bad", 1), "bad");
  assert.equal(formatMonthLabel("2026-12"), "2026 年 12 月");
  assert.equal(formatMonthLabel("2027-01"), "2027 年 1 月");
  assert.equal(currentShanghaiMonth(new Date("2026-12-31T16:30:00Z")), "2027-01");
  assert.equal(currentShanghaiDayKey(new Date("2026-12-23T17:00:00Z")), "2026-12-24");
  assert.equal(formatTimestamp(0), "1970-01-01 08:00:00");
  assert.equal(formatTimestamp(null), "—");
  assert.equal(formatTimestamp(Number.NaN), "—");
});

test("admin labels localize statuses and sources", () => {
  assert.equal(intervalLabel("YEAR"), "年付");
  assert.equal(intervalLabel("MONTH"), "月付");
  assert.equal(orderStatusLabel("PENDING_PAYMENT"), "待支付");
  assert.equal(orderStatusLabel("PAID"), "已支付");
  assert.equal(orderStatusLabel("REFUNDED"), "已退款");
  assert.equal(orderStatusLabel("EXPIRED"), "已过期");
  assert.equal(costSourceLabel("STATEMENT"), "月账单");
  assert.equal(costSourceLabel("ESTIMATED_ROLLUP"), "暂估");
  assert.equal(usageSourceLabel("OFFICIAL"), "官方回执");
  assert.equal(usageSourceLabel("FALLBACK_ESTIMATE"), "断流估算");
  assert.equal(attributionLabel("PLATFORM_FAULT"), "平台故障");
  assert.equal(abuseStatusLabel("LIMITED"), "受限");
  assert.equal(abusePolicyLabel("FORCE_NON_STREAM_AND_CAP_INPUT"), "强制非流式并限制输入");
});

test("request paths keep only contract filters and escape AccountClient grammar", () => {
  assert.equal(overviewPath("2026-12"), "/platform/billing/overview?month=2026-12");
  assert.equal(pricingPath(), "/platform/billing/pricing");
  assert.equal(statementsPath("2026-12"), "/platform/billing/statements/2026-12");
  assert.equal(orderPath("order.one"), "/platform/billing/orders/order.one");
  assert.equal(orderRefundPath("order.one"), "/platform/billing/orders/order.one/refund");
  assert.equal(callPath("attempt-1"), "/platform/billing/calls/attempt-1");
  assert.equal(abuseReleasePath("risk-1"), "/platform/billing/abuse/risk-1/release");
  assert.equal(ordersPath({}), "/platform/billing/orders");
  assert.equal(
    ordersPath({ month: "2026-12", status: "PAID", q: " 订单* '()~ +  ", ownerKind: "USER", ownerId: "user-1" }),
    "/platform/billing/orders?month=2026-12&status=PAID&q=%E8%AE%A2%E5%8D%95%2A%20%27%28%29%7E%20%2B&ownerKind=USER&ownerId=user-1",
  );
  const calls = callsPath({
    month: "2026-12", q: "flash", ownerKind: "USER", ownerId: "user-1",
    model: "molis/deepseek-flash", usageSource: "OFFICIAL", attribution: "USER",
    provider: "", taskId: undefined,
  });
  assert.equal(calls, "/platform/billing/calls?month=2026-12&q=flash&ownerKind=USER&ownerId=user-1&model=molis%2Fdeepseek-flash&usageSource=OFFICIAL&attribution=USER");
  assert.equal(abusePath({ status: "LIMITED", q: "risk" }), "/platform/billing/abuse?status=LIMITED&q=risk");
  const pathPattern = /^\/[A-Za-z0-9/_%.-]+(?:\?[A-Za-z0-9/_?=&%+.-]*)?$/;
  for (const path of [
    ordersPath({ month: "2026-12", q: "订单* '()~ +" }),
    callsPath({ month: "2026-12", q: "模型!*()~" }),
    abusePath({ q: "主体*'()~" }),
  ]) {
    assert.equal(pathPattern.test(path), true, path);
    assert.doesNotMatch(path, /[!'()*~]/);
  }
  assert.equal(encodeQueryValue("a b*c~"), "a%20b%2Ac%7E");
});

test("scoped write keys reuse a retry key until the payload changes", () => {
  const scoped = new ScopedWriteKey();
  const first = scoped.keyFor({ statements: [{ provider: "openai", actualCostMinor: "100" }] });
  assert.equal(scoped.keyFor({ statements: [{ provider: "openai", actualCostMinor: "100" }] }), first);
  const second = scoped.keyFor({ statements: [{ provider: "openai", actualCostMinor: "101" }] });
  assert.notEqual(second, first);
  assert.match(first, /^[A-Za-z0-9_.-]{1,128}$/);
  assert.match(newIdempotencyKey(), /^[A-Za-z0-9_.-]{1,128}$/);
  scoped.clear();
  assert.notEqual(scoped.keyFor({ statements: [{ provider: "openai", actualCostMinor: "101" }] }), second);
});

test("error helpers distinguish sessions, permissions and Billing outages", async () => {
  const { AuthError } = await import("../src/shared/api/account-client.ts");
  assert.equal(isSessionError(new AuthError("SESSION_EXPIRED", 401)), true);
  assert.equal(isSessionError(new AuthError("UNAUTHENTICATED", 401)), true);
  assert.equal(isForbidden(new AuthError("FORBIDDEN", 403)), true);
  assert.equal(isForbidden(new AuthError("BILLING_UNAVAILABLE", 503)), false);
  assert.equal(platformBillingErrorMessage(new AuthError("BILLING_UNAVAILABLE", 503)), "账务服务暂时不可用，请稍后再试。");
  assert.equal(platformBillingErrorMessage(new AuthError("ORDER_NOT_REFUNDABLE", 409)), "当前订单不可退款：仅未生效的未来订单支持整笔退款。");
  assert.equal(platformBillingErrorMessage(new Error("boom"), "备用提示"), "备用提示");
});

test("statement validation mirrors canonical minor, currency and note rules", () => {
  const providers = [
    { provider: "deepseek", statementCostMinor: "12345", currency: "CNY", note: "已核对" },
    { provider: "openai", statementCostMinor: null, currency: null, note: null },
  ];
  assert.deepEqual(statementDraftRows(providers), [
    { provider: "deepseek", amount: "12345", currency: "CNY", note: "已核对", existing: true },
    { provider: "openai", amount: "", currency: "CNY", note: "", existing: false },
  ]);
  const ok = validateStatementRows([
    { provider: "deepseek", amount: " 12345 ", currency: "CNY", note: " 已核对 ", existing: true },
    { provider: "openai", amount: "10000000000000001", currency: "USD", note: "", existing: false },
  ]);
  assert.deepEqual(ok.errors, {});
  assert.deepEqual(ok.statements, [
    { provider: "deepseek", actualCostMinor: "12345", currency: "CNY", note: "已核对" },
    { provider: "openai", actualCostMinor: "10000000000000001", currency: "USD", note: null },
  ]);
  const skipped = validateStatementRows([
    { provider: "deepseek", amount: "12345", currency: "CNY", note: "", existing: true },
    { provider: "openai", amount: "", currency: "CNY", note: "", existing: false },
  ]);
  assert.equal(skipped.statements.length, 1);
  assert.equal(skipped.form, undefined);
  const invalid = validateStatementRows([
    { provider: "deepseek", amount: "12.5", currency: "cny", note: "", existing: true },
    { provider: "openai", amount: "10", currency: "CNY", note: "bad\u0000note", existing: false },
  ]);
  assert.deepEqual(invalid.errors, {
    deepseek: { amount: "请输入非负整数（分）", currency: "币种应为 1-8 位大写字母或数字" },
    openai: { note: "备注不超过 200 字节（UTF-8）且不能包含控制字符" },
  });
  assert.deepEqual(validateStatementRows([
    { provider: "deepseek", amount: "", currency: "CNY", note: "", existing: true },
  ]).errors, { deepseek: { amount: "请输入折合人民币分" } });
  assert.equal(validateStatementRows([
    { provider: "openai", amount: "", currency: "CNY", note: "", existing: false },
  ]).form, "请填写至少一个渠道的折合人民币分。");
});

test("statement note validation enforces Billing's UTF-8 byte limit", () => {
  const row = (note: string) => [{
    provider: "deepseek", amount: "12345", currency: "CNY", note, existing: true,
  }];
  assert.equal(new TextEncoder().encode("账".repeat(66)).length, 198);
  assert.equal(new TextEncoder().encode("账".repeat(67)).length, 201);
  const pass198 = validateStatementRows(row("账".repeat(66)));
  assert.deepEqual(pass198.errors, {});
  assert.equal(pass198.statements[0]!.note, "账".repeat(66));
  assert.deepEqual(validateStatementRows(row("a".repeat(200))).errors, {});
  assert.deepEqual(validateStatementRows(row(" " + "账".repeat(66) + " ")).errors, {});
  for (const note of ["账".repeat(67), "a".repeat(201), "a".repeat(199) + "账"]) {
    assert.deepEqual(validateStatementRows(row(note)).errors, {
      deepseek: { note: "备注不超过 200 字节（UTF-8）且不能包含控制字符" },
    }, `${note.length} chars`);
  }
});

test("AccountClient permits idempotent PUT writes with CSRF and same-origin credentials", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const client = new AccountClient({
    origin: "http://127.0.0.1:8787",
    fetch: async (url, init) => {
      calls.push({ url: String(url), init: init! });
      return Response.json(
        { data: calls.length === 1 ? { state: "AUTHENTICATED", user: { userId: "u", displayName: "U", version: 1 } } : { month: "2026-12", savedAt: 1, statements: [] } },
        { headers: { "Content-Type": "application/json", "X-CSRF-Token": "csrf-fixture" } },
      );
    },
  });
  try {
    const result = await client.request<unknown>(
      "/platform/billing/statements/2026-12",
      { statements: [] },
      "PUT",
      "write-key-1",
    );
    assert.deepEqual(result, { month: "2026-12", savedAt: 1, statements: [] });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "http://127.0.0.1:8787/api/account/session");
    assert.equal(calls[1].url, "http://127.0.0.1:8787/api/account/platform/billing/statements/2026-12");
    assert.equal(calls[1].init.method, "PUT");
    assert.equal(calls[1].init.credentials, "same-origin");
    const headers = new Headers(calls[1].init.headers);
    assert.equal(headers.get("X-CSRF-Token"), "csrf-fixture");
    assert.equal(headers.get("Idempotency-Key"), "write-key-1");
    assert.equal(headers.get("Content-Type"), "application/json");
    assert.equal(headers.get("Authorization"), null);
    assert.equal(calls[1].init.body, JSON.stringify({ statements: [] }));
    await assert.rejects(() => client.request("/platform/billing/orders", {}, "DELETE"), { code: "INVALID_REQUEST" });
  } finally {
    client.close();
  }
});
