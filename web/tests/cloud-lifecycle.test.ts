import { strict as assert } from "node:assert";
import { test } from "node:test";
import { noticeText, purchaseImpact, type CloudLifecycle } from "../src/features/billing/cloud-lifecycle.ts";
import type { BillingSeatsSummary } from "../src/features/billing/billing-types.ts";

const personal = { syncEnabled: true, storageLimitBytes: "5368709120", historyRetentionDays: "30", seatLimit: null };
const team = { ...personal, storageLimitBytes: "53687091200", seatLimit: "3" };
const seats: BillingSeatsSummary = {
  product: "WORK", ownerKind: "TENANT", ownerId: "team-one", subscriptionActive: false,
  usedSeats: 5, seatLimit: null, items: [], mySeatAssigned: false,
};
const gib = 1024 ** 3;

test("personal post-expiry purchase shows actual used storage and deletion scope", () => {
  const shown = purchaseImpact(personal, 12*gib, undefined, undefined, false);
  assert.ok(shown.ready);
  const all = shown.rows.join(" ");
  for (const item of ["12 GiB", "5 GiB", "下载不释放容量", "历史版本", "90 天"]) assert.ok(all.includes(item));
  assert.ok(purchaseImpact(personal, 5*gib, undefined, undefined, false).rows.some(row => row.includes("容量已满")));
  assert.ok(purchaseImpact(personal, 5*gib-1, undefined, undefined, false).rows.every(row => !row.includes("容量已满")));
});

test("team overage shows both risks and no seat reservation for buyer", () => {
  const shown = purchaseImpact(team, 80*gib, "team-one", seats, false);
  assert.ok(shown.ready);
  const all = shown.rows.join(" ");
  for (const item of ["80 GiB", "50 GiB", "清空全部", "0 / 3", "购买人", "生效", "重新分配"]) assert.ok(all.includes(item));
  for (const usedSeats of [0, 2, 3]) {
    const under = purchaseImpact(team, 80*gib, "team-one", { ...seats, usedSeats }, false);
    assert.ok(under.ready && under.rows.every(row => !row.includes("清空")));
  }
  const renewal = purchaseImpact(team, 80*gib, "team-one", seats, true);
  assert.ok(renewal.rows.every(row => !row.includes("清空")));
});

test("unknown amounts and mismatched owners cannot be used for a repurchase", () => {
  for (const usage of [undefined, Number.NaN, -1, 1.1, Number.MAX_SAFE_INTEGER + 1]) {
    const impact = purchaseImpact(personal, usage, undefined, undefined, false);
    assert.equal(impact.ready, false);
    assert.ok(impact.rows[0]?.includes("待核实"));
  }
  for (const summary of [undefined, { ...seats, ownerId: "other" }, { ...seats, usedSeats: -1 }, { ...seats, subscriptionActive: true }])
    assert.equal(purchaseImpact(team, 0, "team-one", summary, false).ready, false);
});

test("reminders include exact cleanup deadline or withhold acknowledgement", () => {
  const cloud: CloudLifecycle = { state: "active", usedBytes: 512, notice: "expiring", noticeId: "a", acknowledged: false,
    expiresAt: Date.UTC(2027,0,1), cleanupAt: Date.UTC(2027,3,1) };
  const date = (at: number) => new Date(at).toISOString().slice(0, 10);
  for (const notice of ["expiring", "expired", "cleanup"] as const)
    assert.ok(noticeText({ ...cloud, notice }, date).includes("2027-04-01"));
  assert.ok(noticeText(cloud, date).includes("2027-01-01"));
  assert.equal(noticeText({ ...cloud, cleanupAt: null }, date), "");
  assert.equal(noticeText({ ...cloud, notice: null }, date), "");
});
