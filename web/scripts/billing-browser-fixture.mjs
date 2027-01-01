// Deterministic Billing DTOs for page QA. Auth still verifies each browser subject.
const paymentWindow = 30 * 60 * 1000;
// Internal fixture arithmetic stays in integer units; DTO responses serialize decimal strings.
const plans = {
  USER: { planId: "work-personal-test", name: "个人测试套餐", monthlyPriceMinor: 1000, yearlyPriceMinor: 10000, monthlyCredits: 10_000_000_000, entitlements: { syncEnabled: true, storageLimitBytes: 5 * 1024 ** 3, historyRetentionDays: 30, seatLimit: null } },
  TENANT: { planId: "work-team-test", name: "团队测试套餐", monthlyPriceMinor: 3000, yearlyPriceMinor: 30000, monthlyCredits: 50_000_000_000, entitlements: { syncEnabled: true, storageLimitBytes: 50 * 1024 ** 3, historyRetentionDays: 180, seatLimit: 1 } },
};
const paidLabel = "PAID";
const response = (data, status = 200) => Response.json({ data }, { status });
const error = (status, code) => Response.json({ error: { code } }, { status });

const HOUR = 3_600_000;
const DAY = 86_400_000;
const MINUTE = 60_000;
const SHANGHAI_OFFSET = 8 * HOUR;
const MAX_INT64 = 9_223_372_036_854_775_807n;

function shanghaiParts(now = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = {};
  for (const part of formatter.formatToParts(now)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return parts;
}

export function shanghaiMonth(now = new Date()) {
  const parts = shanghaiParts(now);
  return `${parts.year}-${parts.month}`;
}

function shanghaiDayKey(now = new Date()) {
  const parts = shanghaiParts(now);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function shiftMonth(month, delta) {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1;
  const total = year * 12 + index + delta;
  const nextYear = Math.floor(total / 12);
  const nextMonth = total - nextYear * 12 + 1;
  return `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}`;
}

function validMonth(month) {
  return typeof month === "string" && /^(?!0000)[0-9]{4}-(0[1-9]|1[0-2])$/.test(month);
}

function roundDiv(numerator, denominator) {
  const negative = numerator < 0n;
  const absolute = negative ? -numerator : numerator;
  const rounded = (absolute * 2n + denominator) / (denominator * 2n);
  return negative ? -rounded : rounded;
}

function addMonths(at, months) {
  const date = new Date(at);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  return date.setUTCDate(Math.min(day, lastDay));
}

export function billingBrowserFixture(verify, shared, adminAuthorize) {
  const orders = new Map();
  const ledger = new Map();
  const receipts = new Map();
  const seatsByOwner = new Map();
  const reservedByOwner = new Map();
  const balanceOverrides = new Map();
  let clockOffset = 0;

  const entitlementsView = value => ({
    ...value,
    storageLimitBytes: String(value.storageLimitBytes),
    historyRetentionDays: String(value.historyRetentionDays),
    seatLimit: value.seatLimit === null ? null : String(value.seatLimit),
  });
  const planView = value => ({
    ...value,
    monthlyPriceMinor: String(value.monthlyPriceMinor),
    yearlyPriceMinor: String(value.yearlyPriceMinor),
    monthlyCredits: String(value.monthlyCredits),
    entitlements: entitlementsView(value.entitlements),
  });
  const orderViewBase = value => ({
    ...value,
    amountMinor: String(value.amountMinor),
    monthlyCredits: String(value.monthlyCredits),
  });
  const ledgerView = entry => ({
    ...entry,
    deltaGranted: String(entry.deltaGranted),
    deltaAvailable: String(entry.deltaAvailable),
    deltaReserved: String(entry.deltaReserved),
    deltaConsumed: String(entry.deltaConsumed),
    deltaExpired: String(entry.deltaExpired),
  });

  function useCredit(ownerId, actorUserId, referenceId, units = 100_000_000) {
    if (!ledger.has(ownerId)) ledger.set(ownerId, []);
    ledger.get(ownerId).unshift({
      id: referenceId, kind: "CONSUME", actorUserId, referenceId, occurredAt: Date.now() + clockOffset,
      deltaGranted: 0, deltaAvailable: -units, deltaReserved: 0, deltaConsumed: units, deltaExpired: 0,
    });
  }

  // ---- Platform billing administration fixture (ten /internal/v1/admin/* routes). ----
  const adminNow = Date.now();
  const adminMonth = shanghaiMonth();
  const previousAdminMonth = shiftMonth(adminMonth, -1);
  const negativeAdminMonth = shiftMonth(adminMonth, -2);
  const adminDayKey = shanghaiDayKey();
  const futureStart = adminNow + 3 * DAY;
  const activeStart = adminNow - 10 * DAY;
  const activeEnd = adminNow + 20 * DAY;

  const adminStatements = new Map([
    ["deepseek", { actualCostMinor: "30000", currency: "USDT", note: "当月 DeepSeek 账单", updatedBy: "seed-admin", updatedAt: adminNow - 2 * HOUR }],
  ]);
  const adminProviderBases = [
    {
      provider: "deepseek",
      hasCalls: true,
      callCount: 18,
      estimatedCostMicroCny: "280000000",
      platformFaultCostMicroCny: "10000000",
      holdOverrunMicroCny: "5000000",
      abortRiskMicroCny: "3000000",
      estimatedInputTokens: "600000",
      estimatedOutputTokens: "90000",
      inputHitTokens: "500000",
      inputMissTokens: "250000",
      outputTokens: "110000",
      billedUnits: "15800000000",
      updatedAt: adminNow - 10 * MINUTE,
      models: [
        {
          model: "molis/deepseek-flash", callCount: 12,
          estimatedInputTokens: "400000", estimatedOutputTokens: "60000",
          inputHitTokens: "320000", inputMissTokens: "160000", outputTokens: "70000",
          estimatedTotalTokens: "460000", actualTotalTokens: "550000", budgetTokenDiff: "90000",
          costMicroCny: "120000000", billedUnits: "8000000000",
          platformFaultCostMicroCny: "6000000", holdOverrunMicroCny: "3000000", abortRiskMicroCny: "1000000",
          costSource: "ESTIMATED_ROLLUP", updatedAt: adminNow - 10 * MINUTE,
        },
        {
          model: "molis/deepseek-v4-pro", callCount: 6,
          estimatedInputTokens: "200000", estimatedOutputTokens: "30000",
          inputHitTokens: "180000", inputMissTokens: "90000", outputTokens: "40000",
          estimatedTotalTokens: "230000", actualTotalTokens: "310000", budgetTokenDiff: "80000",
          costMicroCny: "160000000", billedUnits: "7800000000",
          platformFaultCostMicroCny: "4000000", holdOverrunMicroCny: "2000000", abortRiskMicroCny: "2000000",
          costSource: "ESTIMATED_ROLLUP", updatedAt: adminNow - 12 * MINUTE,
        },
      ],
    },
    {
      provider: "openai",
      hasCalls: true,
      callCount: 5,
      estimatedCostMicroCny: "20000000",
      platformFaultCostMicroCny: "0",
      holdOverrunMicroCny: "0",
      abortRiskMicroCny: "4000000",
      estimatedInputTokens: "80000",
      estimatedOutputTokens: "10000",
      inputHitTokens: "70000",
      inputMissTokens: "20000",
      outputTokens: "12000",
      billedUnits: "1800000000",
      updatedAt: adminNow - 14 * MINUTE,
      models: [
        {
          model: "openai/gpt-5-mini", callCount: 5,
          estimatedInputTokens: "80000", estimatedOutputTokens: "10000",
          inputHitTokens: "70000", inputMissTokens: "20000", outputTokens: "12000",
          estimatedTotalTokens: "90000", actualTotalTokens: "102000", budgetTokenDiff: "12000",
          costMicroCny: "20000000", billedUnits: "1800000000",
          platformFaultCostMicroCny: "0", holdOverrunMicroCny: "0", abortRiskMicroCny: "4000000",
          costSource: "ESTIMATED_ROLLUP", updatedAt: adminNow - 14 * MINUTE,
        },
      ],
    },
  ];

  function adminPricingData() {
    return {
      pricingVersion: "v2026.12",
      currency: "CNY",
      priceUnit: "micro_cny_per_million_tokens",
      targetMarginBps: 1000,
      markupBps: 11500,
      markupMultiplier: "1.15",
      unitsPerMicroCny: "1000",
      models: [
        { model: "molis/deepseek-flash", inputHitMicroCnyPerMillion: "40000", inputMissMicroCnyPerMillion: "2000000", outputMicroCnyPerMillion: "8000000", maxOutputTokens: 16384 },
        { model: "molis/deepseek-v4-pro", inputHitMicroCnyPerMillion: "300000", inputMissMicroCnyPerMillion: "9000000", outputMicroCnyPerMillion: "27000000", maxOutputTokens: 32768 },
      ],
    };
  }

  function adminOverviewData(month) {
    if (month === negativeAdminMonth) {
      const negativeProvider = (provider, actualCostMinor, currency, note, callCount) => {
        const micro = BigInt(actualCostMinor) * 10000n;
        return {
          provider, hasCalls: true, costSource: "STATEMENT", missingStatement: false, callCount,
          estimatedCostMicroCny: micro.toString(),
          statementCostMinor: actualCostMinor, statementCostMicroCny: micro.toString(),
          effectiveCostMicroCny: micro.toString(), userCostMicroCny: micro.toString(),
          platformFaultCostMicroCny: "0", holdOverrunMicroCny: "0", abortRiskMicroCny: "0",
          estimatedInputTokens: "0", estimatedOutputTokens: "0", inputHitTokens: "0",
          inputMissTokens: "0", outputTokens: "0", estimatedTotalTokens: "0", actualTotalTokens: "0",
          budgetTokenDiff: "0", billedUnits: "0", currency, note, updatedBy: "seed-admin",
          updatedAt: adminNow - DAY, models: [],
        };
      };
      return {
        month,
        hasData: true,
        currency: "CNY",
        targetMarginBps: 1000,
        pricingVersion: "v2026.12",
        revenue: { grossRevenueMinor: "1000", aiRevenueMinor: "300", refundMinor: "500", paymentFeeMinor: "2500", netRevenueMinor: "-2000" },
        grossRevenueMinor: "1000", aiRevenueMinor: "300", refundMinor: "500", paymentFeeMinor: "2500", netRevenueMinor: "-2000",
        grossMarginBps: null,
        netProfitMicroCny: "-140000000",
        totalCostMicroCny: "120000000",
        totalCostMinor: "12000",
        costSource: "STATEMENT",
        estimated: false,
        missingProviders: [],
        costAttribution: { userCostMicroCny: "120000000", platformFaultCostMicroCny: "0", holdOverrunMicroCny: "0", abortRiskMicroCny: "0" },
        budgetTokens: { estimatedTotalTokens: "0", actualTotalTokens: "0", diff: "0", overBudget: false },
        providers: [
          negativeProvider("deepseek", "8000", "USDT", "海外美元账单", 3),
          negativeProvider("openai", "4000", "USD", "美元账单", 2),
        ],
        rollupCursor: { lastSeq: "9000000000000001", updatedAt: adminNow - 5 * MINUTE },
        aggregationUpdatedAt: adminNow - 5 * MINUTE,
      };
    }
    if (month !== adminMonth) {
      return {
        month,
        hasData: false,
        currency: "CNY",
        targetMarginBps: 1000,
        pricingVersion: "v2026.12",
        revenue: { grossRevenueMinor: "0", aiRevenueMinor: "0", refundMinor: "0", paymentFeeMinor: "0", netRevenueMinor: "0" },
        grossRevenueMinor: "0", aiRevenueMinor: "0", refundMinor: "0", paymentFeeMinor: "0", netRevenueMinor: "0",
        grossMarginBps: null,
        netProfitMicroCny: "0",
        totalCostMicroCny: "0",
        totalCostMinor: "0",
        costSource: "STATEMENT",
        estimated: false,
        missingProviders: [],
        costAttribution: { userCostMicroCny: "0", platformFaultCostMicroCny: "0", holdOverrunMicroCny: "0", abortRiskMicroCny: "0" },
        budgetTokens: { estimatedTotalTokens: "0", actualTotalTokens: "0", diff: "0", overBudget: false },
        providers: [],
        rollupCursor: { lastSeq: "9000000000000001", updatedAt: adminNow - 5 * MINUTE },
        aggregationUpdatedAt: adminNow - 5 * MINUTE,
      };
    }
    const grossRevenue = 69000n;
    const refund = 1000n;
    const paymentFee = 400n;
    const aiRevenue = 5000n;
    const netRevenue = grossRevenue - refund - paymentFee;
    let totalCost = 0n;
    let totalFault = 0n;
    let totalOverrun = 0n;
    let totalRisk = 0n;
    let estimatedTotal = 0n;
    let actualTotal = 0n;
    const missingProviders = [];
    const providers = [];
    for (const base of adminProviderBases) {
      const statement = adminStatements.get(base.provider);
      const missing = base.hasCalls && !statement;
      if (missing) missingProviders.push(base.provider);
      const estimatedCost = BigInt(base.estimatedCostMicroCny);
      const statementMinor = statement ? BigInt(statement.actualCostMinor) : null;
      const statementMicro = statementMinor === null ? null : statementMinor * 10000n;
      const effectiveCost = statementMicro ?? estimatedCost;
      const fault = BigInt(base.platformFaultCostMicroCny);
      const overrun = BigInt(base.holdOverrunMicroCny);
      const risk = BigInt(base.abortRiskMicroCny);
      const userCost = effectiveCost - fault - overrun;
      totalCost += effectiveCost;
      totalFault += fault;
      totalOverrun += overrun;
      totalRisk += risk;
      const estProviderTotal = BigInt(base.estimatedInputTokens) + BigInt(base.estimatedOutputTokens);
      const actProviderTotal = BigInt(base.inputHitTokens) + BigInt(base.inputMissTokens) + BigInt(base.outputTokens);
      estimatedTotal += estProviderTotal;
      actualTotal += actProviderTotal;
      providers.push({
        provider: base.provider,
        hasCalls: base.hasCalls,
        costSource: statement ? "STATEMENT" : "ESTIMATED_ROLLUP",
        missingStatement: missing,
        callCount: base.callCount,
        estimatedCostMicroCny: estimatedCost.toString(),
        statementCostMinor: statement ? statement.actualCostMinor : null,
        statementCostMicroCny: statementMicro === null ? null : statementMicro.toString(),
        effectiveCostMicroCny: effectiveCost.toString(),
        userCostMicroCny: userCost.toString(),
        platformFaultCostMicroCny: fault.toString(),
        holdOverrunMicroCny: overrun.toString(),
        abortRiskMicroCny: risk.toString(),
        estimatedInputTokens: base.estimatedInputTokens,
        estimatedOutputTokens: base.estimatedOutputTokens,
        inputHitTokens: base.inputHitTokens,
        inputMissTokens: base.inputMissTokens,
        outputTokens: base.outputTokens,
        estimatedTotalTokens: estProviderTotal.toString(),
        actualTotalTokens: actProviderTotal.toString(),
        budgetTokenDiff: (actProviderTotal - estProviderTotal).toString(),
        billedUnits: base.billedUnits,
        currency: statement ? statement.currency : null,
        note: statement ? statement.note : null,
        updatedBy: statement ? statement.updatedBy : null,
        updatedAt: statement ? statement.updatedAt : base.updatedAt,
        models: base.models.map(model => ({ ...model })),
      });
    }
    const netMicro = netRevenue * 10000n;
    const marginBps = netRevenue <= 0n ? null : Number(roundDiv(netMicro - totalCost, netRevenue));
    const netProfitMicro = netMicro - totalCost;
    const totalCostMinor = (totalCost + 5000n) / 10000n;
    const budgetDiff = actualTotal - estimatedTotal;
    const costSource = missingProviders.length ? "ESTIMATED_ROLLUP" : "STATEMENT";
    return {
      month,
      hasData: true,
      currency: "CNY",
      targetMarginBps: 1000,
      pricingVersion: "v2026.12",
      revenue: {
        grossRevenueMinor: grossRevenue.toString(),
        aiRevenueMinor: aiRevenue.toString(),
        refundMinor: refund.toString(),
        paymentFeeMinor: paymentFee.toString(),
        netRevenueMinor: netRevenue.toString(),
      },
      grossRevenueMinor: grossRevenue.toString(),
      aiRevenueMinor: aiRevenue.toString(),
      refundMinor: refund.toString(),
      paymentFeeMinor: paymentFee.toString(),
      netRevenueMinor: netRevenue.toString(),
      grossMarginBps: marginBps,
      netProfitMicroCny: netProfitMicro.toString(),
      totalCostMicroCny: totalCost.toString(),
      totalCostMinor: totalCostMinor.toString(),
      costSource,
      estimated: missingProviders.length > 0,
      missingProviders,
      costAttribution: {
        userCostMicroCny: (totalCost - totalFault - totalOverrun).toString(),
        platformFaultCostMicroCny: totalFault.toString(),
        holdOverrunMicroCny: totalOverrun.toString(),
        abortRiskMicroCny: totalRisk.toString(),
      },
      budgetTokens: {
        estimatedTotalTokens: estimatedTotal.toString(),
        actualTotalTokens: actualTotal.toString(),
        diff: budgetDiff.toString(),
        overBudget: budgetDiff > 0n,
      },
      providers,
      rollupCursor: { lastSeq: "9000000000000001", updatedAt: adminNow - 5 * MINUTE },
      aggregationUpdatedAt: adminNow - 5 * MINUTE,
    };
  }

  const annualPeriodRevenue = (() => {
    const base = 49900n / 12n;
    const remainder = 49900n % 12n;
    return Array.from({ length: 12 }, (_, index) => (base + (index === 11 ? remainder : 0n)).toString());
  })();

  function creditPeriods(orderId, startsAt, count, granted) {
    return Array.from({ length: count }, (_, index) => ({
      id: `${orderId}-period-${index}`,
      orderId,
      monthIndex: index,
      startsAt: addMonths(startsAt, index),
      expiresAt: addMonths(startsAt, index + 1),
      status: index === 0 ? "ACTIVE" : "PENDING",
      granted,
      available: granted,
      reserved: "0",
      consumed: "0",
      expired: "0",
    }));
  }

  const adminOrders = new Map();
  function seedAdminOrder(value) {
    const full = {
      product: "WORK",
      currency: "CNY",
      billingTimeZone: "Asia/Shanghai",
      planVersion: 1,
      interval: "MONTH",
      monthlyCredits: "10000000000",
      aiRevenueMinor: "1000",
      status: "PAID",
      createdAt: adminNow - 3 * DAY,
      paymentExpiresAt: adminNow - 3 * DAY + paymentWindow,
      paidAt: adminNow - 3 * DAY,
      refundedAt: null,
      paymentProvider: "mock-payment",
      providerPaymentId: "pay-" + value.id,
      servicePeriod: null,
      subscriptionId: null,
      subscription: null,
      creditPeriods: [],
      paymentEvents: [],
      paymentFeeMinor: "0",
      costRollup: { costMicroCny: "0", callCount: 0, updatedAt: null, periods: [] },
      adjustments: [],
      month: adminMonth,
      ...value,
    };
    adminOrders.set(full.id, full);
    return full;
  }

  const futureOrder = seedAdminOrder({
    id: "admin-order-future",
    ownerKind: "USER",
    ownerId: "admin-user-subject",
    actorUserId: "admin-user-subject",
    planId: "work-personal-pro",
    planVersion: 3,
    interval: "YEAR",
    amountMinor: "49900",
    monthlyCredits: "400000000000",
    aiRevenueMinor: "40000",
    status: "PAID",
    createdAt: adminNow - 2 * HOUR,
    paymentExpiresAt: adminNow - 2 * HOUR + paymentWindow,
    paidAt: adminNow - 2 * HOUR,
    providerPaymentId: "pay-future-001",
    subscriptionId: "admin-sub-future",
    subscription: {
      id: "admin-sub-future",
      product: "WORK",
      ownerKind: "USER",
      ownerId: "admin-user-subject",
      planId: "work-personal-pro",
      billingTimeZone: "Asia/Shanghai",
      anchorAt: futureStart,
      version: 1,
    },
    servicePeriod: { orderId: "admin-order-future", startsAt: futureStart, endsAt: futureStart + 365 * DAY, revokedAt: null },
    creditPeriods: creditPeriods("admin-order-future", futureStart, 12, "400000000000"),
    paymentEvents: [{
      provider: "mock-payment", externalEventId: "evt-future-payment", eventKind: "PAYMENT",
      providerPaymentId: "pay-future-001", amountMinor: "49900", feeMinor: "299", currency: "CNY",
      occurredAt: adminNow - 2 * HOUR, receivedAt: adminNow - 2 * HOUR,
    }],
    paymentFeeMinor: "299",
    costRollup: {
      costMicroCny: "434782609",
      callCount: 6,
      updatedAt: adminNow - HOUR,
      periods: [{ creditPeriodId: "admin-order-future-period-0", costMicroCny: "434782609", callCount: 6, updatedAt: adminNow - HOUR }],
    },
    adjustments: [],
  });
  const activeOrder = seedAdminOrder({
    id: "admin-order-active",
    ownerKind: "TENANT",
    ownerId: "admin-team-subject",
    actorUserId: "admin-team-actor",
    planId: "work-team-starter",
    planVersion: 2,
    interval: "MONTH",
    amountMinor: "6900",
    monthlyCredits: "50000000000",
    aiRevenueMinor: "5000",
    status: "PAID",
    createdAt: adminNow - 15 * DAY,
    paidAt: adminNow - 15 * DAY,
    servicePeriod: { orderId: "admin-order-active", startsAt: activeStart, endsAt: activeEnd, revokedAt: null },
    providerPaymentId: "pay-active-002",
    subscriptionId: "admin-sub-active",
    subscription: {
      id: "admin-sub-active", product: "WORK", ownerKind: "TENANT", ownerId: "admin-team-subject",
      planId: "work-team-starter", billingTimeZone: "Asia/Shanghai", anchorAt: activeStart, version: 2,
    },
    creditPeriods: creditPeriods("admin-order-active", activeStart, 1, "50000000000"),
    paymentEvents: [{
      provider: "mock-payment", externalEventId: "evt-active-payment", eventKind: "PAYMENT",
      providerPaymentId: "pay-active-002", amountMinor: "6900", feeMinor: "41", currency: "CNY",
      occurredAt: adminNow - 15 * DAY, receivedAt: adminNow - 15 * DAY,
    }],
    paymentFeeMinor: "41",
    costRollup: {
      costMicroCny: "120000000",
      callCount: 4,
      updatedAt: adminNow - 2 * HOUR,
      periods: [{ creditPeriodId: "admin-order-active-period-0", costMicroCny: "120000000", callCount: 4, updatedAt: adminNow - 2 * HOUR }],
    },
  });
  seedAdminOrder({
    id: "admin-order-refunded",
    ownerKind: "USER",
    ownerId: "admin-user-subject",
    actorUserId: "admin-user-subject",
    planId: "work-personal-test",
    amountMinor: "19900",
    aiRevenueMinor: "150",
    status: "REFUNDED",
    createdAt: adminNow - 20 * DAY,
    paidAt: adminNow - 20 * DAY,
    refundedAt: adminNow - 19 * DAY,
    providerPaymentId: "pay-refunded-003",
    servicePeriod: { orderId: "admin-order-refunded", startsAt: adminNow - 19 * DAY, endsAt: adminNow - 19 * DAY + 30 * DAY, revokedAt: adminNow - 19 * DAY },
    creditPeriods: creditPeriods("admin-order-refunded", adminNow - 19 * DAY, 1, "150000000000"),
    paymentEvents: [
      { provider: "mock-payment", externalEventId: "evt-refunded-payment", eventKind: "PAYMENT", providerPaymentId: "pay-refunded-003", amountMinor: "19900", feeMinor: "119", currency: "CNY", occurredAt: adminNow - 20 * DAY, receivedAt: adminNow - 20 * DAY },
      { provider: "mock-payment", externalEventId: "evt-refunded-refund", eventKind: "REFUND", providerPaymentId: "pay-refunded-003", amountMinor: "19900", feeMinor: "0", currency: "CNY", occurredAt: adminNow - 19 * DAY, receivedAt: adminNow - 19 * DAY },
    ],
    paymentFeeMinor: "119",
  });
  seedAdminOrder({
    id: "admin-order-pending",
    ownerKind: "USER",
    ownerId: "admin-user-pending",
    actorUserId: "admin-user-pending",
    planId: "work-personal-test",
    amountMinor: "1900",
    status: "PENDING_PAYMENT",
    createdAt: adminNow - HOUR,
    paymentExpiresAt: adminNow + 30 * MINUTE,
    paidAt: null,
    paymentProvider: null,
    providerPaymentId: null,
  });
  seedAdminOrder({
    id: "admin-order-expired",
    ownerKind: "USER",
    ownerId: "admin-user-expired",
    actorUserId: "admin-user-expired",
    planId: "work-personal-test",
    amountMinor: "1900",
    status: "PENDING_PAYMENT",
    createdAt: adminNow - 2 * DAY,
    paymentExpiresAt: adminNow - DAY,
    paidAt: null,
    paymentProvider: null,
    providerPaymentId: null,
  });
  for (let index = 1; index <= 7; index++) {
    seedAdminOrder({
      id: `admin-order-extra-${index}`,
      ownerKind: index % 2 ? "USER" : "TENANT",
      ownerId: index % 2 ? `admin-user-extra-${index}` : "admin-team-subject",
      actorUserId: index % 2 ? `admin-user-extra-${index}` : "admin-team-actor",
      planId: "work-personal-test",
      amountMinor: "1900",
      status: "PAID",
      createdAt: adminNow - (25 + index) * DAY,
      paidAt: adminNow - (25 + index) * DAY,
      paymentExpiresAt: adminNow - (25 + index) * DAY,
      servicePeriod: { orderId: `admin-order-extra-${index}`, startsAt: adminNow - (24 + index) * DAY, endsAt: adminNow - (24 + index) * DAY + 30 * DAY, revokedAt: null },
      providerPaymentId: `pay-extra-${index}`,
      creditPeriods: creditPeriods(`admin-order-extra-${index}`, adminNow - (24 + index) * DAY, 1, "10000000000"),
      paymentFeeMinor: "12",
      paymentEvents: [{
        provider: "mock-payment", externalEventId: `evt-extra-payment-${index}`, eventKind: "PAYMENT",
        providerPaymentId: `pay-extra-${index}`, amountMinor: "1900", feeMinor: "12", currency: "CNY",
        occurredAt: adminNow - (25 + index) * DAY, receivedAt: adminNow - (25 + index) * DAY,
      }],
    });
  }

  const adminOrderReceipts = new Map();
  function adminOrderStatus(order, now = adminNow) {
    return order.status === "PENDING_PAYMENT" && now >= order.paymentExpiresAt ? "EXPIRED" : order.status;
  }
  function adminOrderRefundable(order, now = adminNow) {
    return order.status === "PAID" && (!order.servicePeriod || order.servicePeriod.revokedAt === null)
      && Boolean(order.servicePeriod) && now < order.servicePeriod.startsAt;
  }
  function adminOrderBase(order, now = adminNow) {
    const amountMinor = String(order.amountMinor);
    return {
      id: order.id,
      product: order.product,
      ownerKind: order.ownerKind,
      ownerId: order.ownerId,
      actorUserId: order.actorUserId,
      planId: order.planId,
      planVersion: order.planVersion,
      interval: order.interval,
      currency: order.currency,
      amountMinor,
      monthlyCredits: String(order.monthlyCredits),
      aiRevenueMinor: String(order.aiRevenueMinor),
      billingTimeZone: order.billingTimeZone,
      status: adminOrderStatus(order, now),
      createdAt: order.createdAt,
      paymentExpiresAt: order.paymentExpiresAt,
      paidAt: order.paidAt,
      refundedAt: order.refundedAt,
      paymentProvider: order.paymentProvider,
      providerPaymentId: order.providerPaymentId,
      servicePeriod: order.servicePeriod ? { ...order.servicePeriod } : null,
      refundable: adminOrderRefundable(order, now),
      subscriptionId: order.subscriptionId,
    };
  }
  function adminOrderListItem(order) {
    return {
      ...adminOrderBase(order),
      paymentFeeMinor: String(order.paymentFeeMinor),
      costRollup: {
        costMicroCny: order.costRollup.costMicroCny,
        callCount: order.costRollup.callCount,
        updatedAt: order.costRollup.updatedAt,
      },
    };
  }
  function adminOrderDetail(order) {
    const base = adminOrderBase(order);
    const refundAmount = base.status === "REFUNDED" && order.refundedAt !== null ? String(order.amountMinor) : "0";
    const periodRevenue = order.interval === "YEAR" ? annualPeriodRevenue : [String(order.amountMinor)];
    return {
      ...base,
      subscription: order.subscription ? { ...order.subscription } : null,
      creditPeriods: order.creditPeriods.map(period => ({ ...period })),
      paymentEvents: order.paymentEvents.map(event => ({ ...event })),
      paymentSummary: {
        paymentFeeMinor: String(order.paymentFeeMinor),
        refundAmountMinor: refundAmount,
      },
      revenue: {
        amountMinor: String(order.amountMinor),
        aiRevenueMinor: String(order.aiRevenueMinor),
        interval: order.interval,
        periodRevenueMinor: [...periodRevenue],
      },
      costRollup: {
        costMicroCny: order.costRollup.costMicroCny,
        callCount: order.costRollup.callCount,
        updatedAt: order.costRollup.updatedAt,
        periods: order.costRollup.periods.map(period => ({ ...period })),
      },
      adjustments: order.adjustments.map(adjustment => ({ ...adjustment })),
    };
  }

  const adminCalls = [];
  function seedAdminCall(value) {
    const item = {
      product: "WORK",
      ownerKind: "USER",
      actorUserId: value.ownerId,
      taskId: null,
      promptId: "general.chat",
      provider: "deepseek",
      model: "molis/deepseek-flash",
      upstreamRequestId: null,
      pricingVersion: "v2026.12",
      usageSource: "OFFICIAL",
      attribution: "USER",
      estimatedInputTokens: "10000",
      estimatedOutputTokens: "2000",
      inputHitTokens: "10000",
      inputMissTokens: "2000",
      outputTokens: "2000",
      estimatedTotalTokens: "12000",
      actualTotalTokens: "14000",
      budgetTokenDiff: "2000",
      reservedUnits: "200000000",
      billedUnits: "100000000",
      releasedUnits: "100000000",
      costMicroCny: "100000",
      holdOverrunMicroCny: "0",
      abortRiskMicroCny: "0",
      faultReason: null,
      occurredAt: adminNow - HOUR,
      createdAt: adminNow - HOUR,
      month: adminMonth,
      hold: null,
      creditPeriod: null,
      order: null,
      reconciliationDiffs: [],
      ...value,
    };
    adminCalls.push(item);
    return item;
  }

  const futureHold = {
    id: "hold-01", creditPeriodId: "admin-order-future-period-0", referenceId: "ref-01",
    actorUserId: "admin-user-subject", callingService: "molis-work", status: "SETTLED",
    amount: "200000000", reserved: "200000000", settled: "141680000", released: "58320000", expired: "0",
    occurredAt: adminNow - 31 * MINUTE, createdAt: adminNow - 31 * MINUTE,
    expiresAt: adminNow - 31 * MINUTE + 180000, updatedAt: adminNow - 30 * MINUTE, renewCount: 1,
  };
  const futureCreditPeriod = futureOrder.creditPeriods[0];
  const activeCreditPeriod = activeOrder.creditPeriods[0];
  function adminOrderSummary(order) {
    return {
      id: order.id, product: order.product, ownerKind: order.ownerKind, ownerId: order.ownerId,
      planId: order.planId, planVersion: order.planVersion, interval: order.interval, currency: order.currency,
      status: adminOrderStatus(order), amountMinor: String(order.amountMinor),
      monthlyCredits: String(order.monthlyCredits), aiRevenueMinor: String(order.aiRevenueMinor),
      createdAt: order.createdAt, paidAt: order.paidAt, refundedAt: order.refundedAt,
      billingTimeZone: order.billingTimeZone, paymentProvider: order.paymentProvider,
      providerPaymentId: order.providerPaymentId,
    };
  }
  const adminCallSeeds = [
    {
      attemptId: "admin-call-01", holdId: "hold-01", creditPeriodId: futureCreditPeriod.id,
      orderId: futureOrder.id, ownerKind: "USER", ownerId: "admin-user-subject",
      actorUserId: "admin-user-subject", taskId: "assistant.work-title",
      upstreamRequestId: "upstream-req-001", model: "molis/deepseek-flash",
      estimatedInputTokens: "80000", estimatedOutputTokens: "10000",
      inputHitTokens: "80000", inputMissTokens: "20000", outputTokens: "10000",
      estimatedTotalTokens: "90000", actualTotalTokens: "110000", budgetTokenDiff: "20000",
      reservedUnits: "200000000", billedUnits: "141680000", releasedUnits: "58320000",
      costMicroCny: "123200", occurredAt: adminNow - 30 * MINUTE, createdAt: adminNow - 31 * MINUTE,
      hold: { ...futureHold }, creditPeriod: { ...futureCreditPeriod, version: 1 },
      order: adminOrderSummary(futureOrder), reconciliationDiffs: [],
    },
    {
      attemptId: "admin-call-02", holdId: "hold-02", creditPeriodId: activeCreditPeriod.id,
      orderId: activeOrder.id, ownerKind: "TENANT", ownerId: "admin-team-subject",
      actorUserId: "admin-team-actor", taskId: null, upstreamRequestId: "upstream-req-002",
      model: "molis/deepseek-v4-pro", usageSource: "PARTIAL_OFFICIAL", attribution: "HOLD_OVERRUN",
      estimatedInputTokens: "120000", estimatedOutputTokens: "20000",
      inputHitTokens: "100000", inputMissTokens: "60000", outputTokens: "40000",
      estimatedTotalTokens: "140000", actualTotalTokens: "200000", budgetTokenDiff: "60000",
      reservedUnits: "200000000", billedUnits: "200000000", releasedUnits: "0",
      costMicroCny: "474000", holdOverrunMicroCny: "70000", abortRiskMicroCny: "15000",
      occurredAt: adminNow - 2 * HOUR, createdAt: adminNow - 2 * HOUR,
      hold: {
        id: "hold-02", creditPeriodId: activeCreditPeriod.id, referenceId: "ref-02",
        actorUserId: "admin-team-actor", callingService: "molis-work", status: "SETTLED",
        amount: "200000000", reserved: "200000000", settled: "200000000", released: "0", expired: "0",
        occurredAt: adminNow - 2 * HOUR, createdAt: adminNow - 2 * HOUR,
        expiresAt: adminNow - 2 * HOUR + 180000, updatedAt: adminNow - 2 * HOUR + 60000, renewCount: 2,
      },
      creditPeriod: { ...activeCreditPeriod, version: 3 },
      order: adminOrderSummary(activeOrder),
      reconciliationDiffs: [{
        id: "diff-01", attemptId: "admin-call-02", reason: "USAGE_DIFF", month: adminMonth,
        diffUnits: "70000", diffBps: "250", disposition: "AUDIT_ONLY", refundLedgerId: null,
        createdAt: adminNow - 2 * HOUR,
      }],
    },
    {
      attemptId: "admin-call-03", holdId: "hold-03", creditPeriodId: activeCreditPeriod.id,
      orderId: activeOrder.id, ownerKind: "USER", ownerId: "admin-user-risk",
      actorUserId: "admin-user-risk", taskId: null, upstreamRequestId: null,
      usageSource: "ZERO", attribution: "PLATFORM_FAULT", faultReason: "UPSTREAM_TIMEOUT",
      estimatedInputTokens: "5000", estimatedOutputTokens: "1000",
      inputHitTokens: "0", inputMissTokens: "0", outputTokens: "0",
      estimatedTotalTokens: "6000", actualTotalTokens: "0", budgetTokenDiff: "-6000",
      reservedUnits: "200000000", billedUnits: "0", releasedUnits: "200000000",
      costMicroCny: "0", holdOverrunMicroCny: "0", abortRiskMicroCny: "0",
      occurredAt: adminNow - 3 * HOUR, createdAt: adminNow - 3 * HOUR,
      hold: {
        id: "hold-03", creditPeriodId: activeCreditPeriod.id, referenceId: "ref-03",
        actorUserId: "admin-user-risk", callingService: "molis-work", status: "RELEASED",
        amount: "200000000", reserved: "200000000", settled: "0", released: "200000000", expired: "0",
        occurredAt: adminNow - 3 * HOUR, createdAt: adminNow - 3 * HOUR,
        expiresAt: adminNow - 3 * HOUR + 180000, updatedAt: adminNow - 3 * HOUR + 5000, renewCount: 0,
      },
      creditPeriod: { ...activeCreditPeriod, version: 4 },
      order: adminOrderSummary(activeOrder), reconciliationDiffs: [],
    },
    {
      attemptId: "admin-call-04", holdId: "hold-04", creditPeriodId: futureCreditPeriod.id,
      orderId: futureOrder.id, ownerKind: "USER", ownerId: "admin-user-subject",
      actorUserId: "admin-user-subject", taskId: null, upstreamRequestId: null,
      usageSource: "FALLBACK_ESTIMATE", attribution: "USER",
      estimatedInputTokens: "3000", estimatedOutputTokens: "500",
      inputHitTokens: "3000", inputMissTokens: "500", outputTokens: "500",
      estimatedTotalTokens: "3500", actualTotalTokens: "2500", budgetTokenDiff: "-1000",
      reservedUnits: "200000000", billedUnits: "120000000", releasedUnits: "80000000",
      costMicroCny: "100000", abortRiskMicroCny: "120000",
      occurredAt: adminNow - 4 * HOUR, createdAt: adminNow - 4 * HOUR,
      hold: { ...futureHold, id: "hold-04", settled: "120000000", released: "80000000", renewCount: 1 },
      creditPeriod: { ...futureCreditPeriod, version: 2 },
      order: adminOrderSummary(futureOrder), reconciliationDiffs: [],
    },
  ];
  adminCallSeeds.forEach(seedAdminCall);
  const usageCycle = ["OFFICIAL", "PARTIAL_OFFICIAL", "FALLBACK_ESTIMATE", "ZERO"];
  const attributionCycle = ["USER", "PLATFORM_FAULT", "HOLD_OVERRUN", "ZERO_COST"];
  for (let index = 5; index <= 12; index++) {
    const tenant = index % 2 === 0;
    seedAdminCall({
      attemptId: `admin-call-${String(index).padStart(2, "0")}`,
      holdId: `hold-${String(index).padStart(2, "0")}`,
      creditPeriodId: tenant ? activeCreditPeriod.id : futureCreditPeriod.id,
      orderId: tenant ? activeOrder.id : futureOrder.id,
      ownerKind: tenant ? "TENANT" : "USER",
      ownerId: tenant ? "admin-team-subject" : `admin-user-extra-${index}`,
      actorUserId: tenant ? "admin-team-actor" : `admin-user-extra-${index}`,
      taskId: index % 3 === 0 ? "memory.extractor" : null,
      upstreamRequestId: `upstream-req-${String(index).padStart(3, "0")}`,
      model: index % 2 === 0 ? "molis/deepseek-v4-pro" : "molis/deepseek-flash",
      provider: "deepseek",
      usageSource: usageCycle[index % usageCycle.length],
      attribution: attributionCycle[index % attributionCycle.length],
      costMicroCny: String(50000 + index * 1000),
      budgetTokenDiff: index % 2 === 0 ? "500" : "-500",
      occurredAt: adminNow - index * HOUR,
      createdAt: adminNow - index * HOUR,
      month: adminMonth,
    });
  }

  const adminAbuse = new Map();
  function seedAbuse(value) {
    const item = {
      ownerKind: "USER",
      actorUserId: value.ownerId,
      dayKey: adminDayKey,
      consecutiveAborts: 0,
      dailyRiskMicroCny: "0",
      status: "NORMAL",
      policy: "NORMAL",
      triggeredAt: null,
      triggerReason: null,
      releasedAt: null,
      releasedBy: null,
      updatedAt: adminNow - 2 * HOUR,
      ...value,
    };
    adminAbuse.set(item.id, item);
    return item;
  }
  seedAbuse({
    id: "risk-limited-1", ownerKind: "USER", ownerId: "risky-user-1", actorUserId: "risky-actor-1",
    consecutiveAborts: 3, dailyRiskMicroCny: "1000000", status: "LIMITED",
    policy: "FORCE_NON_STREAM_AND_CAP_INPUT", triggeredAt: adminNow - 2 * HOUR,
    triggerReason: "CONSECUTIVE_ABORTS", updatedAt: adminNow - 30 * MINUTE,
  });
  seedAbuse({
    id: "risk-normal-1", ownerKind: "TENANT", ownerId: "admin-team-subject", actorUserId: "admin-team-1",
    consecutiveAborts: 1, dailyRiskMicroCny: "250000", status: "NORMAL", policy: "NORMAL",
    updatedAt: adminNow - 45 * MINUTE,
  });
  seedAbuse({
    id: "risk-released-1", ownerKind: "USER", ownerId: "risky-user-2", actorUserId: "risky-actor-2",
    status: "NORMAL", policy: "NORMAL", releasedAt: adminNow - DAY, releasedBy: "seed-admin",
    updatedAt: adminNow - DAY,
  });
  for (let index = 1; index <= 9; index++) {
    seedAbuse({
      id: `risk-extra-${index}`, ownerKind: index % 2 ? "USER" : "TENANT",
      ownerId: `risk-extra-owner-${index}`, actorUserId: `risk-extra-actor-${index}`,
      consecutiveAborts: index === 1 ? 1 : 0,
      dailyRiskMicroCny: index === 1 ? "100000" : "0",
      updatedAt: adminNow - (2 + index) * HOUR,
    });
  }
  const adminAbuseReceipts = new Map();

  function adminAbuseStats() {
    const rows = [...adminAbuse.values()];
    return {
      totalCount: rows.length,
      limitedCount: rows.filter(item => item.status === "LIMITED").length,
      consecutiveAbortSubjects: rows.filter(item => item.consecutiveAborts > 0).length,
      consecutiveAbortsTotal: rows.reduce((total, item) => total + item.consecutiveAborts, 0),
      dailyRiskMicroCny: rows.filter(item => item.dayKey === adminDayKey)
        .reduce((total, item) => total + BigInt(item.dailyRiskMicroCny), 0n).toString(),
      releasedCount: rows.filter(item => item.releasedAt !== null).length,
    };
  }

  const adminFailures = new Map();
  function adminFailOnce(routeKey, status = 503, code = "BILLING_UNAVAILABLE") {
    adminFailures.set(routeKey, { remaining: (adminFailures.get(routeKey)?.remaining ?? 0) + 1, status, code });
  }

  function paginateAdmin(items, query, cursorOf) {
    const limitRaw = query.get("limit");
    let limit = 20;
    if (limitRaw !== null) {
      if (!/^[0-9]+$/.test(limitRaw)) return null;
      limit = Number(limitRaw);
      if (limit < 1 || limit > 100) return null;
    }
    const cursor = query.get("cursor");
    let start = 0;
    if (cursor) {
      const index = items.findIndex(item => cursorOf(item) === cursor);
      if (index < 0) return null;
      start = index + 1;
    }
    const slice = items.slice(start, start + limit);
    const next = start + limit < items.length ? cursorOf(slice.at(-1)) : null;
    return { items: slice, nextCursor: next };
  }

  async function adminFetch(request, url) {
    const { pathname: path, searchParams: query } = url;
    if (!adminAuthorize) throw Error("Admin billing fixture requires AuthInternal authorization");
    if (url.origin !== "https://billing.internal" ||
        ["Cookie", "Origin", "X-CSRF-Token", "X-Actor-User-Id"].some(name => request.headers.has(name))) {
      throw Error("Billing admin fixture received an invalid private request");
    }
    const requestId = request.headers.get("X-Request-Id");
    const assertion = await adminAuthorize({
      method: "POST",
      headers: {
        Authorization: request.headers.get("Authorization"),
        "Content-Type": "application/json",
        "X-Molis-Internal-Secret": shared,
        "X-Request-Id": requestId,
      },
      body: "{}",
    });
    if (!assertion.ok) {
      const payload = await assertion.json().catch(() => null);
      return error(assertion.status, payload?.error?.code ?? "AUTH_UNAVAILABLE");
    }
    const { data } = await assertion.json();
    if (data.permission !== "PLATFORM_PERMISSION_WRITE") return error(403, "FORBIDDEN");
    const actor = data.userId;
    const suffix = path.slice("/internal/v1/admin".length);
    const routeKey = request.method + " " + suffix;
    const failure = adminFailures.get(routeKey);
    if (failure && failure.remaining > 0) {
      failure.remaining -= 1;
      return error(failure.status, failure.code);
    }
    const key = request.headers.get("Idempotency-Key");
    if (request.method !== "GET" && !key) return error(400, "INVALID_REQUEST");
    let body = null;
    if (request.method !== "GET") {
      const text = await request.text();
      if (text) {
        try { body = JSON.parse(text); } catch { return error(400, "INVALID_REQUEST"); }
      }
    }
    const parts = suffix.split("/").slice(1);
    const [resource, id, action] = parts;

    if (request.method === "GET" && resource === "overview" && parts.length === 1) {
      if ([...query.keys()].some(name => name !== "month") || !validMonth(query.get("month"))) {
        return error(400, "INVALID_REQUEST");
      }
      return response(adminOverviewData(query.get("month")));
    }
    if (request.method === "GET" && resource === "pricing" && parts.length === 1) {
      if ([...query.keys()].length) return error(400, "INVALID_REQUEST");
      return response(adminPricingData());
    }
    if (request.method === "PUT" && resource === "statements" && parts.length === 2 && validMonth(id)) {
      if ([...query.keys()].length) return error(400, "INVALID_REQUEST");
      const receiptKey = `statements:${actor}:${key}`;
      const fingerprint = JSON.stringify(body);
      const saved = adminStatementsReceipts.get(receiptKey);
      if (saved) {
        if (saved.fingerprint !== fingerprint) return error(409, "IDEMPOTENCY_CONFLICT");
        return response(saved.data, saved.status);
      }
      if (!body || !Array.isArray(body.statements) || body.statements.length < 1 || body.statements.length > 100) {
        return error(400, "INVALID_REQUEST");
      }
      const seen = new Set();
      for (const item of body.statements) {
        if (!item || typeof item.provider !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/.test(item.provider) ||
            seen.has(item.provider) || typeof item.actualCostMinor !== "string" ||
            !/^(?:0|[1-9][0-9]*)$/.test(item.actualCostMinor) || BigInt(item.actualCostMinor) > MAX_INT64 ||
            typeof item.currency !== "string" || !/^[A-Z0-9]{1,8}$/.test(item.currency) ||
            (item.note !== undefined && item.note !== null &&
              (typeof item.note !== "string" || new TextEncoder().encode(item.note).length > 200 || /[\u0000-\u001f\u007f\ufffd]/.test(item.note)))) {
          return error(400, "INVALID_REQUEST");
        }
        seen.add(item.provider);
      }
      for (const item of body.statements) {
        adminStatements.set(item.provider, {
          actualCostMinor: item.actualCostMinor,
          currency: item.currency,
          note: item.note ?? null,
          updatedBy: actor,
          updatedAt: adminNow,
        });
      }
      const result = {
        month: id,
        savedAt: adminNow,
        statements: body.statements.map(item => ({
          provider: item.provider,
          actualCostMinor: item.actualCostMinor,
          currency: item.currency,
          note: item.note ?? null,
          updatedBy: actor,
          updatedAt: adminNow,
        })),
      };
      adminStatementsReceipts.set(receiptKey, { fingerprint, data: result, status: 200 });
      return response(result);
    }
    if (request.method === "GET" && resource === "orders" && parts.length === 1) {
      const allowed = ["limit", "cursor", "month", "status", "q", "ownerKind", "ownerId"];
      if ([...query.keys()].some(name => !allowed.includes(name))) return error(400, "INVALID_REQUEST");
      const month = query.get("month");
      if (month !== null && !validMonth(month)) return error(400, "INVALID_REQUEST");
      const status = query.get("status");
      if (status !== null && !["PENDING_PAYMENT", "EXPIRED", "PAID", "REFUNDED"].includes(status)) {
        return error(400, "INVALID_REQUEST");
      }
      const ownerKind = query.get("ownerKind");
      if (ownerKind !== null && !["USER", "TENANT"].includes(ownerKind)) return error(400, "INVALID_REQUEST");
      const ownerId = query.get("ownerId");
      if (ownerId !== null && !/^[A-Za-z0-9_.-]{1,128}$/.test(ownerId)) return error(400, "INVALID_REQUEST");
      const q = query.get("q")?.toLowerCase() ?? "";
      const items = [...adminOrders.values()]
        .filter(order => month === null || order.month === month)
        .filter(order => status === null || adminOrderStatus(order) === status)
        .filter(order => ownerKind === null || order.ownerKind === ownerKind)
        .filter(order => ownerId === null || order.ownerId === ownerId)
        .filter(order => !q || [order.id, order.ownerId, order.actorUserId, order.planId, order.providerPaymentId ?? ""]
          .some(value => value.toLowerCase().includes(q)))
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
        .map(adminOrderListItem);
      const page = paginateAdmin(items, query, item => `${item.createdAt}:${item.id}`);
      if (!page) return error(400, "INVALID_REQUEST");
      return response(page);
    }
    if (request.method === "GET" && resource === "orders" && parts.length === 2) {
      if ([...query.keys()].length) return error(400, "INVALID_REQUEST");
      const order = adminOrders.get(id);
      return order ? response(adminOrderDetail(order)) : error(404, "NOT_FOUND");
    }
    if (request.method === "POST" && resource === "orders" && parts.length === 3 && action === "refund") {
      if ([...query.keys()].length) return error(400, "INVALID_REQUEST");
      if (body !== null && (typeof body !== "object" || Object.keys(body).length)) return error(400, "INVALID_REQUEST");
      const receiptKey = `refund:${actor}:${key}`;
      const fingerprint = JSON.stringify({ id });
      const saved = adminOrderReceipts.get(receiptKey);
      if (saved) {
        if (saved.fingerprint !== fingerprint) return error(409, "IDEMPOTENCY_CONFLICT");
        return response(saved.data, saved.status);
      }
      const order = adminOrders.get(id);
      if (!order) return error(404, "NOT_FOUND");
      if (!adminOrderRefundable(order)) return error(409, "ORDER_NOT_REFUNDABLE");
      order.status = "REFUNDED";
      order.refundedAt = adminNow;
      if (order.servicePeriod) order.servicePeriod.revokedAt = adminNow;
      order.paymentEvents.push({
        provider: order.paymentProvider ?? "mock-payment",
        externalEventId: `evt-refund-${id}`,
        eventKind: "REFUND",
        providerPaymentId: order.providerPaymentId ?? "",
        amountMinor: String(order.amountMinor),
        feeMinor: "0",
        currency: order.currency,
        occurredAt: adminNow,
        receivedAt: adminNow,
      });
      const data = adminOrderBase(order);
      adminOrderReceipts.set(receiptKey, { fingerprint, data, status: 200 });
      return response(data);
    }
    if (request.method === "GET" && resource === "calls" && parts.length === 1) {
      const allowed = ["limit", "cursor", "month", "q", "ownerKind", "ownerId", "actorUserId", "orderId", "provider", "model", "taskId", "promptId", "usageSource", "attribution"];
      if ([...query.keys()].some(name => !allowed.includes(name))) return error(400, "INVALID_REQUEST");
      const month = query.get("month");
      if (month !== null && !validMonth(month)) return error(400, "INVALID_REQUEST");
      const ownerKind = query.get("ownerKind");
      if (ownerKind !== null && !["USER", "TENANT"].includes(ownerKind)) return error(400, "INVALID_REQUEST");
      const usageSource = query.get("usageSource");
      if (usageSource !== null && !["OFFICIAL", "PARTIAL_OFFICIAL", "FALLBACK_ESTIMATE", "ZERO"].includes(usageSource)) {
        return error(400, "INVALID_REQUEST");
      }
      const attribution = query.get("attribution");
      if (attribution !== null && !["USER", "PLATFORM_FAULT", "HOLD_OVERRUN", "ZERO_COST"].includes(attribution)) {
        return error(400, "INVALID_REQUEST");
      }
      for (const field of ["ownerId", "actorUserId", "orderId", "taskId", "promptId"]) {
        const value = query.get(field);
        if (value !== null && !/^[A-Za-z0-9_.-]{1,128}$/.test(value)) return error(400, "INVALID_REQUEST");
      }
      const q = query.get("q")?.toLowerCase() ?? "";
      const items = adminCalls
        .filter(call => month === null || call.month === month)
        .filter(call => ownerKind === null || call.ownerKind === ownerKind)
        .filter(call => query.get("ownerId") === null || call.ownerId === query.get("ownerId"))
        .filter(call => query.get("actorUserId") === null || call.actorUserId === query.get("actorUserId"))
        .filter(call => query.get("orderId") === null || call.orderId === query.get("orderId"))
        .filter(call => query.get("provider") === null || call.provider === query.get("provider"))
        .filter(call => query.get("model") === null || call.model === query.get("model"))
        .filter(call => query.get("taskId") === null || call.taskId === query.get("taskId"))
        .filter(call => query.get("promptId") === null || call.promptId === query.get("promptId"))
        .filter(call => usageSource === null || call.usageSource === usageSource)
        .filter(call => attribution === null || call.attribution === attribution)
        .filter(call => !q || [call.attemptId, call.taskId ?? "", call.upstreamRequestId ?? "", call.orderId, call.promptId, call.ownerId, call.actorUserId]
          .some(value => value.toLowerCase().includes(q)))
        .sort((a, b) => b.occurredAt - a.occurredAt || (a.attemptId < b.attemptId ? 1 : a.attemptId > b.attemptId ? -1 : 0))
        .map(call => {
          const { hold, creditPeriod, order, reconciliationDiffs, month: _month, ...item } = call;
          return item;
        });
      const page = paginateAdmin(items, query, item => `${item.occurredAt}:${item.attemptId}`);
      if (!page) return error(400, "INVALID_REQUEST");
      return response(page);
    }
    if (request.method === "GET" && resource === "calls" && parts.length === 2) {
      if ([...query.keys()].length) return error(400, "INVALID_REQUEST");
      const call = adminCalls.find(item => item.attemptId === id);
      if (!call) return error(404, "NOT_FOUND");
      const { month: _month, hold, creditPeriod, order, reconciliationDiffs, ...item } = call;
      return response({
        ...item,
        hold: hold ? { ...hold } : null,
        creditPeriod: creditPeriod ? { ...creditPeriod } : null,
        order: order ? { ...order } : null,
        reconciliationDiffs: reconciliationDiffs.map(diff => ({ ...diff })),
      });
    }
    if (request.method === "GET" && resource === "abuse" && parts.length === 1) {
      const allowed = ["limit", "cursor", "status", "q", "ownerKind", "ownerId", "actorUserId"];
      if ([...query.keys()].some(name => !allowed.includes(name))) return error(400, "INVALID_REQUEST");
      const status = query.get("status");
      if (status !== null && !["NORMAL", "LIMITED"].includes(status)) return error(400, "INVALID_REQUEST");
      const ownerKind = query.get("ownerKind");
      if (ownerKind !== null && !["USER", "TENANT"].includes(ownerKind)) return error(400, "INVALID_REQUEST");
      const q = query.get("q")?.toLowerCase() ?? "";
      const items = [...adminAbuse.values()]
        .filter(item => status === null || item.status === status)
        .filter(item => ownerKind === null || item.ownerKind === ownerKind)
        .filter(item => query.get("ownerId") === null || item.ownerId === query.get("ownerId"))
        .filter(item => query.get("actorUserId") === null || item.actorUserId === query.get("actorUserId"))
        .filter(item => !q || [item.id, item.ownerId, item.actorUserId].some(value => value.toLowerCase().includes(q)))
        .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
        .map(item => ({ ...item }));
      const page = paginateAdmin(items, query, item => `${item.updatedAt}:${item.id}`);
      if (!page) return error(400, "INVALID_REQUEST");
      return response({
        ...page,
        timeZone: "Asia/Shanghai",
        dayKey: adminDayKey,
        stats: adminAbuseStats(),
      });
    }
    if (request.method === "POST" && resource === "abuse" && parts.length === 3 && action === "release") {
      if ([...query.keys()].length) return error(400, "INVALID_REQUEST");
      if (body !== null && (typeof body !== "object" || Object.keys(body).length)) return error(400, "INVALID_REQUEST");
      const receiptKey = `release:${actor}:${key}`;
      const fingerprint = JSON.stringify({ id });
      const saved = adminAbuseReceipts.get(receiptKey);
      if (saved) {
        if (saved.fingerprint !== fingerprint) return error(409, "IDEMPOTENCY_CONFLICT");
        return response(saved.data, saved.status);
      }
      const row = adminAbuse.get(id);
      if (!row) return error(404, "NOT_FOUND");
      const changed = row.status !== "NORMAL" || row.policy !== "NORMAL" || row.consecutiveAborts !== 0
        || row.dailyRiskMicroCny !== "0" || row.triggeredAt !== null || row.triggerReason !== null;
      if (changed) {
        row.consecutiveAborts = 0;
        row.dailyRiskMicroCny = "0";
        row.status = "NORMAL";
        row.policy = "NORMAL";
        row.triggeredAt = null;
        row.triggerReason = null;
        row.releasedAt = adminNow;
        row.releasedBy = actor;
        row.updatedAt = adminNow;
      }
      const data = {
        ...row,
        changed,
      };
      adminAbuseReceipts.set(receiptKey, { fingerprint, data, status: 200 });
      return response(data);
    }
    return error(404, "NOT_FOUND");
  }
  const adminStatementsReceipts = new Map();

  async function fetch(request) {
    const url = new URL(request.url);
    const { pathname: path, searchParams: query } = url;
    const requestId = request.headers.get("X-Request-Id");
    const authorization = request.headers.get("Authorization");
    if (!requestId || !authorization || request.headers.get("X-Molis-Internal-Secret") !== shared ||
        ["Cookie", "Origin", "X-CSRF-Token"].some(name => request.headers.has(name))) {
      throw Error("Billing fixture received an invalid private request");
    }
    if (path.startsWith("/internal/v1/admin/")) {
      return adminFetch(request, url);
    }
    const ownerId = query.get("ownerId");
    const ownerKind = query.get("ownerKind");
    const product = query.get("product");
    const allowDisabledTenant = ownerKind === "TENANT" && request.method === "GET" &&
      (["/api/v1/subscriptions", "/api/v1/credits/balance", "/api/v1/credits/ledger", "/api/v1/orders", "/api/v1/seats"].includes(path) ||
        path.startsWith("/api/v1/orders/"));
    const assertion = await verify({
      method: "POST", headers: {
        "Content-Type": "application/json", Authorization: authorization,
        "X-Request-Id": requestId, "X-Molis-Internal-Secret": shared,
      },
      body: JSON.stringify({ product, owner: { kind: ownerKind, id: ownerId },
        ...(allowDisabledTenant && { allowDisabledTenant: true }),
      }),
    });
    if (!assertion.ok) return assertion;
    const { data: { role, userId, owner, tenantStatus } } = await assertion.json();
    if (tenantStatus === "DISABLED" && role === "MEMBER") return error(403, "TENANT_DISABLED");
    if (owner.id !== ownerId || owner.kind !== ownerKind) throw Error("Unexpected verified Billing subject");
    const canManage = role !== "MEMBER";
    const subject = { product, ownerKind, ownerId };
    const plan = { ...plans[ownerKind], tierRank: 1, product, ownerKind, currency: "CNY", planVersion: 1 };
    const alternative = { ...plan, tierRank: 2, planId: plan.planId + "-plus", name: plan.name + "加强版",
      monthlyPriceMinor: plan.monthlyPriceMinor * 2,
      yearlyPriceMinor: plan.yearlyPriceMinor * 2 + (ownerKind === "TENANT" ? plan.monthlyPriceMinor : 0),
      monthlyCredits: ownerKind === "TENANT" ? 5_000_000_000_000 : plan.monthlyCredits,
      entitlements: { ...plan.entitlements, storageLimitBytes: plan.entitlements.storageLimitBytes * 2,
        historyRetentionDays: ownerKind === "USER" ? 90 : 365 },
    };
    const catalog = [plan, alternative];
    const quote = id => catalog.find(item => item.planId === id);
    const now = Date.now() + clockOffset;
    const scopeOrders = [...orders.values()].reverse().filter(order => order.ownerId === ownerId);
    const isRefundable = order => order.status === paidLabel && order.servicePeriod.startsAt > now;
    const orderView = order => ({
      ...orderViewBase(order),
      status: order.status === "PENDING_PAYMENT" && order.paymentExpiresAt <= now ? "EXPIRED" : order.status,
      refundable: isRefundable(order),
    });
    const active = scopeOrders.find(order => order.status === paidLabel &&
      order.servicePeriod.startsAt <= now && now < order.servicePeriod.endsAt);
    const next = scopeOrders.find(isRefundable);
    const periodView = order => order ? {
      ...order.servicePeriod, tierRank: quote(order.planId).tierRank, orderId: canManage ? order.id : undefined, planId: order.planId,
      planVersion: order.planVersion, planName: quote(order.planId).name, entitlements: entitlementsView(quote(order.planId).entitlements),
      interval: order.interval, monthlyCredits: String(order.monthlyCredits),
    } : null;
    const movements = ledger.get(ownerId) ?? [];
    const page = items => {
      const start = query.has("cursor") ? items.findIndex(item => item.id === query.get("cursor").split(":")[1]) + 1 : 0;
      const limit = Number(query.get("limit") ?? 20);
      const slice = items.slice(start, start + limit);
      return response({ items: slice, nextCursor: start + limit < items.length ? "1:" + slice.at(-1).id : null });
    };

    if (path === "/api/v1/catalog/plans") return response({ items: catalog.map(planView) });
    if (path === "/api/v1/subscriptions") {
      return response({ ...subject, billingTimeZone: (active ?? next)?.billingTimeZone ?? null,
        currentPeriod: periodView(active), futurePeriod: periodView(next),
        paidThroughAt: (next ?? active)?.servicePeriod.endsAt ?? null });
    }
    if (path === "/api/v1/credits/balance") {
      const granted = active ? active.monthlyCredits : 0;
      const consumed = active ? movements.filter(item => item.kind === "CONSUME").reduce((total, item) => total + item.deltaConsumed, 0) : 0;
      const reserved = active ? reservedByOwner.get(ownerId) ?? movements.reduce((total, item) => total + item.deltaReserved, 0) : 0;
      const available = active ? Math.max(0, granted - consumed - reserved) : 0;
      const currentCreditPeriod = active ? {
        startsAt: active.servicePeriod.startsAt,
        expiresAt: Math.min(addMonths(active.servicePeriod.startsAt, 1), active.servicePeriod.endsAt),
      } : null;
      const override = balanceOverrides.get(ownerId);
      if (override) return response({ ...subject, currentCreditPeriod, ...override });
      return response({
        ...subject, available: String(available), granted: String(granted), reserved: String(reserved),
        consumed: String(consumed), currentCreditPeriod,
      });
    }
    if (path === "/api/v1/credits/ledger") {
      const visible = canManage ? movements : movements.filter(entry => entry.actorUserId === userId && entry.kind === "CONSUME");
      return page(visible.map(ledgerView));
    }
    if (path === "/api/v1/seats" || path.startsWith("/api/v1/seats/")) {
      if (ownerKind !== "TENANT") return error(400, "INVALID_REQUEST");
      const seats = seatsByOwner.get(ownerId) ?? new Map();
      seatsByOwner.set(ownerId, seats);
      const seatLimit = active ? quote(active.planId).entitlements.seatLimit : null;
      if (request.method === "GET") {
        return response({ ...subject, subscriptionActive: Boolean(active), seatLimit: seatLimit === null ? null : String(seatLimit),
          usedSeats: seats.size, mySeatAssigned: seats.has(userId),
          items: [...seats.values()].filter(seat => canManage || seat.userId === userId),
        });
      }
      if (!canManage) return error(403, "FORBIDDEN");
      const key = request.headers.get("Idempotency-Key");
      if (!key) return error(400, "INVALID_REQUEST");
      const saved = receipts.get(key);
      if (saved) return response(saved.data, saved.status);
      if (path === "/api/v1/seats") {
        if (!seatLimit) return error(409, "SUBSCRIPTION_REQUIRED");
        if (seats.size >= seatLimit) return error(409, "SEAT_LIMIT_REACHED");
        const { userId: target } = await request.json();
        const seat = { seatId: "seat-" + key, userId: target, assignedBy: userId, assignedAt: now, version: 1 };
        seats.set(target, seat);
        receipts.set(key, { data: seat, status: 201 });
        return response(seat, 201);
      }
      const target = decodeURIComponent(path.split("/").at(-2));
      const seat = seats.get(target);
      if (!seat) return error(404, "NOT_FOUND");
      seats.delete(target);
      const revoked = { ...seat, status: "REVOKED", revokedAt: now, version: seat.version + 1 };
      receipts.set(key, { data: revoked, status: 200 });
      return response(revoked);
    }
    if (!path.startsWith("/api/v1/orders")) return error(404, "NOT_FOUND");
    if (!canManage) return error(403, "FORBIDDEN");
    const [, , , , id, action] = path.split("/");
    const order = scopeOrders.find(order => order.id === id);
    if (request.method === "GET") {
      if (!id) return page(scopeOrders.map(orderView));
      return order ? response(orderView(order)) : error(404, "NOT_FOUND");
    }

    const key = request.headers.get("Idempotency-Key");
    const saved = receipts.get(key);
    if (saved) return response(saved.data, saved.status);
    const commit = (result, status = 200) => {
      const data = structuredClone(orderView(result));
      receipts.set(key, { data, status });
      return response(data, status);
    };
    if (!id) {
      const input = await request.json();
      const plan = quote(input.planId);
      if (!plan) return error(404, "NOT_FOUND");
      const result = {
        ...subject, ...input, id: "qa-order-" + (orders.size + 1), actorUserId: userId,
        planVersion: plan.planVersion, currency: plan.currency,
        amountMinor: input.interval === "MONTH" ? plan.monthlyPriceMinor : plan.yearlyPriceMinor,
        monthlyCredits: plan.monthlyCredits, status: "PENDING_PAYMENT",
        createdAt: now, paymentExpiresAt: now + paymentWindow, paidAt: null, refundedAt: null, servicePeriod: null,
      };
      orders.set(result.id, result);
      return commit(result, 201);
    }
    if (!order) return error(404, "NOT_FOUND");
    if (action === "mock-pay") {
      if (order.paymentExpiresAt <= now) return error(409, "ORDER_EXPIRED");
      if (next) return error(409, "RENEWAL_ALREADY_PURCHASED");
      const startsAt = active?.servicePeriod.endsAt ?? now;
      order.status = paidLabel;
      order.paidAt = now;
      order.servicePeriod = { orderId: id, startsAt, endsAt: addMonths(startsAt, order.interval === "MONTH" ? 1 : 12), revokedAt: null };
      if (!active) {
        movements.unshift({ id: "grant-" + id, kind: "GRANT", actorUserId: null, referenceId: id, occurredAt: now,
          deltaGranted: order.monthlyCredits, deltaAvailable: order.monthlyCredits, deltaReserved: 0, deltaConsumed: 0, deltaExpired: 0 });
        ledger.set(ownerId, movements);
      }
      return commit(order);
    }
    if (action === "refund") {
      if (!isRefundable(order)) return error(409, "ORDER_NOT_REFUNDABLE");
      order.status = "REFUNDED";
      order.refundedAt = now;
      order.servicePeriod.revokedAt = now;
      return commit(order);
    }
    return error(404, "NOT_FOUND");
  }

  function loadHistorySample(orderId, actorUserId) {
    const basis = orders.get(orderId);
    const ownerId = basis.ownerId;
    const now = Date.now() + clockOffset;
    const day = 86_400_000;
    for (let index = 0; index < 25; index++) {
      const id = "qa-load-order-" + index;
      const status = ["PAID", "REFUNDED", "PENDING_PAYMENT", "EXPIRED"][index % 4];
      const paid = status === "PAID" || status === "REFUNDED";
      const createdAt = now - (60 + index) * day;
      const startsAt = createdAt + day;
      orders.set(id, {
        ...basis, id, status, createdAt,
        paymentExpiresAt: status === "PENDING_PAYMENT" ? now + day : startsAt,
        paidAt: paid ? startsAt : null,
        refundedAt: status === "REFUNDED" ? startsAt + day : null,
        servicePeriod: paid ? { orderId: id, startsAt, endsAt: startsAt + 30 * day,
          revokedAt: status === "REFUNDED" ? startsAt + day : null } : null,
      });
    }
    if (!ledger.has(ownerId)) ledger.set(ownerId, []);
    for (let index = 0; index < 50; index++) useCredit(ownerId, actorUserId, "qa-load-credit-" + index);
    const seats = new Map();
    for (let index = 0; index < 25; index++) {
      const id = "qa-load-seat-" + index;
      seats.set(id, { seatId:id, userId:id, assignedBy:actorUserId, assignedAt:now, version:1 });
    }
    seatsByOwner.set(ownerId, seats);
  }

  return {
    fetch, useCredit, loadHistorySample,
    // Existing browser scenarios pass reservation counts in whole credits; DTOs expose minimum units.
    setReserved: (ownerId, credits) => reservedByOwner.set(ownerId, credits * 100_000_000),
    setBalance: (ownerId, fields) => balanceOverrides.set(ownerId, fields),
    latest: (ownerId, status) => [...orders.values()].reverse().find(order => order.ownerId === ownerId && order.status === status) ?? null,
    order: id => orders.get(id),
    setClock: timestamp => { clockOffset = timestamp - Date.now(); },
    admin: {
      months: { current: adminMonth, previous: previousAdminMonth, negative: negativeAdminMonth },
      dayKey: adminDayKey,
      statements: adminStatements,
      order: id => adminOrders.get(id),
      abuseRow: id => adminAbuse.get(id),
      failOnce: adminFailOnce,
    },
  };
}
