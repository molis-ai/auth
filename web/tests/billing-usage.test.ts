import test from "node:test";
import assert from "node:assert/strict";
import { groupLedger, statusKey, taskInfo, purposeKey, type CallUsage } from "../src/features/billing/usage.ts";

const totals = { amount: "200000000", released: "174000000", settled: "26000000", reserved: "0", expired: "0", startedAt: 1 };
const usage: CallUsage = { ...totals, amount: "100000000", released: "87000000", settled: "13000000",
  taskId: "task", model: "model", purpose: "general.chat", service: "work-ai", source: "OFFICIAL",
  input: "100", output: "5", updatedAt: 20, totals: { ...totals, count: 2 } };
const first = { id: "event", holdId: "hold", actorUserId: "user", occurredAt: 1, creditPeriodId: "period", usage };

test("a task has complete amounts before loading additional pages and no duplicate charges after", () => {
  assert.equal(groupLedger([first])[0]?.totals?.settled, "26000000");
  const rows = groupLedger([first, { ...first, id: "another" }, { ...first, id: "last", holdId: "h2",
    usage: { ...usage, purpose: "assistant.work-title" } }]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]!.calls.map(purposeKey), ["model-call", "auto-title"]);
  assert.equal(rows[0]?.totals?.released, "174000000");
});

test("no grouping by time or across members and periods", () => {
  const standalone = { ...first, usage: { ...usage, totals: null, taskId: null } };
  assert.equal(groupLedger([first, { ...first, holdId: "b", actorUserId: "other" },
    { ...first, holdId: "c", creditPeriodId: "different" }, { ...standalone, holdId: "d" },
    { ...standalone, holdId: "e" }]).length, 5);
});

test("pending and expired reservations are never presented as returned", () => {
  assert.equal(statusKey({ ...totals, reserved: "26000000", settled: "0" }), "in-progress");
  assert.equal(statusKey({ ...totals, expired: "26000000", settled: "0" }), "expired-part");
  assert.equal(statusKey({ ...totals, released: totals.amount, settled: "0" }), "fully-returned");
});

test("a title call retains the parent task type and does not replace its detail", () => {
  const call: CallUsage = { ...usage, taskType: "DOCUMENT", callType: "TITLE", purpose: "assistant.work-title" };
  assert.equal(purposeKey(call), "auto-title");
  assert.deepEqual(taskInfo(call), { label: "type-document", title: "", fallback: "detail-document" });
  assert.equal(taskInfo({ ...call, taskDetail: "读书计划" }).title, "读书计划");
  assert.deepEqual(taskInfo(usage), { label: "type-other", title: "", fallback: "detail-missing" });
  assert.equal(taskInfo({ ...usage, taskType: "CHAT" }).label, "conversation");
  assert.equal(taskInfo({ ...usage, totals: null, purpose: "assistant.work-title" }).label, "type-title");
});
