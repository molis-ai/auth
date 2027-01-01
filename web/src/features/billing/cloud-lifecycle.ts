import { formatBytes } from "./billing-entitlements.ts";
import { parseUnsignedDecimal } from "./billing-precision.ts";
import type { BillingEntitlements, BillingSeatsSummary } from "./billing-types.ts";

export interface CloudLifecycle {
  state: "active" | "read-only" | "cleanup-due" | "cleared" | "none";
  usedBytes: number;
  expiresAt: number | null;
  cleanupAt: number | null;
  notice: "expiring" | "expired" | "cleanup" | null;
  noticeId: string | null;
  acknowledged: boolean;
}

export function noticeText(cloud: CloudLifecycle, date: (at: number) => string) {
  const valid = (n: number | null): n is number => n !== null && Number.isSafeInteger(n) && n > 0 && n <= 8_640_000_000_000_000;
  if (!valid(cloud.expiresAt) || !valid(cloud.cleanupAt) || cloud.cleanupAt <= cloud.expiresAt) return "";
  if (cloud.notice === "expiring")
    return `订阅将于 ${date(cloud.expiresAt)} 到期。若没有下期服务，云空间将转为只读，计划于 ${date(cloud.cleanupAt)} 清理。请及时续订或下载所需文件。`;
  if (cloud.notice === "expired" || cloud.notice === "cleanup")
    return `订阅已于 ${date(cloud.expiresAt)} 到期。云空间只读，若未恢复订阅，计划于 ${date(cloud.cleanupAt)} 清理云端文件和历史版本。请及时下载，本地原件不受影响。`;
  return "";
}

export function purchaseImpact(rights: BillingEntitlements, used: number | undefined,
  teamId: string | undefined, seats: BillingSeatsSummary | undefined, hasCurrent: boolean) {
  const rows: string[] = [];
  let ready = true;
  if (rights?.syncEnabled) {
    const limit = parseUnsignedDecimal(rights.storageLimitBytes);
    const known = used !== undefined && Number.isSafeInteger(used) && used >= 0;
    rows.push(`云空间已用 ${known ? formatBytes(used) : "待核实"}，所选套餐上限 ${formatBytes(limit)}。`);
    if (!known || limit === null) {
      ready = hasCurrent;
      rows.push("暂时无法核实容量，请刷新账单后重试。");
    } else if (BigInt(used) >= limit) {
      rows.push(`${BigInt(used) === limit ? "容量已满" : "用量超出新上限"}。现有文件仍可下载，下载不释放容量。请清理云端内容，腾出空间后即可继续上传。其他权益按新套餐生效。`);
    }
    rows.push("云端历史版本仅在云空间存续期间保留。订阅到期连续 90 天未恢复，清理云空间时将一并清理历史版本。本地原件不受影响。");
  }
  if (teamId && !hasCurrent) {
    const limit = parseUnsignedDecimal(rights?.seatLimit);
    if (!seats || seats.ownerKind !== "TENANT" || seats.ownerId !== teamId || seats.product !== "WORK" ||
        seats.subscriptionActive !== false || !Number.isSafeInteger(seats.usedSeats) || seats.usedSeats < 0 || limit === null) {
      rows.push("暂时无法核实已分配席位与套餐上限，请刷新账单后重试。");
      ready = false;
    } else if (BigInt(seats.usedSeats) > limit) {
      rows.push(`已分配 ${seats.usedSeats} 席，超过新上限 ${limit} 席。付款成功且套餐生效时，将清空全部旧席位分配（0 / ${limit}），购买人也不预留席位。成员和角色保留，请由管理员重新分配。`);
    } else {
      rows.push(`已分配 ${seats.usedSeats} / ${limit} 席，新套餐生效时保留现有席位分配。达到上限后，请先回收席位再新增分配。`);
    }
  }
  return { rows, ready };
}
