// DTOs for the ten Auth platform-billing same-origin admin endpoints.
// Monetary and token quantities travel as canonical decimal strings; counts stay numbers.

export type CostSource = "STATEMENT" | "ESTIMATED_ROLLUP";
export type OrderStatus = "PENDING_PAYMENT" | "PAID" | "REFUNDED" | "EXPIRED";
export type UsageSource = "OFFICIAL" | "PARTIAL_OFFICIAL" | "FALLBACK_ESTIMATE" | "ZERO";
export type Attribution = "USER" | "PLATFORM_FAULT" | "HOLD_OVERRUN" | "ZERO_COST";
export type AbuseStatus = "NORMAL" | "LIMITED";
export type AbusePolicy = "NORMAL" | "FORCE_NON_STREAM_AND_CAP_INPUT";
export type Disposition = "REFUNDED" | "AUDIT_ONLY";
export type OwnerKind = "USER" | "TENANT";

export interface OverviewModel {
  model: string;
  callCount: number;
  estimatedInputTokens: string;
  estimatedOutputTokens: string;
  inputHitTokens: string;
  inputMissTokens: string;
  outputTokens: string;
  estimatedTotalTokens: string;
  actualTotalTokens: string;
  budgetTokenDiff: string;
  costMicroCny: string;
  billedUnits: string;
  platformFaultCostMicroCny: string;
  holdOverrunMicroCny: string;
  abortRiskMicroCny: string;
  costSource: CostSource;
  updatedAt: number;
}

export interface OverviewProvider {
  provider: string;
  hasCalls: boolean;
  costSource: CostSource;
  missingStatement: boolean;
  callCount: number;
  estimatedCostMicroCny: string;
  statementCostMinor: string | null;
  statementCostMicroCny: string | null;
  effectiveCostMicroCny: string;
  userCostMicroCny: string;
  platformFaultCostMicroCny: string;
  holdOverrunMicroCny: string;
  abortRiskMicroCny: string;
  estimatedInputTokens: string;
  estimatedOutputTokens: string;
  inputHitTokens: string;
  inputMissTokens: string;
  outputTokens: string;
  estimatedTotalTokens: string;
  actualTotalTokens: string;
  budgetTokenDiff: string;
  billedUnits: string;
  currency: string | null;
  note: string | null;
  updatedBy: string | null;
  updatedAt: number | null;
  models: OverviewModel[];
}

export interface OverviewRevenue {
  grossRevenueMinor: string;
  aiRevenueMinor: string;
  refundMinor: string;
  paymentFeeMinor: string;
  netRevenueMinor: string;
}

export interface OverviewBudgetTokens {
  estimatedTotalTokens: string;
  actualTotalTokens: string;
  diff: string;
  overBudget: boolean;
}

export interface OverviewCostAttribution {
  userCostMicroCny: string;
  platformFaultCostMicroCny: string;
  holdOverrunMicroCny: string;
  abortRiskMicroCny: string;
}

export interface RollupCursor {
  lastSeq: string;
  updatedAt: number;
}

export interface BillingOverview {
  month: string;
  hasData: boolean;
  currency: string;
  targetMarginBps: number;
  pricingVersion: string;
  revenue: OverviewRevenue;
  grossRevenueMinor: string;
  aiRevenueMinor: string;
  refundMinor: string;
  paymentFeeMinor: string;
  netRevenueMinor: string;
  grossMarginBps: number | null;
  netProfitMicroCny: string;
  totalCostMicroCny: string;
  totalCostMinor: string;
  costSource: CostSource;
  estimated: boolean;
  missingProviders: string[];
  costAttribution: OverviewCostAttribution;
  budgetTokens: OverviewBudgetTokens;
  providers: OverviewProvider[];
  rollupCursor: RollupCursor | null;
  aggregationUpdatedAt: number | null;
}

export interface PricingModel {
  model: string;
  inputHitMicroCnyPerMillion: string;
  inputMissMicroCnyPerMillion: string;
  outputMicroCnyPerMillion: string;
  maxOutputTokens: number;
}

export interface PricingSource {
  pricingVersion: string;
  currency: string;
  priceUnit: string;
  targetMarginBps: number;
  markupBps: number;
  markupMultiplier: string;
  unitsPerMicroCny: string;
  models: PricingModel[];
}

export interface StatementInput {
  provider: string;
  actualCostMinor: string;
  currency: string;
  note: string | null;
}

export interface StatementSaved {
  provider: string;
  actualCostMinor: string;
  currency: string;
  note: string | null;
  updatedBy: string;
  updatedAt: number;
}

export interface StatementSaveResponse {
  month: string;
  savedAt: number;
  statements: StatementSaved[];
}

export interface ServicePeriod {
  orderId: string;
  startsAt: number;
  endsAt: number;
  revokedAt: number | null;
}

export interface CostRollupSummary {
  costMicroCny: string;
  callCount: number;
  updatedAt: number | null;
}

export interface OrderListItem {
  id: string;
  product: string;
  ownerKind: OwnerKind;
  ownerId: string;
  actorUserId: string;
  planId: string;
  planVersion: number;
  interval: "MONTH" | "YEAR";
  currency: string;
  amountMinor: string;
  monthlyCredits: string;
  aiRevenueMinor: string;
  billingTimeZone: string;
  status: OrderStatus;
  createdAt: number;
  paymentExpiresAt: number;
  paidAt: number | null;
  refundedAt: number | null;
  paymentProvider: string | null;
  providerPaymentId: string | null;
  servicePeriod: ServicePeriod | null;
  refundable: boolean;
  subscriptionId: string | null;
  paymentFeeMinor: string;
  costRollup: CostRollupSummary;
}

export interface OrderSubscription {
  id: string;
  product: string;
  ownerKind: OwnerKind;
  ownerId: string;
  planId: string;
  billingTimeZone: string;
  anchorAt: number;
  version: number;
}

export interface CreditPeriod {
  id: string;
  orderId: string;
  monthIndex: number;
  startsAt: number;
  expiresAt: number;
  status: string;
  granted: string;
  available: string;
  reserved: string;
  consumed: string;
  expired: string;
}

export interface PaymentEvent {
  provider: string;
  externalEventId: string;
  eventKind: string;
  providerPaymentId: string;
  amountMinor: string;
  feeMinor: string;
  currency: string;
  occurredAt: number;
  receivedAt: number;
}

export interface OrderPaymentSummary {
  paymentFeeMinor: string;
  refundAmountMinor: string;
}

export interface OrderRevenue {
  amountMinor: string;
  aiRevenueMinor: string;
  interval: "MONTH" | "YEAR";
  periodRevenueMinor: string[];
}

export interface PeriodCost {
  creditPeriodId: string;
  costMicroCny: string;
  callCount: number;
  updatedAt: number;
}

export interface OrderCostRollup {
  costMicroCny: string;
  callCount: number;
  updatedAt: number | null;
  periods: PeriodCost[];
}

export interface ReconciliationDiff {
  id: string;
  attemptId?: string;
  reason: string;
  month: string;
  diffUnits: string;
  diffBps: string;
  disposition: Disposition;
  refundLedgerId: string | null;
  createdAt: number;
}

export interface OrderDetail {
  id: string;
  product: string;
  ownerKind: OwnerKind;
  ownerId: string;
  actorUserId: string;
  planId: string;
  planVersion: number;
  interval: "MONTH" | "YEAR";
  currency: string;
  amountMinor: string;
  monthlyCredits: string;
  aiRevenueMinor: string;
  billingTimeZone: string;
  status: OrderStatus;
  createdAt: number;
  paymentExpiresAt: number;
  paidAt: number | null;
  refundedAt: number | null;
  paymentProvider: string | null;
  providerPaymentId: string | null;
  servicePeriod: ServicePeriod | null;
  refundable: boolean;
  subscriptionId: string | null;
  subscription: OrderSubscription | null;
  creditPeriods: CreditPeriod[];
  paymentEvents: PaymentEvent[];
  paymentSummary: OrderPaymentSummary;
  revenue: OrderRevenue;
  costRollup: OrderCostRollup;
  adjustments: ReconciliationDiff[];
}

export interface OrderPage {
  items: OrderListItem[];
  nextCursor: string | null;
}

export interface CallItem {
  attemptId: string;
  holdId: string;
  creditPeriodId: string;
  orderId: string;
  product: string;
  ownerKind: OwnerKind;
  ownerId: string;
  actorUserId: string;
  taskId: string | null;
  promptId: string;
  provider: string;
  model: string;
  upstreamRequestId: string | null;
  pricingVersion: string;
  usageSource: UsageSource;
  attribution: Attribution;
  estimatedInputTokens: string;
  estimatedOutputTokens: string;
  inputHitTokens: string;
  inputMissTokens: string;
  outputTokens: string;
  estimatedTotalTokens: string;
  actualTotalTokens: string;
  budgetTokenDiff: string;
  reservedUnits: string;
  billedUnits: string;
  releasedUnits: string;
  costMicroCny: string;
  holdOverrunMicroCny: string;
  abortRiskMicroCny: string;
  faultReason: string | null;
  occurredAt: number;
  createdAt: number;
}

export interface CallHold {
  id: string;
  creditPeriodId: string;
  referenceId: string;
  actorUserId: string;
  callingService: string;
  status: string;
  amount: string;
  reserved: string;
  settled: string;
  released: string;
  expired: string;
  occurredAt: number;
  createdAt: number;
  expiresAt: number;
  updatedAt: number;
  renewCount: number;
}

export interface CallCreditPeriod {
  id: string;
  orderId: string;
  monthIndex: number;
  startsAt: number;
  expiresAt: number;
  status: string;
  granted: string;
  available: string;
  reserved: string;
  consumed: string;
  expired: string;
  version: number;
}

export interface CallOrderSummary {
  id: string;
  product: string;
  ownerKind: OwnerKind;
  ownerId: string;
  planId: string;
  planVersion: number;
  interval: "MONTH" | "YEAR";
  currency: string;
  status: string;
  amountMinor: string;
  monthlyCredits: string;
  aiRevenueMinor: string;
  createdAt: number;
  paidAt: number | null;
  refundedAt: number | null;
  billingTimeZone: string;
  paymentProvider: string | null;
  providerPaymentId: string | null;
}

export interface CallDetail extends CallItem {
  hold: CallHold | null;
  creditPeriod: CallCreditPeriod | null;
  order: CallOrderSummary | null;
  reconciliationDiffs: ReconciliationDiff[];
}

export interface CallPage {
  items: CallItem[];
  nextCursor: string | null;
}

export interface AbuseItem {
  id: string;
  ownerKind: OwnerKind;
  ownerId: string;
  actorUserId: string;
  dayKey: string;
  consecutiveAborts: number;
  dailyRiskMicroCny: string;
  status: AbuseStatus;
  policy: AbusePolicy;
  triggeredAt: number | null;
  triggerReason: string | null;
  releasedAt: number | null;
  releasedBy: string | null;
  updatedAt: number;
}

export interface AbuseStats {
  totalCount: number;
  limitedCount: number;
  consecutiveAbortSubjects: number;
  consecutiveAbortsTotal: number;
  dailyRiskMicroCny: string;
  releasedCount: number;
}

export interface AbusePage {
  items: AbuseItem[];
  nextCursor: string | null;
  timeZone: string;
  dayKey: string;
  stats: AbuseStats;
}

export interface AbuseReleaseState extends Omit<AbuseItem, "updatedAt"> {
  updatedAt: number;
  changed: boolean;
}
