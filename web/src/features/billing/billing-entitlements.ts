import { parseUnsignedDecimal } from "./billing-precision.ts";
import type { BillingEntitlements } from "./billing-types.ts";

const units = ["B", "KiB", "MiB", "GiB", "TiB"];
const grouping = new Intl.NumberFormat("zh-CN");

function byteValue(value: unknown) {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  return parseUnsignedDecimal(value);
}

export function formatBytes(value: unknown): string {
  let bytes = byteValue(value);
  if (bytes === null) return "—";
  let index = 0;
  let divisor = 1n;
  while (index < units.length - 1 && bytes >= divisor * 1024n) {
    divisor *= 1024n;
    index++;
  }
  const tenths = (bytes * 10n + divisor / 2n) / divisor;
  const whole = tenths / 10n;
  const fraction = tenths % 10n;
  return `${grouping.format(whole)}${fraction === 0n ? "" : "." + fraction} ${units[index]}`;
}

export function entitlementSummary(entitlements: BillingEntitlements | undefined): string {
  if (!entitlements) return "";
  const resources = entitlements.syncEnabled
    ? [`云同步 ${formatBytes(entitlements.storageLimitBytes)}`, `${entitlements.historyRetentionDays} 天版本历史`]
    : ["云同步未启用"];
  if (entitlements.seatLimit !== null) resources.push(`${entitlements.seatLimit} 个席位`);
  return resources.join(" · ");
}
