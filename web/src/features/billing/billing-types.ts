import { formatCredits, parseUnsignedDecimal } from "./billing-precision.ts";

export type BillingOwner =
  | { ownerKind: "USER"; ownerId?: string }
  | { ownerKind: "TENANT"; ownerId: string };

export type BillingProduct = "WORK";
export type BillingInterval = "MONTH" | "YEAR";

export interface BillingSubject {
  product: BillingProduct;
  ownerKind: BillingOwner["ownerKind"];
  ownerId: string;
}

export interface BillingEntitlements {
  syncEnabled: boolean;
  storageLimitBytes: string;
  historyRetentionDays: string;
  seatLimit: string | null;
}

export interface BillingPlan {
  tierRank: number;
  planId: string;
  planVersion: number;
  product: BillingProduct;
  ownerKind: BillingOwner["ownerKind"];
  name: string;
  currency: string;
  monthlyPriceMinor: string;
  yearlyPriceMinor: string;
  monthlyCredits: string;
  entitlements: BillingEntitlements;
}

export interface CreateBillingOrder {
  cloudHistoryDisclosureAccepted?: true;
  planId: string;
  interval: BillingInterval;
  billingTimeZone?: string;
}

export interface BillingOrderPeriod {
  orderId: string;
  startsAt: number;
  endsAt: number;
  revokedAt: number | null;
}

export interface BillingOrder extends BillingSubject {
  id: string;
  actorUserId: string;
  planId: string;
  planVersion: number;
  interval: BillingInterval;
  currency: string;
  amountMinor: string;
  monthlyCredits: string;
  billingTimeZone: string;
  status: "PENDING_PAYMENT" | "EXPIRED" | "PAID" | "REFUNDED";
  createdAt: number;
  paymentExpiresAt: number;
  paidAt: number | null;
  refundedAt: number | null;
  servicePeriod: BillingOrderPeriod | null;
  refundable: boolean;
}

export interface BillingSubscriptionPeriod {
  tierRank: number;
  orderId?: string;
  startsAt: number;
  endsAt: number;
  planId: string;
  planVersion: number;
  planName: string;
  interval: BillingInterval;
  monthlyCredits: string;
  entitlements: BillingEntitlements;
}

export interface BillingSubscription extends BillingSubject {
  billingTimeZone: string | null;
  currentPeriod: BillingSubscriptionPeriod | null;
  futurePeriod: BillingSubscriptionPeriod | null;
  paidThroughAt: number | null;
}

export interface BillingBalance extends BillingSubject {
  available: string;
  granted?: string;
  reserved?: string;
  consumed?: string;
  currentCreditPeriod: { startsAt: number; expiresAt: number } | null;
}

export interface BillingLedgerEntry {
  usage?: import("./usage.ts").CallUsage;
  id: string;
  kind: "GRANT" | "HOLD" | "SETTLE" | "RELEASE" | "CONSUME" | "EXPIRE" | "REVOKE";
  creditPeriodId: string;
  holdId: string | null;
  deltaGranted: string;
  deltaAvailable: string;
  deltaReserved: string;
  deltaConsumed: string;
  deltaExpired: string;
  referenceId: string | null;
  actorUserId: string | null;
  callingService: string;
  requestId: string;
  occurredAt: number;
  createdAt: number;
}

export interface BillingPage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface BillingEntitlement {
  active: boolean;
  planId: string | null;
  planVersion: number | null;
  endsAt: number | null;
  seatAssigned: boolean;
  entitlements: BillingEntitlements | null;
}

export interface BillingSeat {
  seatId: string;
  userId: string;
  assignedBy: string;
  assignedAt: number;
  version: number;
}

export interface BillingSeatsSummary extends BillingSubject {
  subscriptionActive: boolean;
  seatLimit: string | null;
  usedSeats: number;
  mySeatAssigned: boolean;
  items: BillingSeat[];
}

export type BillingReply<T> =
  | { data: T; requestId: string }
  | { error: { code: string; message: string }; requestId: string };

export function purchaseKind(current: Pick<BillingSubscriptionPeriod, "tierRank" | "planId"> | null, plan: Pick<BillingPlan, "tierRank" | "planId">) {
  if (!Number.isSafeInteger(plan.tierRank) || plan.tierRank < 1) return null;
  if (!current) return "start";
  if (!Number.isSafeInteger(current.tierRank) || current.tierRank < 1 || plan.tierRank < current.tierRank) return null;
  if (plan.tierRank === current.tierRank) return plan.planId === current.planId ? "renew" : null;
  return "upgrade";
}

// Count whole calendar months backwards from expiry, clamping month ends.
export function remainingService(endsAt: number, now: number, interval: BillingInterval, zone: string) {
  if (now >= endsAt) return "已到期";
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23",
  });
  function civilTime(timestamp: number) {
    const fields = Object.fromEntries(formatter.formatToParts(timestamp).map(part => [part.type, Number(part.value)]));
    return new Date(Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second));
  }
  const start = civilTime(now);
  const end = civilTime(endsAt);
  let months = 0;
  let boundary = end;
  if (interval === "YEAR") {
    for (let count = 1; count <= 12; count++) {
      const candidate = new Date(end);
      candidate.setUTCMonth(end.getUTCMonth() - count + 1, 0);
      candidate.setUTCDate(Math.min(end.getUTCDate(), candidate.getUTCDate()));
      if (candidate < start) break;
      months = count;
      boundary = candidate;
    }
  }
  const days = Math.max(0, Math.floor((boundary.getTime() - start.getTime()) / 86400000));
  const tail = days === 0 && boundary > start ? "不足 1 天" : `${days} 天`;
  return interval === "YEAR" ? `${months} 个月 ${tail}` : tail;
}

// Purchase disclosures preserve every nonzero credit digit (10^-8 units).
export function disclosureCredits(value: string) {
  const units = parseUnsignedDecimal(value);
  if (units === null) return "—";
  if (units % 1_000_000n === 0n) return formatCredits(units);
  const fraction = (units % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return (units / 100_000_000n).toLocaleString("zh-CN") + "." + fraction;
}
