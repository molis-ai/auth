// Exact decimal-string credit and minor-currency display helpers.
// Billing DTOs carry decimal strings; arithmetic stays in BigInt and never passes through Number.

export type DecimalString = string;

const MAX_INT64 = 9_223_372_036_854_775_807n;
const MIN_INT64 = -9_223_372_036_854_775_808n;
const CREDIT_UNITS_PER_CENT = 1_000_000n;
const UNSIGNED_DECIMAL = /^(?:0|[1-9][0-9]*)$/;
const SIGNED_DECIMAL = /^(?:0|[1-9][0-9]*|-[1-9][0-9]*)$/;
const grouping = new Intl.NumberFormat("zh-CN");
const currencies = new Map<string, { symbol: string; digits: number; decimal: string }>();

export function parseUnsignedDecimal(value: unknown): bigint | null {
  if (typeof value !== "string" || !UNSIGNED_DECIMAL.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= MAX_INT64 ? parsed : null;
}

export function parseSignedDecimal(value: unknown): bigint | null {
  if (typeof value !== "string" || !SIGNED_DECIMAL.test(value)) return null;
  const parsed = BigInt(value);
  return parsed >= MIN_INT64 && parsed <= MAX_INT64 ? parsed : null;
}

export function isUnsignedDecimal(value: unknown): value is DecimalString {
  return parseUnsignedDecimal(value) !== null;
}

function formatTwoDecimalCredits(units: bigint, signed: boolean): string {
  const negative = units < 0n;
  const magnitude = negative ? -units : units;
  let centi = magnitude / CREDIT_UNITS_PER_CENT;
  if ((magnitude % CREDIT_UNITS_PER_CENT) * 2n >= CREDIT_UNITS_PER_CENT) centi += 1n;
  const whole = centi / 100n;
  const fraction = (centi % 100n).toString().padStart(2, "0");
  const sign = centi === 0n ? "" : negative ? "-" : signed ? "+" : "";
  return `${sign}${grouping.format(whole)}.${fraction}`;
}

export function formatCredits(value: unknown): string {
  if (typeof value === "bigint") return formatTwoDecimalCredits(value, false);
  const parsed = parseUnsignedDecimal(value);
  return parsed === null ? "—" : formatTwoDecimalCredits(parsed, false);
}

export function formatSignedCredits(value: unknown): string {
  if (typeof value === "bigint") return formatTwoDecimalCredits(value, true);
  const parsed = parseSignedDecimal(value);
  return parsed === null ? "—" : formatTwoDecimalCredits(parsed, true);
}

export function creditPercent(available: bigint, granted: bigint): number {
  if (available <= 0n || granted <= 0n) return 0;
  const percent = (available * 200n + granted) / (granted * 2n);
  return percent >= 100n ? 100 : Number(percent);
}

function currencyMeta(currency: string) {
  let meta = currencies.get(currency);
  if (!meta) {
    const format = new Intl.NumberFormat("zh-CN", { style: "currency", currency });
    const parts = format.formatToParts(0);
    meta = {
      symbol: parts.find(part => part.type === "currency")?.value ?? currency,
      digits: format.resolvedOptions().maximumFractionDigits ?? 2,
      decimal: parts.find(part => part.type === "decimal")?.value ?? ".",
    };
    currencies.set(currency, meta);
  }
  return meta;
}

export function formatMoney(value: unknown, currency: string): string {
  const minor = typeof value === "bigint" ? value : parseUnsignedDecimal(value);
  if (minor === null || minor < 0n || typeof currency !== "string" || !currency) return "—";
  let meta: ReturnType<typeof currencyMeta>;
  try {
    meta = currencyMeta(currency);
  } catch {
    return "—";
  }
  const divisor = 10n ** BigInt(meta.digits);
  const whole = minor / divisor;
  const fraction = meta.digits ? (minor % divisor).toString().padStart(meta.digits, "0") : "";
  return `${meta.symbol}${grouping.format(whole)}${meta.digits ? meta.decimal + fraction : ""}`;
}

export function divideMinorRounded(value: unknown, divisor: number): bigint | null {
  const minor = typeof value === "bigint" ? value : parseUnsignedDecimal(value);
  if (minor === null || minor < 0n || !Number.isInteger(divisor) || divisor <= 0) return null;
  const by = BigInt(divisor);
  return (minor * 2n + by) / (by * 2n);
}

export function planSavingsMinor(monthly: unknown, yearly: unknown): bigint | null {
  const monthlyMinor = parseUnsignedDecimal(monthly);
  const yearlyMinor = parseUnsignedDecimal(yearly);
  if (monthlyMinor === null || yearlyMinor === null) return null;
  const savings = monthlyMinor * 12n - yearlyMinor;
  return savings > 0n ? savings : 0n;
}

export interface CreditBalanceLike {
  available?: unknown;
  granted?: unknown;
  reserved?: unknown;
  consumed?: unknown;
  currentCreditPeriod?: unknown;
}

export interface DerivedCredits {
  available: bigint;
  granted: bigint;
  reserved: bigint;
  consumed: bigint;
  percent: number;
}

export function deriveCreditBalances(balance: CreditBalanceLike | null | undefined, fallbackGranted?: unknown): DerivedCredits {
  const available = parseUnsignedDecimal(balance?.available) ?? 0n;
  const reserved = parseUnsignedDecimal(balance?.reserved) ?? 0n;
  const fallback = parseUnsignedDecimal(fallbackGranted);
  const granted = parseUnsignedDecimal(balance?.granted) ??
    (balance?.currentCreditPeriod ? fallback ?? available : 0n);
  const derivedConsumed = granted - available - reserved;
  const consumed = parseUnsignedDecimal(balance?.consumed) ??
    (derivedConsumed > 0n ? derivedConsumed : 0n);
  return { available, granted, reserved, consumed, percent: creditPercent(available, granted) };
}

export interface LedgerDeltaFields {
  kind?: unknown;
  deltaGranted?: unknown;
  deltaAvailable?: unknown;
  deltaReserved?: unknown;
  deltaConsumed?: unknown;
  deltaExpired?: unknown;
}

const ledgerDeltaLabels: ReadonlyArray<readonly [string, keyof LedgerDeltaFields]> = [
  ["发放", "deltaGranted"],
  ["可用", "deltaAvailable"],
  ["预留", "deltaReserved"],
  ["实耗", "deltaConsumed"],
  ["失效", "deltaExpired"],
];

export function formatLedgerChanges(entry: LedgerDeltaFields): string {
  return ledgerDeltaLabels.flatMap(([label, key]) => {
    const value = parseSignedDecimal(entry[key]) ?? 0n;
    return value === 0n ? [] : [`${label} ${formatSignedCredits(value)}`];
  }).join(" · ");
}

export function formatLedgerHeadline(entry: LedgerDeltaFields): { text: string; tone: "pos" | "neg" | "muted" } {
  const available = parseSignedDecimal(entry.deltaAvailable) ?? 0n;
  if (available !== 0n) {
    return {
      text: `${formatSignedCredits(available)} 积分`,
      tone: available > 0n ? "pos" : entry.kind === "EXPIRE" ? "muted" : "neg",
    };
  }
  const consumed = parseSignedDecimal(entry.deltaConsumed) ?? 0n;
  if (consumed !== 0n) return { text: `${formatSignedCredits(-consumed)} 积分`, tone: "neg" };
  const expired = parseSignedDecimal(entry.deltaExpired) ?? 0n;
  if (expired !== 0n) return { text: `${formatSignedCredits(-expired)} 积分`, tone: "muted" };
  return { text: `${formatSignedCredits(0n)} 积分`, tone: "muted" };
}

export type RefundDisplay = "REFUNDABLE" | "ACTIVE_LOCKED" | "NONE";

export interface RefundOrderView {
  status: string;
  refundable: boolean;
  servicePeriod?: { startsAt: number; endsAt: number; revokedAt: number | null } | null;
}

export interface ActivePeriodView {
  startsAt: number;
  endsAt: number;
}

export function refundDisplay(
  order: RefundOrderView | null | undefined,
  now: number,
  activePeriod?: ActivePeriodView | null,
): RefundDisplay {
  if (!order) return "NONE";
  if (order.refundable) return "REFUNDABLE";
  const period = order.servicePeriod;
  if (order.status !== "PAID" || !period || period.revokedAt != null) return "NONE";
  const started = activePeriod
    ? typeof period.startsAt === "number" && period.startsAt <= activePeriod.startsAt
    : typeof period.startsAt === "number" && Number.isFinite(period.startsAt) && period.startsAt <= now;
  return started ? "ACTIVE_LOCKED" : "NONE";
}
