export interface AuditChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface AuditEvent {
  auditEventId: string;
  actorUserId: string;
  actorDisplayName?: string | null;
  operation: string;
  target: {
    kind: string;
    id: string;
  };
  tenantId: string | null;
  tenantName?: string | null;
  occurredAt: string;
  result: string;
  changes: AuditChange[] | null;
  reason?: string | null;
  requestId?: string;
}

export type AuditCategory = "all" | "account" | "tenant" | "app";
export type ResolvedAuditCategory = Exclude<AuditCategory, "all">;

export function platformAuditPath(options: {
  category?: AuditCategory;
  result?: "ALL" | "SUCCEEDED" | "DENIED";
  tenantId?: string | null;
  q?: string;
  limit?: number;
} = {}): string {
  const query = new URLSearchParams();
  if (options.category && options.category !== "all") query.set("category", options.category);
  if (options.result && options.result !== "ALL") query.set("result", options.result);
  if (options.tenantId) query.set("tenantId", options.tenantId);
  const keyword = options.q?.trim();
  if (keyword) query.set("q", keyword);
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  const suffix = query.toString();
  return suffix ? `/platform/audit-events?${suffix}` : "/platform/audit-events";
}

export interface AuditOperationMeta {
  label: string;
  category: ResolvedAuditCategory;
}

const OPERATION_META: Record<string, AuditOperationMeta> = {
  "tenant.create": { label: "平台创建团队", category: "tenant" },
  "tenant.self-create": { label: "自助创建团队", category: "tenant" },
  "tenant.update": { label: "更新团队信息", category: "tenant" },
  "tenant.disable": { label: "停用团队", category: "tenant" },
  "tenant.platform-transfer-owner": { label: "强制移交所有权", category: "tenant" },
  "tenant.enable": { label: "恢复启用团队", category: "tenant" },
  "member.role": { label: "变更成员角色", category: "tenant" },
  "member.remove": { label: "移除团队成员", category: "tenant" },
  "member.leave": { label: "成员退出团队", category: "tenant" },
  "invitation.create": { label: "发送成员邀请", category: "tenant" },
  "invitation.accept": { label: "接受团队邀请", category: "tenant" },
  "invitation.decline": { label: "拒绝团队邀请", category: "tenant" },
  "invitation.revoke": { label: "撤销团队邀请", category: "tenant" },
  "transfer.create": { label: "发起所有权移交", category: "tenant" },
  "transfer.initiate": { label: "发起所有权移交", category: "tenant" },
  "transfer.accept": { label: "确认所有权移交", category: "tenant" },
  "transfer.cancel": { label: "取消所有权移交", category: "tenant" },
  "user.status": { label: "变更用户状态", category: "account" },
  "user.email": { label: "修改用户邮箱", category: "account" },
  "permission.set": { label: "更新平台权限", category: "account" },
  "role_policy.update": { label: "更新角色权限配置", category: "app" },
  "application.create": { label: "创建应用", category: "app" },
  "application.update": { label: "更新应用配置", category: "app" },
  "client.create": { label: "签发客户端", category: "app" },
  "client.update": { label: "更新客户端配置", category: "app" },
  "client.secret-rotate": { label: "轮换客户端密钥", category: "app" },
  "client.revoke": { label: "吊销客户端", category: "app" },
};

export function auditOperationMeta(operation: string): AuditOperationMeta {
  const exact = OPERATION_META[operation];
  if (exact) return exact;
  if (/^(tenant|member|invitation|transfer)\./.test(operation)) {
    return { label: operation, category: "tenant" };
  }
  if (/^(application|client)\./.test(operation)) {
    return { label: operation, category: "app" };
  }
  return { label: operation, category: "account" };
}

export function auditActorLabel(event: Pick<AuditEvent, "actorDisplayName" | "actorUserId">): string {
  return event.actorDisplayName ?? event.actorUserId;
}

export function formatAuditTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatRelativeAuditTime(iso: string, nowMs = Date.now()): string {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return "";
  const diffMs = nowMs - time;
  if (diffMs < 0) return formatAuditTimestamp(iso).slice(0, 10);
  if (diffMs < 60_000) return "刚刚";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小时前`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days} 天前`;
  return formatAuditTimestamp(iso).slice(0, 10);
}

export function formatDiffValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

const targetKindLabels = new Map([
  ["ROLE_POLICY", "角色权限"], ["USER", "用户"], ["TENANT", "团队"], ["APPLICATION", "应用"], ["CLIENT", "客户端"],
  ["MEMBERSHIP", "成员"], ["INVITATION", "邀请"], ["TRANSFER", "移交"], ["PERMISSION", "权限"],
  ["SUBSCRIPTION", "订阅"], ["SEAT", "席位"], ["CATALOG", "套餐"], ["ORDER", "订单"],
]);
export function targetKindLabel(kind: string): string {
  return targetKindLabels.get(kind.toUpperCase()) ?? "其他目标";
}

export function targetKindTone(kind: string): "tenant" | "app" | "user" | "billing" | "neutral" {
  const normalized = String(kind ?? "").toUpperCase();
  if (normalized === "TENANT" || normalized === "MEMBERSHIP" || normalized === "INVITATION" || normalized === "TRANSFER") {
    return "tenant";
  }
  if (normalized === "APPLICATION" || normalized === "CLIENT" || normalized === "ROLE_POLICY") return "app";
  if (normalized === "USER" || normalized === "PERMISSION") return "user";
  if (normalized === "SUBSCRIPTION" || normalized === "SEAT" || normalized === "CATALOG") return "billing";
  return "neutral";
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  return false;
}

export function createAuditRowFormatter() {
  function format(event: AuditEvent) {
    return { event, timestamp: formatAuditTimestamp(event.occurredAt), relative: formatRelativeAuditTime(event.occurredAt),
      operationMeta: auditOperationMeta(event.operation), actorLabel: auditActorLabel(event), targetTone: targetKindTone(event.target.kind) };
  }
  const cache = new WeakMap<AuditEvent, ReturnType<typeof format>>();
  return (event: AuditEvent) => {
    const existing = cache.get(event);
    if (existing) return existing;
    const row = format(event);
    cache.set(event, row);
    return row;
  };
}

const auditFields: Record<string, string> = {
  status: "状态", name: "名称", email: "邮箱", ownerUserId: "所有者", role: "团队角色",
  capability: "权限", enabled: "启用状态", userId: "用户", applicationId: "应用",
  clientId: "客户端", allowedOrigins: "允许来源", redirectAllowlist: "回调地址", reason: "操作原因",
  version: "版本", displayName: "昵称", policyVersion: "配置版本", environmentId: "环境",
};
export function auditFieldLabel(field: string) { return auditFields[field] ?? "其他设置"; }
export function auditValueLabel(field: string, value: unknown) {
  if (field === "status" && value === "ACTIVE") return "正常";
  if (field === "status" && value === "DISABLED") return "已停用";
  return formatDiffValue(value);
}
