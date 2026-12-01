import type { BillingEntitlements } from "./billing-types.ts";

const sizeFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });

export function formatBytes(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return `${sizeFormat.format(bytes)} ${units[index]}`;
}

export function entitlementSummary(entitlements: BillingEntitlements | undefined): string {
  if (!entitlements) return "";
  const resources = entitlements.syncEnabled
    ? [`云同步 ${formatBytes(entitlements.storageLimitBytes)}`, `${entitlements.historyRetentionDays} 天版本历史`]
    : ["云同步未启用"];
  if (entitlements.seatLimit !== null) resources.push(`${entitlements.seatLimit} 个席位`);
  return resources.join(" · ");
}
