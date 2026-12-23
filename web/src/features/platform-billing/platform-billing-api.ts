// Same-origin admin billing request paths, DTO calls and error mapping.
import { AuthError, type AccountClient } from "../../shared/api/account-client.ts";
import type {
  AbusePage,
  AbuseReleaseState,
  AbuseStatus,
  Attribution,
  BillingOverview,
  CallDetail,
  OrderDetail,
  OrderStatus,
  OwnerKind,
  PricingSource,
  StatementInput,
  StatementSaveResponse,
  UsageSource,
} from "./platform-billing-types.ts";

export const PLATFORM_BILLING_PREFIX = "/platform/billing";

export interface OrderQuery {
  month?: string;
  status?: OrderStatus | "";
  q?: string;
  ownerKind?: OwnerKind | "";
  ownerId?: string;
}

export interface CallQuery {
  month?: string;
  q?: string;
  ownerKind?: OwnerKind | "";
  ownerId?: string;
  actorUserId?: string;
  orderId?: string;
  provider?: string;
  model?: string;
  taskId?: string;
  promptId?: string;
  usageSource?: UsageSource | "";
  attribution?: Attribution | "";
}

export interface AbuseQuery {
  status?: AbuseStatus | "";
  q?: string;
  ownerKind?: OwnerKind | "";
  ownerId?: string;
  actorUserId?: string;
}

/**
 * AccountClient rejects characters outside a strict path grammar. Standard form encoding
 * leaves a few punctuation characters raw, so escape those as well.
 */
export function encodeQueryValue(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*~]/g, character =>
    "%" + character.charCodeAt(0).toString(16).toUpperCase());
}

function withQuery(
  path: string,
  entries: ReadonlyArray<readonly [string, string | number | null | undefined]>,
): string {
  const parts: string[] = [];
  for (const [key, raw] of entries) {
    if (raw === undefined || raw === null) continue;
    const value = String(raw).trim();
    if (!value) continue;
    parts.push(encodeQueryValue(key) + "=" + encodeQueryValue(value));
  }
  return parts.length ? `${path}?${parts.join("&")}` : path;
}

export function overviewPath(month: string): string {
  return withQuery(`${PLATFORM_BILLING_PREFIX}/overview`, [["month", month]]);
}

export function pricingPath(): string {
  return `${PLATFORM_BILLING_PREFIX}/pricing`;
}

export function statementsPath(month: string): string {
  return `${PLATFORM_BILLING_PREFIX}/statements/${encodeQueryValue(month)}`;
}

export function ordersPath(query: OrderQuery = {}): string {
  return withQuery(`${PLATFORM_BILLING_PREFIX}/orders`, [
    ["month", query.month],
    ["status", query.status],
    ["q", query.q],
    ["ownerKind", query.ownerKind],
    ["ownerId", query.ownerId],
  ]);
}

export function orderPath(id: string): string {
  return `${PLATFORM_BILLING_PREFIX}/orders/${encodeQueryValue(id)}`;
}

export function orderRefundPath(id: string): string {
  return `${PLATFORM_BILLING_PREFIX}/orders/${encodeQueryValue(id)}/refund`;
}

export function callsPath(query: CallQuery = {}): string {
  return withQuery(`${PLATFORM_BILLING_PREFIX}/calls`, [
    ["month", query.month],
    ["q", query.q],
    ["ownerKind", query.ownerKind],
    ["ownerId", query.ownerId],
    ["actorUserId", query.actorUserId],
    ["orderId", query.orderId],
    ["provider", query.provider],
    ["model", query.model],
    ["taskId", query.taskId],
    ["promptId", query.promptId],
    ["usageSource", query.usageSource],
    ["attribution", query.attribution],
  ]);
}

export function callPath(attemptId: string): string {
  return `${PLATFORM_BILLING_PREFIX}/calls/${encodeQueryValue(attemptId)}`;
}

export function abusePath(query: AbuseQuery = {}): string {
  return withQuery(`${PLATFORM_BILLING_PREFIX}/abuse`, [
    ["status", query.status],
    ["q", query.q],
    ["ownerKind", query.ownerKind],
    ["ownerId", query.ownerId],
    ["actorUserId", query.actorUserId],
  ]);
}

export function abuseReleasePath(id: string): string {
  return `${PLATFORM_BILLING_PREFIX}/abuse/${encodeQueryValue(id)}/release`;
}

export async function readOverview(
  client: AccountClient,
  month: string,
  signal?: AbortSignal,
): Promise<BillingOverview> {
  return client.request<BillingOverview>(overviewPath(month), undefined, "GET", undefined, signal);
}

export async function readPricing(
  client: AccountClient,
  signal?: AbortSignal,
): Promise<PricingSource> {
  return client.request<PricingSource>(pricingPath(), undefined, "GET", undefined, signal);
}

export async function readOrder(
  client: AccountClient,
  id: string,
  signal?: AbortSignal,
): Promise<OrderDetail> {
  return client.request<OrderDetail>(orderPath(id), undefined, "GET", undefined, signal);
}

export async function readCall(
  client: AccountClient,
  attemptId: string,
  signal?: AbortSignal,
): Promise<CallDetail> {
  return client.request<CallDetail>(callPath(attemptId), undefined, "GET", undefined, signal);
}

export async function readAbusePage(
  client: AccountClient,
  query: AbuseQuery,
  limit: number,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<AbusePage> {
  const base = abusePath(query);
  const suffix = "limit=" + encodeQueryValue(String(limit)) +
    (cursor ? "&cursor=" + encodeQueryValue(cursor) : "");
  const path = base + (base.includes("?") ? "&" : "?") + suffix;
  return client.request<AbusePage>(path, undefined, "GET", undefined, signal);
}

export async function saveStatements(
  client: AccountClient,
  month: string,
  statements: StatementInput[],
  key: string,
  signal?: AbortSignal,
): Promise<StatementSaveResponse> {
  return client.request<StatementSaveResponse>(
    statementsPath(month), { statements }, "PUT", key, signal,
  );
}

export async function refundOrder(
  client: AccountClient,
  id: string,
  key: string,
  signal?: AbortSignal,
): Promise<unknown> {
  return client.request<unknown>(orderRefundPath(id), {}, "POST", key, signal);
}

export async function releaseAbuse(
  client: AccountClient,
  id: string,
  key: string,
  signal?: AbortSignal,
): Promise<AbuseReleaseState> {
  return client.request<AbuseReleaseState>(abuseReleasePath(id), {}, "POST", key, signal);
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

/** Reuses one idempotency key while the retried payload stays identical. */
export class ScopedWriteKey {
  private fingerprint = "";
  private key = "";

  keyFor(payload: unknown): string {
    const next = JSON.stringify(payload);
    if (next !== this.fingerprint || !this.key) {
      this.fingerprint = next;
      this.key = newIdempotencyKey();
    }
    return this.key;
  }

  clear(): void {
    this.fingerprint = "";
    this.key = "";
  }
}

export function isSessionError(error: unknown): boolean {
  if (!(error instanceof AuthError)) return false;
  return error.status === 401 || [
    "SESSION_EXPIRED", "SESSION_REVOKED", "LOGIN_REQUIRED", "UNAUTHENTICATED",
  ].includes(error.code);
}

export function isForbidden(error: unknown): boolean {
  return error instanceof AuthError && (error.status === 403 || error.code === "FORBIDDEN");
}

export function isCancelled(error: unknown): boolean {
  return error instanceof AuthError && error.code === "CANCELLED";
}

const ERROR_MESSAGES: Record<string, string> = {
  BILLING_UNAVAILABLE: "账务服务暂时不可用，请稍后再试。",
  UPSTREAM_UNAVAILABLE: "账务服务暂时不可用，请稍后再试。",
  AUTH_UNAVAILABLE: "账号服务暂时不可用，请稍后再试。",
  FORBIDDEN: "当前账号没有平台管理员权限，无法访问账务与毛利。",
  SESSION_EXPIRED: "登录已过期，请重新登录。",
  SESSION_REVOKED: "登录已失效，请重新登录。",
  LOGIN_REQUIRED: "请先登录。",
  UNAUTHENTICATED: "请先登录。",
  INVALID_REQUEST: "请求参数或填写内容无效，请检查后重试。",
  NOT_FOUND: "记录不存在或已无法访问。",
  ORDER_NOT_REFUNDABLE: "当前订单不可退款：仅未生效的未来订单支持整笔退款。",
  VERSION_CONFLICT: "数据已发生变化，请刷新后重试。",
  IDEMPOTENCY_CONFLICT: "这次操作的状态已变化，请刷新后核对结果。",
  RATE_LIMITED: "操作太频繁，请稍后再试。",
  RESULT_UNKNOWN: "暂时无法确认操作结果，请刷新核对后再决定是否重试。",
  CANCELLED: "操作已取消。",
};

export function platformBillingErrorMessage(
  error: unknown,
  fallback = "操作未完成，请刷新核对当前状态。",
): string {
  if (error instanceof AuthError) return ERROR_MESSAGES[error.code] ?? fallback;
  return fallback;
}
