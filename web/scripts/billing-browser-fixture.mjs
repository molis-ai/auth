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

function addMonths(at, months) {
  const date = new Date(at);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  return date.setUTCDate(Math.min(day, lastDay));
}

export function billingBrowserFixture(verify, shared) {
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

  async function fetch(request) {
    const url = new URL(request.url);
    const { pathname: path, searchParams: query } = url;
    const requestId = request.headers.get("X-Request-Id");
    const authorization = request.headers.get("Authorization");
    if (!requestId || !authorization || request.headers.get("X-Molis-Internal-Secret") !== shared ||
        ["Cookie", "Origin", "X-CSRF-Token"].some(name => request.headers.has(name))) {
      throw Error("Billing fixture received an invalid private request");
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
    const plan = { ...plans[ownerKind], product, ownerKind, currency: "CNY", planVersion: 1 };
    const alternative = { ...plan, planId: plan.planId + "-plus", name: plan.name + "加强版",
      monthlyPriceMinor: plan.monthlyPriceMinor * 2,
      yearlyPriceMinor: plan.yearlyPriceMinor * 2 + (ownerKind === "TENANT" ? plan.monthlyPriceMinor : 0),
      monthlyCredits: ownerKind === "TENANT" ? 5_000_000_000_000 : plan.monthlyCredits,
      entitlements: { ...plan.entitlements, storageLimitBytes: plan.entitlements.storageLimitBytes * 2 },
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
      ...order.servicePeriod, orderId: canManage ? order.id : undefined, planId: order.planId,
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
  };
}
