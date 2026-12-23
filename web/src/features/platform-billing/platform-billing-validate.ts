// Client-side statement form validation mirroring Billing admin input rules.
import type { StatementInput } from "./platform-billing-types.ts";

const MAX_INT64 = 9_223_372_036_854_775_807n;
const AMOUNT_PATTERN = /^(?:0|[1-9][0-9]*)$/;
const CURRENCY_PATTERN = /^[A-Z0-9]{1,8}$/;
const CONTROL_OR_REPLACEMENT = /[\u0000-\u001f\u007f\ufffd]/;
const MAX_NOTE_BYTES = 200;
const UTF8 = new TextEncoder();

function utf8Bytes(value: string): number {
  return UTF8.encode(value).length;
}

export interface StatementDraftRow {
  provider: string;
  amount: string;
  currency: string;
  note: string;
  existing: boolean;
}

export interface StatementFieldErrors {
  amount?: string;
  currency?: string;
  note?: string;
}

export interface StatementValidationResult {
  statements: StatementInput[];
  errors: Record<string, StatementFieldErrors>;
  form?: string;
}

export function validateStatementRows(rows: readonly StatementDraftRow[]): StatementValidationResult {
  const statements: StatementInput[] = [];
  const errors: Record<string, StatementFieldErrors> = {};
  for (const row of rows) {
    const fieldErrors: StatementFieldErrors = {};
    const amount = row.amount.trim();
    const currency = row.currency.trim();
    const note = row.note.trim();
    if (!amount) {
      if (row.existing) fieldErrors.amount = "请输入折合人民币分";
    } else if (!AMOUNT_PATTERN.test(amount) || BigInt(amount) > MAX_INT64) {
      fieldErrors.amount = "请输入非负整数（分）";
    }
    if (amount) {
      if (!currency) fieldErrors.currency = "请填写币种标注";
      else if (!CURRENCY_PATTERN.test(currency)) fieldErrors.currency = "币种应为 1-8 位大写字母或数字";
      if (utf8Bytes(note) > MAX_NOTE_BYTES || CONTROL_OR_REPLACEMENT.test(row.note)) {
        fieldErrors.note = "备注不超过 200 字节（UTF-8）且不能包含控制字符";
      }
    }
    if (Object.keys(fieldErrors).length) {
      errors[row.provider] = fieldErrors;
      continue;
    }
    if (!amount) continue;
    statements.push({
      provider: row.provider,
      actualCostMinor: amount,
      currency,
      note: note || null,
    });
  }
  const result: StatementValidationResult = { statements, errors };
  if (Object.keys(errors).length === 0 && statements.length === 0) {
    result.form = "请填写至少一个渠道的折合人民币分。";
  }
  return result;
}

export function statementDraftRows(
  providers: ReadonlyArray<{
    provider: string;
    statementCostMinor: string | null;
    currency: string | null;
    note: string | null;
  }>,
): StatementDraftRow[] {
  return providers.map(provider => ({
    provider: provider.provider,
    amount: provider.statementCostMinor ?? "",
    currency: provider.currency ?? "CNY",
    note: provider.note ?? "",
    existing: provider.statementCostMinor !== null,
  }));
}
