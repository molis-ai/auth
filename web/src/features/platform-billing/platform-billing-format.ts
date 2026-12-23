// Exact decimal-string display helpers for platform billing administration.
// Amounts stay in BigInt; no monetary or token value passes through Number.

export type DecimalString = string;

const MAX_INT64 = 9_223_372_036_854_775_807n;
const MIN_INT64 = -9_223_372_036_854_775_808n;
const UNSIGNED_DECIMAL = /^(?:0|[1-9][0-9]*)$/;
const SIGNED_DECIMAL = /^(?:0|[1-9][0-9]*|-[1-9][0-9]*)$/;
const MONTH_PATTERN = /^([0-9]{4})-(0[1-9]|1[0-2])$/;
const CREDIT_UNITS_PER_CENT = 1_000_000n;
const CNY = { symbol: "¥", digits: 2, decimal: "." };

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

function groupDigits(value: bigint): string {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function moneyMeta(currency: string): { symbol: string; digits: number; decimal: string } | null {
  if (currency === "CNY") return CNY;
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return null;
  try {
    const format = new Intl.NumberFormat("zh-CN", { style: "currency", currency });
    const parts = format.formatToParts(0);
    return {
      symbol: parts.find(part => part.type === "currency")?.value ?? currency,
      digits: format.resolvedOptions().maximumFractionDigits ?? 2,
      decimal: parts.find(part => part.type === "decimal")?.value ?? ".",
    };
  } catch {
    return null;
  }
}

function formatMinorAmount(minor: bigint, meta: { symbol: string; digits: number; decimal: string }): string {
  const negative = minor < 0n;
  const magnitude = negative ? -minor : minor;
  const divisor = 10n ** BigInt(meta.digits);
  const whole = magnitude / divisor;
  const fraction = meta.digits ? (magnitude % divisor).toString().padStart(meta.digits, "0") : "";
  return `${negative ? "-" : ""}${meta.symbol}${groupDigits(whole)}${meta.digits ? meta.decimal + fraction : ""}`;
}

/** Formats an unsigned minor-unit currency amount, e.g. 67600 CNY -> ¥676.00. */
export function formatMoneyMinor(value: unknown, currency = "CNY"): string {
  const minor = typeof value === "bigint"
    ? (value >= 0n && value <= MAX_INT64 ? value : null)
    : parseUnsignedDecimal(value);
  const meta = moneyMeta(currency);
  if (minor === null || !meta) return "—";
  return formatMinorAmount(minor, meta);
}

/** Formats a signed minor-unit amount; negative values keep their sign and zero stays unsigned. */
export function formatSignedMoneyMinor(value: unknown, currency = "CNY"): string {
  const minor = typeof value === "bigint"
    ? (value >= MIN_INT64 && value <= MAX_INT64 ? value : null)
    : parseSignedDecimal(value);
  const meta = moneyMeta(currency);
  if (minor === null || !meta) return "—";
  return formatMinorAmount(minor, meta);
}

/** Formats micro-CNY (10^-6 yuan) rounded half-up to two decimal yuan. */
export function formatMicroCny(value: unknown): string {
  const micro = parseUnsignedDecimal(value);
  if (micro === null) return "—";
  // 1 CNY minor (fen) = 10,000 micro-CNY. Round half up.
  const minor = (micro + 5_000n) / 10_000n;
  return formatMoneyMinor(minor, "CNY");
}

/** Formats signed micro-CNY rounded half-up to two decimal yuan, keeping negative signs exact. */
export function formatSignedMicroCny(value: unknown): string {
  const micro = typeof value === "bigint"
    ? (value >= MIN_INT64 && value <= MAX_INT64 ? value : null)
    : parseSignedDecimal(value);
  if (micro === null) return "—";
  const negative = micro < 0n;
  const magnitude = negative ? -micro : micro;
  const minor = (magnitude + 5_000n) / 10_000n;
  return formatSignedMoneyMinor(negative ? -minor : minor, "CNY");
}

/** Original statement currency annotations accept the same 1-8 ASCII label grammar as Billing. */
export function statementCurrencyMark(currency: unknown): string {
  if (typeof currency !== "string") return "";
  const trimmed = currency.trim();
  return /^[A-Z0-9]{1,8}$/.test(trimmed) ? `原币 ${trimmed}` : "";
}

/** Statement amounts are always CNY minor units; the original currency is a separate label. */
export function statementCostDisplay(
  minor: unknown,
  currency: unknown,
): { amount: string; currencyMark: string } {
  return {
    amount: formatMoneyMinor(minor, "CNY"),
    currencyMark: statementCurrencyMark(currency),
  };
}

export type OverviewCostState = "EMPTY" | "STATEMENT" | "ESTIMATED_ROLLUP";

/** Keeps an empty month distinct from statement and estimated cost sources. */
export function overviewCostState(overview: { hasData: boolean; costSource: string }): OverviewCostState {
  if (!overview.hasData) return "EMPTY";
  return overview.costSource === "STATEMENT" ? "STATEMENT" : "ESTIMATED_ROLLUP";
}

export function overviewCostStateLabel(state: OverviewCostState): string {
  return state === "EMPTY" ? "无账务数据" : state === "STATEMENT" ? "月账单" : "暂估";
}

function formatTwoDecimalCredits(units: bigint, signed: boolean): string {
  const negative = units < 0n;
  const magnitude = negative ? -units : units;
  let centi = magnitude / CREDIT_UNITS_PER_CENT;
  if ((magnitude % CREDIT_UNITS_PER_CENT) * 2n >= CREDIT_UNITS_PER_CENT) centi += 1n;
  const whole = centi / 100n;
  const fraction = (centi % 100n).toString().padStart(2, "0");
  const sign = centi === 0n ? "" : negative ? "-" : signed ? "+" : "";
  return `${sign}${groupDigits(whole)}.${fraction}`;
}

/** Formats credit units (1 credit = 10^8 units) to two decimals. */
export function formatCreditsFromUnits(value: unknown): string {
  if (typeof value === "bigint") return formatTwoDecimalCredits(value, false);
  const parsed = parseUnsignedDecimal(value);
  return parsed === null ? "—" : formatTwoDecimalCredits(parsed, false);
}

export function formatSignedCreditsFromUnits(value: unknown): string {
  if (typeof value === "bigint") return formatTwoDecimalCredits(value, true);
  const parsed = parseSignedDecimal(value);
  return parsed === null ? "—" : formatTwoDecimalCredits(parsed, true);
}

export function formatTokens(value: unknown): string {
  const parsed = parseUnsignedDecimal(value);
  return parsed === null ? "—" : groupDigits(parsed);
}

export function formatSignedTokens(value: unknown): string {
  const parsed = parseSignedDecimal(value);
  if (parsed === null) return "—";
  if (parsed === 0n) return "0";
  return `${parsed > 0n ? "+" : "-"}${groupDigits(parsed < 0n ? -parsed : parsed)}`;
}

export function formatBpsPercent(bps: number | null | undefined): string {
  if (typeof bps !== "number" || !Number.isFinite(bps)) return "不可计算";
  const rounded = Math.trunc(bps);
  const negative = rounded < 0;
  const magnitude = Math.abs(rounded);
  const whole = Math.floor(magnitude / 100);
  const fraction = String(magnitude % 100).padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${fraction}%`;
}

export function formatMultiplier(multiplier: string | null | undefined, markupBps?: number): string {
  if (typeof multiplier === "string" && /^(?:0|[1-9][0-9]*)\.[0-9]{2}$/.test(multiplier)) return multiplier;
  if (typeof markupBps === "number" && Number.isFinite(markupBps)) {
    const rounded = Math.trunc(markupBps);
    const negative = rounded < 0;
    const magnitude = Math.abs(rounded);
    const whole = Math.floor(magnitude / 10_000);
    const fraction = String(Math.floor((magnitude % 10_000) / 100)).padStart(2, "0");
    return `${negative ? "-" : ""}${whole}.${fraction}`;
  }
  return "—";
}

export function budgetDirection(diff: unknown): "OVER" | "UNDER" | "EVEN" | "INVALID" {
  const parsed = parseSignedDecimal(diff);
  if (parsed === null) return "INVALID";
  return parsed > 0n ? "OVER" : parsed < 0n ? "UNDER" : "EVEN";
}

/** Share of a part within a total, expressed as a 0..100 number with one decimal. */
export function sharePercent(part: unknown, total: unknown): number {
  const value = typeof part === "bigint" ? part : parseUnsignedDecimal(part);
  const whole = typeof total === "bigint" ? total : parseUnsignedDecimal(total);
  if (value === null || whole === null || value <= 0n || whole <= 0n) return 0;
  if (value >= whole) return 100;
  const tenths = (value * 1_000n) / whole;
  return Number(tenths) / 10;
}

export function isValidMonth(month: unknown): month is string {
  if (typeof month !== "string") return false;
  const match = MONTH_PATTERN.exec(month);
  return Boolean(match && match[1] !== "0000");
}

export function shiftMonth(month: string, delta: number): string {
  if (!isValidMonth(month) || !Number.isInteger(delta)) return month;
  const year = Number(month.slice(0, 4));
  const monthIndex = Number(month.slice(5, 7)) - 1;
  const total = year * 12 + monthIndex + delta;
  const nextYear = Math.floor(total / 12);
  const nextMonth = total - nextYear * 12 + 1;
  if (nextYear < 1 || nextYear > 9999) return month;
  return `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}`;
}

export function formatMonthLabel(month: string): string {
  if (!isValidMonth(month)) return month;
  return `${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月`;
}

function shanghaiParts(date: Date): Record<string, string> {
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
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return parts;
}

export function currentShanghaiMonth(now: Date = new Date()): string {
  const parts = shanghaiParts(now);
  return `${parts.year}-${parts.month}`;
}

export function currentShanghaiDayKey(now: Date = new Date()): string {
  const parts = shanghaiParts(now);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Formats epoch milliseconds in Asia/Shanghai as YYYY-MM-DD HH:mm:ss. */
export function formatTimestamp(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = shanghaiParts(date);
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export function formatDate(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = shanghaiParts(date);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function intervalLabel(interval: string): string {
  return interval === "YEAR" ? "年付" : interval === "MONTH" ? "月付" : interval;
}

export function orderStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    PENDING_PAYMENT: "待支付",
    PAID: "已支付",
    REFUNDED: "已退款",
    EXPIRED: "已过期",
  };
  return labels[status] ?? status;
}

export function costSourceLabel(source: string): string {
  return source === "STATEMENT" ? "月账单" : source === "ESTIMATED_ROLLUP" ? "暂估" : source;
}

export function usageSourceLabel(source: string): string {
  const labels: Record<string, string> = {
    OFFICIAL: "官方回执",
    PARTIAL_OFFICIAL: "部分官方",
    FALLBACK_ESTIMATE: "断流估算",
    ZERO: "零费",
  };
  return labels[source] ?? source;
}

export function attributionLabel(attribution: string): string {
  const labels: Record<string, string> = {
    USER: "用户调用",
    PLATFORM_FAULT: "平台故障",
    HOLD_OVERRUN: "超冻差额",
    ZERO_COST: "零费",
  };
  return labels[attribution] ?? attribution;
}

export function abuseStatusLabel(status: string): string {
  return status === "LIMITED" ? "受限" : status === "NORMAL" ? "正常" : status;
}

export function abusePolicyLabel(policy: string): string {
  return policy === "FORCE_NON_STREAM_AND_CAP_INPUT" ? "强制非流式并限制输入" : policy === "NORMAL" ? "正常" : policy;
}

export function abuseTriggerLabel(reason: string | null): string {
  if (!reason) return "—";
  const labels: Record<string, string> = {
    CONSECUTIVE_ABORTS: "连续断流",
    DAILY_RISK: "当日风险",
  };
  return labels[reason] ?? reason;
}

export function dispositionLabel(disposition: string): string {
  return disposition === "REFUNDED" ? "已退款" : disposition === "AUDIT_ONLY" ? "仅记审计" : disposition;
}

export function eventKindLabel(kind: string): string {
  const labels: Record<string, string> = {
    PAYMENT: "支付",
    REFUND: "退款",
  };
  return labels[kind] ?? kind;
}

export function budgetDirectionLabel(direction: ReturnType<typeof budgetDirection>): string {
  return direction === "OVER" ? "超出预算" : direction === "UNDER" ? "低于预算" : direction === "EVEN" ? "与预算一致" : "—";
}

export function ownerSubjectLabel(kind: string, id: string): string {
  return `${kind === "TENANT" ? "团队" : kind === "USER" ? "个人" : kind} · ${id}`;
}
