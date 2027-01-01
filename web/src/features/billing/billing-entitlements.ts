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

export function syncFeatures(
  entitlements: BillingEntitlements,
  ownerKind: string,
  source: "catalog" | "period",
): string[] {
  if (!entitlements.syncEnabled) return ["云同步未启用"];
  const features = [`云同步 ${formatBytes(entitlements.storageLimitBytes)}`];
  const days = parseUnsignedDecimal(entitlements.historyRetentionDays);
  // The entitlement is a day count. Personal drafts also need an exact Date deadline.
  if (days === null || days === 0n || days > BigInt(Number.MAX_SAFE_INTEGER)) return features;
  if (ownerKind === "USER") {
    if (days * 86_400_000n > 8_640_000_000_000_000n - BigInt(Date.now())) return features;
    features.push(
      `个人空间 Pages 文档和 PPT 演示稿的编辑历史保留 ${days} 天`,
      "连续编辑可能合并为一条历史记录，历史稿占用云空间",
      "用户固定版本不受该期限限制",
    );
  } else if (ownerKind === "TENANT" && source === "period") {
    features.push(`已购套餐约定保留 ${days} 天版本历史，团队通用文档编辑历史尚未开放`);
  }
  return features;
}

export function entitlementSummary(
  entitlements: BillingEntitlements | undefined,
  ownerKind: string,
): string {
  if (!entitlements) return "";
  const resources = syncFeatures(entitlements, ownerKind, "period");
  if (entitlements.seatLimit !== null) resources.push(`${entitlements.seatLimit} 个席位`);
  return resources.join(" · ");
}
