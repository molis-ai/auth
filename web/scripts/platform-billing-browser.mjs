// Browser scenario for the Auth platform billing administration page.
// Runs against the real built Auth Worker/D1 and the isolated Billing admin fixture.
import assert from "node:assert/strict";

export async function runPlatformBillingBrowserScenario(context) {
  const { page, authDb, billing, adminTrace, evidence, save, pressKey, adminUserId, origin } = context;
  const months = billing.admin.months;
  const month = months.current;
  const previous = months.previous;
  const negative = months.negative;
  const monthLabel = value => `${value.slice(0, 4)} 年 ${Number(value.slice(5, 7))} 月`;
  const currentLabel = monthLabel(month);
  const previousLabel = monthLabel(previous);
  const negativeLabel = monthLabel(negative);
  const dayKey = billing.admin.dayKey;

  const includes = (selector, text) =>
    `Boolean(document.querySelector(${JSON.stringify(selector)})?.innerText.includes(${JSON.stringify(text)}))`;
  const waitText = (selector, text) => page.wait(includes(selector, text));
  const waitFor = selector =>
    page.wait(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
  const waitGone = selector =>
    page.wait(`!document.querySelector(${JSON.stringify(selector)})`);
  const text = selector =>
    page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText.trim() ?? ""`);
  const textContent = selector =>
    page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent.trim() ?? ""`);
  const count = selector =>
    page.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  const click = async selector => {
    await waitFor(selector);
    await page.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) throw Error("Missing element");
      element.scrollIntoView({ block: "center" });
      element.click();
    })()`);
  };
  const activate = async selector => {
    await waitFor(selector);
    await page.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) throw Error("Missing element");
      element.scrollIntoView({ block: "center" });
      element.focus();
      element.click();
    })()`);
  };
  const clickByText = async (selector, label) => {
    const target = `[...document.querySelectorAll(${JSON.stringify(selector)})]
      .find(element => element.textContent.trim() === ${JSON.stringify(label)} && !element.disabled)`;
    await page.wait(`Boolean(${target})`);
    await page.evaluate(`(() => {
      const element = ${target};
      element.scrollIntoView({ block: "center" });
      element.click();
    })()`);
  };
  const fill = async (selector, value) => {
    await waitFor(selector);
    await page.fill(selector, value);
  };
  const dismissToast = async () => {
    await page.evaluate(`document.querySelector('.account-toast-close')?.click()`);
    await page.wait("!document.querySelector('.account-toast')");
  };
  const waitToast = async message => {
    await waitText("body > .account-toast[role=status]", message);
    await dismissToast();
  };
  const assertIncludes = (actual, expected, label) => {
    assert.ok(actual.includes(expected), `${label}: expected ${JSON.stringify(expected)} in ${JSON.stringify(actual)}`);
  };

  // Grant the existing platform administrator capability and reload the console session.
  await authDb.prepare(
    `INSERT INTO auth_platform_permission(user_id,permission,status,granted_by,granted_at,revoked_at)
     VALUES (?, 'PLATFORM_PERMISSION_WRITE','ACTIVE',?,?,NULL)
     ON CONFLICT(user_id,permission) DO UPDATE SET
       status='ACTIVE', revoked_at=NULL, granted_at=excluded.granted_at,
       version=auth_platform_permission.version+1`,
  ).bind(adminUserId, adminUserId, Date.now()).run();
  await page.command("Page.navigate", { url: origin + "/console?page=account" });
  await page.wait("Boolean(document.querySelector('.console-tabs') && [...document.querySelectorAll('.console-tabs button')].some(button => button.textContent.trim() === '账务与毛利'))");
  await clickByText(".console-tabs button", "账务与毛利");

  // ---- Overview, KPI cards, cost source, missing channel and provider expansion ----
  await waitFor(".platform-billing-page");
  assert.equal(await text(".platform-billing-page h1"), "账务与毛利");
  await waitText(".pb-month-label", currentLabel);
  await page.wait("Boolean(document.querySelector('.pb-provider-row[data-provider=\"deepseek\"]') && document.querySelector('.pb-provider-row[data-provider=\"openai\"]'))");
  await waitText(".pb-open-pricing", "当前定价（k = 1.15）");
  await waitText('[data-kpi="net-revenue"] .pb-kpi-value', "¥676.00");
  await waitText('[data-kpi="total-cost"] .pb-kpi-value', "¥320.00");
  await waitText('[data-kpi="gross-margin"] .pb-kpi-value', "52.66%");
  await waitText('[data-kpi="budget-diff"] .pb-kpi-value', "+182,000");
  assertIncludes(await text(".pb-source-row .pb-source-badge"), "暂估", "overview source");
  assertIncludes(await text(".pb-estimate-banner"), "openai", "missing provider banner");
  assertIncludes(await text(".pb-estimate-banner"), "缺少月账单", "missing provider banner");
  const deepseekRow = '.pb-provider-row[data-provider="deepseek"]';
  const deepseekInitial = await text(deepseekRow);
  assertIncludes(deepseekInitial, "账单 ¥300.00", "deepseek statement CNY amount");
  assertIncludes(deepseekInitial, "原币 USDT", "deepseek statement currency mark");
  assert.equal(
    await page.evaluate("document.querySelector('.pb-provider-row[data-provider=\"deepseek\"] .pb-currency-mark')?.dataset.currency"),
    "USDT",
  );
  const openaiRow = '.pb-provider-row[data-provider="openai"]';
  assertIncludes(await text(openaiRow), "缺少月账单", "openai row");
  assertIncludes(await text(openaiRow), "暂估", "openai row");
  assertIncludes(await text('[data-segment="user"]'), "¥305.00", "cost breakdown user");
  assertIncludes(await text('[data-segment="fault"]'), "¥10.00", "cost breakdown fault");
  assertIncludes(await text('[data-segment="overrun"]'), "¥5.00", "cost breakdown overrun");
  assertIncludes(await text('[data-segment="risk"]'), "¥7.00", "cost breakdown risk");
  assertIncludes(await text('[data-segment="risk"]'), "风险敞口", "cost breakdown risk note");

  await click('.pb-provider-row[data-provider="deepseek"] .pb-expand-btn');
  await waitFor('.pb-models-row .pb-model-row[data-model="molis/deepseek-flash"]');
  await waitFor('.pb-models-row .pb-model-row[data-model="molis/deepseek-v4-pro"]');
  assert.equal(
    await page.evaluate("document.querySelector('.pb-provider-row[data-provider=\"deepseek\"] .pb-expand-btn').getAttribute('aria-expanded')"),
    "true",
  );
  assertIncludes(await text('.pb-model-row[data-model="molis/deepseek-v4-pro"]'), "估算来源", "model row source");
  const flashModelRow = await text('.pb-model-row[data-model="molis/deepseek-flash"]');
  assertIncludes(flashModelRow, "80.00 积分", "flash model billed credits");
  assert.equal(flashModelRow.includes("单位"), false, "model billed credits must not render raw units");
  assert.equal(flashModelRow.includes("8,000,000,000"), false, "model billed credits must not render raw minimum units");
  const proModelRow = await text('.pb-model-row[data-model="molis/deepseek-v4-pro"]');
  assertIncludes(proModelRow, "78.00 积分", "pro model billed credits");
  assert.equal(proModelRow.includes("单位"), false, "model billed credits must not render raw units");
  assert.equal(proModelRow.includes("7,800,000,000"), false, "model billed credits must not render raw minimum units");
  await click('.pb-provider-row[data-provider="deepseek"] .pb-expand-btn');
  await waitGone(".pb-models-row");

  assert.ok(adminTrace.some(event => event.method === "GET" && event.path === "/overview" && event.query === "?month=" + month && event.status === 200));
  assert.ok(adminTrace.some(event => event.method === "GET" && event.path === "/pricing" && event.status === 200));

  // ---- Pricing drawer: focus, content, Escape and focus restoration ----
  await activate(".pb-open-pricing");
  await waitFor(".pb-drawer-pricing[open]");
  await waitText(".pb-drawer-pricing", "v2026.12");
  assertIncludes(await text(".pb-drawer-pricing h3"), "当前定价（k = 1.15）", "pricing drawer title");
  await waitFor('.pb-pricing-table tr[data-model="molis/deepseek-flash"]');
  const flashPricing = await text('.pb-pricing-table tr[data-model="molis/deepseek-flash"]');
  for (const part of ["¥0.04 / 百万 Token", "¥2.00 / 百万 Token", "¥8.00 / 百万 Token", "16,384 Token"]) {
    assertIncludes(flashPricing, part, "flash pricing");
  }
  const proPricing = await text('.pb-pricing-table tr[data-model="molis/deepseek-v4-pro"]');
  for (const part of ["¥0.30 / 百万 Token", "¥9.00 / 百万 Token", "¥27.00 / 百万 Token", "32,768 Token"]) {
    assertIncludes(proPricing, part, "pro pricing");
  }
  assertIncludes(await text(".pb-drawer-pricing"), "10.00%", "pricing target margin");
  await pressKey("Escape", 27);
  await waitGone(".pb-drawer-pricing");
  assert.ok(await page.evaluate("document.activeElement === document.querySelector('.pb-open-pricing')"), "pricing drawer restores focus");

  // ---- Statement drawer: validation, failure retry, idempotency, estimate -> statement ----
  const putsBefore = adminTrace.filter(event => event.method === "PUT" && event.path === "/statements/" + month).length;
  await click(".pb-open-statement");
  await waitFor(".pb-drawer-statement[open]");
  await waitFor('.pb-statement-row[data-provider="openai"]');
  assert.equal(await page.evaluate("document.querySelector('.pb-statement-row[data-provider=\"deepseek\"] .pb-amount-input').value"), "30000");
  await page.wait("document.querySelector('.pb-statement-row[data-provider=\"deepseek\"] .pb-currency-input')?.value === 'USDT'");
  assertIncludes(await text('.pb-statement-row[data-provider="deepseek"] .pb-statement-row-head'), "原币 USDT", "statement drawer currency mark");
  assert.equal(await page.evaluate("document.querySelector('.pb-statement-row[data-provider=\"openai\"] .pb-amount-input').value"), "");
  const openaiAmount = '.pb-statement-row[data-provider="openai"] .pb-amount-input';
  const openaiNote = '.pb-statement-row[data-provider="openai"] .pb-note-input';
  await fill(openaiAmount, "12.5");
  await click(".pb-save-statement");
  await waitText(".pb-drawer-statement .pb-field-error", "请输入非负整数（分）");
  assert.equal(adminTrace.filter(event => event.method === "PUT" && event.path === "/statements/" + month).length, putsBefore);

  await fill(openaiAmount, "20000");
  await fill(openaiNote, "账".repeat(67));
  assert.equal(new TextEncoder().encode("账".repeat(67)).length, 201);
  await click(".pb-save-statement");
  await waitText(".pb-drawer-statement .pb-field-error", "备注不超过 200 字节（UTF-8）");
  assert.equal(adminTrace.filter(event => event.method === "PUT" && event.path === "/statements/" + month).length, putsBefore);

  billing.admin.failOnce("PUT /statements/" + month, 503, "BILLING_UNAVAILABLE");
  await fill(openaiAmount, "20000");
  await fill(openaiNote, "12 月 OpenAI 账单");
  await click(".pb-save-statement");
  await waitText(".pb-drawer-statement .pb-alert", "账务服务暂时不可用");
  await waitFor(".pb-drawer-statement[open]");
  await click(".pb-save-statement");
  await waitGone(".pb-drawer-statement");
  await waitToast("月账单已保存");
  const putEvents = adminTrace.filter(event => event.method === "PUT" && event.path === "/statements/" + month);
  assert.equal(putEvents.length, 2, "one failed and one successful statement put");
  assert.equal(putEvents[0].status, 503);
  assert.equal(putEvents[1].status, 200);
  assert.ok(putEvents[0].idempotencyKey);
  assert.equal(putEvents[0].idempotencyKey, putEvents[1].idempotencyKey, "retry reuses idempotency key");
  const savedOpenai = putEvents[1].requestBody.statements.find(statement => statement.provider === "openai");
  assert.deepEqual(savedOpenai, { provider: "openai", actualCostMinor: "20000", currency: "CNY", note: "12 月 OpenAI 账单" });
  const savedDeepseek = putEvents[1].requestBody.statements.find(statement => statement.provider === "deepseek");
  assert.equal(savedDeepseek.actualCostMinor, "30000");
  assert.equal(savedDeepseek.currency, "USDT");
  await waitText(".pb-source-row .pb-source-badge", "月账单");
  await waitText('[data-kpi="total-cost"] .pb-kpi-value', "¥500.00");
  await waitText('[data-kpi="gross-margin"] .pb-kpi-value', "26.04%");
  await waitGone(".pb-estimate-banner");
  await waitFor(openaiRow);
  assertIncludes(await text(openaiRow), "账单 ¥200.00", "openai row statement");
  assertIncludes(await text(openaiRow), "12 月 OpenAI 账单", "openai row note");
  assertIncludes(await text(deepseekRow), "账单 ¥300.00", "deepseek row statement after save");
  assertIncludes(await text(deepseekRow), "原币 USDT", "deepseek row currency after save");
  assert.equal(await page.evaluate("Boolean(document.querySelector('.pb-provider-row[data-provider=\"openai\"] .pb-missing-badge'))"), false);
  assert.equal(
    await page.evaluate("document.querySelector('.pb-provider-row[data-provider=\"openai\"] .pb-source-badge').dataset.source"),
    "STATEMENT",
  );

  // ---- Global month stepper updates monthly data and keeps risk independent ----
  await click('.pb-month-btn[aria-label="上个月"]');
  await waitText(".pb-month-label", previousLabel);
  await waitText(".pb-overview-empty", "本月暂无账务数据");
  assert.equal(await page.evaluate("Boolean(document.querySelector('.pb-source-row .pb-source-badge'))"), false);
  assert.equal(await text(".pb-source-row .pb-source-empty"), "无账务数据");
  assert.equal(
    await page.evaluate("document.querySelector('.pb-source-row')?.innerText.includes('全部渠道已录入月账单') ?? false"),
    false,
  );
  assert.ok(adminTrace.some(event => event.method === "GET" && event.path === "/overview" && event.query === "?month=" + previous));

  // Negative net revenue and net profit keep signed amounts; statements always show CNY minor with original currency marks.
  await click('.pb-month-btn[aria-label="上个月"]');
  await waitText(".pb-month-label", negativeLabel);
  await waitText('[data-kpi="net-revenue"] .pb-kpi-value', "-¥20.00");
  await waitText('[data-kpi="gross-margin"] .pb-kpi-value', "不可计算");
  await waitText('[data-kpi="gross-margin"] .pb-kpi-sub', "净收入不大于 0，暂不可计算");
  await waitText('[data-kpi="gross-margin"] .pb-kpi-meta', "-¥140.00");
  await page.wait("Boolean(document.querySelector('.pb-provider-row[data-provider=\"deepseek\"]') && document.querySelector('.pb-provider-row[data-provider=\"openai\"]'))");
  const negativeDeepseek = await text('.pb-provider-row[data-provider="deepseek"]');
  assertIncludes(negativeDeepseek, "账单 ¥80.00", "negative month deepseek CNY amount");
  assertIncludes(negativeDeepseek, "原币 USDT", "negative month deepseek currency mark");
  assertIncludes(negativeDeepseek, "海外美元账单", "negative month deepseek note");
  assert.equal(
    await page.evaluate("document.querySelector('.pb-provider-row[data-provider=\"deepseek\"] .pb-currency-mark')?.dataset.currency"),
    "USDT",
  );
  const negativeOpenai = await text('.pb-provider-row[data-provider="openai"]');
  assertIncludes(negativeOpenai, "账单 ¥40.00", "negative month openai CNY amount");
  assertIncludes(negativeOpenai, "原币 USD", "negative month openai currency mark");
  assert.equal(
    await page.evaluate("document.querySelector('.pb-provider-row[data-provider=\"openai\"] .pb-currency-mark')?.dataset.currency"),
    "USD",
  );
  assert.ok(adminTrace.some(event => event.method === "GET" && event.path === "/overview" && event.query === "?month=" + negative));

  await click(".pb-month-current");
  await waitText(".pb-month-label", currentLabel);
  await waitFor('.pb-provider-row[data-provider="deepseek"]');
  await waitText(".pb-source-row .pb-source-badge", "月账单");

  // ---- Orders & calls: orders tab ----
  await clickByText(".pb-tab", "订单与调用");
  await waitFor(".pb-orders-calls");
  await page.wait("document.querySelectorAll('.pb-orders-table tbody tr.pb-order-row').length === 10");
  const futureRow = '.pb-order-row[data-order="admin-order-future"]';
  await waitFor(futureRow);
  const futureText = await text(futureRow);
  for (const part of ["可退款", "已支付", "¥499.00", "个人 · admin-user-subject"]) {
    assertIncludes(futureText, part, "future order row");
  }
  const activeRow = '.pb-order-row[data-order="admin-order-active"]';
  await waitFor(activeRow);
  assertIncludes(await text(activeRow), "团队 · admin-team-subject", "active order row");
  assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(activeRow)} + ' .pb-refundable-tag'))`), false);

  await click('.pb-orders .tm-page-navigation button[aria-label="下一页"]');
  await page.wait("document.querySelector('.pb-orders .tm-page-navigation')?.innerText.includes('第 2 页') && document.querySelectorAll('.pb-orders-table tbody tr.pb-order-row').length === 2");
  await click('.pb-orders .tm-page-navigation button[aria-label="上一页"]');
  await page.wait("document.querySelector('.pb-orders .tm-page-navigation')?.innerText.includes('第 1 页') && document.querySelectorAll('.pb-orders-table tbody tr.pb-order-row').length === 10");
  await click(".pb-orders .tm-page-size-trigger");
  await page.wait("Boolean(document.querySelector('#pb-orders-size:popover-open'))");
  await page.evaluate(`(() => {
    const menu = document.querySelector('#pb-orders-size');
    [...menu.querySelectorAll('button')].find(button => button.textContent.trim().startsWith('20 ')).click();
  })()`);
  await page.wait("document.querySelectorAll('.pb-orders-table tbody tr.pb-order-row').length === 12");
  await click(".pb-orders .tm-page-size-trigger");
  await page.wait("Boolean(document.querySelector('#pb-orders-size:popover-open'))");
  await page.evaluate(`(() => {
    const menu = document.querySelector('#pb-orders-size');
    [...menu.querySelectorAll('button')].find(button => button.textContent.trim().startsWith('10 ')).click();
  })()`);
  await page.wait("document.querySelectorAll('.pb-orders-table tbody tr.pb-order-row').length === 10");

  await fill('input[aria-label="搜索订单"]', "future");
  await click(".pb-orders .pb-search-btn");
  await page.wait("document.querySelectorAll('.pb-orders-table tbody tr.pb-order-row').length === 1 && Boolean(document.querySelector('.pb-order-row[data-order=\"admin-order-future\"]'))");
  assert.ok(adminTrace.some(event => event.method === "GET" && event.path === "/orders" && new URLSearchParams(event.query).get("q") === "future"));
  await click(".pb-orders .pb-clear-search");
  await page.wait("document.querySelectorAll('.pb-orders-table tbody tr.pb-order-row').length === 10");
  await click('.pb-orders [data-status-filter="PAID"]');
  await page.wait("document.querySelectorAll('.pb-orders-table tbody tr.pb-order-row').length === 9");
  await fill('input[aria-label="搜索订单"]', "no-such-order-xyz");
  await click(".pb-orders .pb-search-btn");
  await waitText(".pb-orders .pb-empty-state", "没有符合条件的订单");
  await click(".pb-orders .pb-reset-filters");
  await page.wait("document.querySelectorAll('.pb-orders-table tbody tr.pb-order-row').length === 10 && document.querySelector('.pb-orders [data-status-filter=\"ALL\"]')?.getAttribute('aria-pressed') === 'true'");

  // ---- Order detail drawer: copy, Escape/focus, refund confirm/cancel and success ----
  await page.evaluate(`window.__pbCopied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async value => { window.__pbCopied.push(value); },
    } });`);
  const orderTrigger = '.pb-order-row[data-order="admin-order-future"] .pb-order-detail';
  await activate(orderTrigger);
  await waitFor(".pb-drawer-order[open]");
  await waitText(".pb-drawer-order", "订阅与积分周期");
  await waitText(".pb-drawer-order", "收支拆解");
  await waitText(".pb-drawer-order", "支付链路");
  assertIncludes(await text(".pb-drawer-order .pb-drawer-title-row .pb-status-pill"), "已支付", "order drawer status");
  assert.equal(await count(".pb-drawer-order .pb-period-table tbody tr"), 12);
  const orderDetailText = await text(".pb-drawer-order");
  for (const part of [
    "admin-order-future", "每期收入分摊", "第 1 期 ¥41.58", "第 12 期 ¥41.62",
    "¥434.78", "6 次调用", "pay-future-001", "支付", "手续费 ¥2.99",
  ]) assertIncludes(orderDetailText, part, "order drawer");
  await click(".pb-copy-order");
  await waitText("body > .account-toast[role=status]", "已复制订单号");
  assert.ok(await page.evaluate("window.__pbCopied.includes('admin-order-future')"));
  await dismissToast();
  await click(".pb-copy-payment");
  await waitText("body > .account-toast[role=status]", "已复制支付编号");
  assert.ok(await page.evaluate("window.__pbCopied.includes('pay-future-001')"));
  await dismissToast();
  await pressKey("Escape", 27);
  await waitGone(".pb-drawer-order");
  assert.ok(
    await page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(orderTrigger)})`),
    "order drawer restores focus to the trigger",
  );

  await activate(orderTrigger);
  await waitFor(".pb-drawer-order[open]");
  await waitText(".pb-drawer-order", "收支拆解");
  await click(".pb-refund-btn");
  await waitFor(".pb-confirm-panel");
  assertIncludes(await text(".pb-confirm-panel"), "确认撤销并退款", "refund confirm panel");
  await activate(".pb-cancel-refund");
  await waitGone(".pb-confirm-panel");
  await page.wait("document.activeElement === document.querySelector('.pb-refund-btn')");
  await click(".pb-refund-btn");
  await waitFor(".pb-confirm-panel");
  await click(".pb-confirm-refund");
  await waitText("body > .account-toast[role=status]", "订单已退款");
  await waitFor(".pb-drawer-order .pb-status-pill[data-status=\"REFUNDED\"]");
  await waitGone(".pb-drawer-order .pb-refund-btn");
  assertIncludes(await text(".pb-drawer-order"), "该订单已退款", "refunded order note");
  assert.equal(billing.admin.order("admin-order-future").status, "REFUNDED");
  assert.ok(billing.admin.order("admin-order-future").servicePeriod.revokedAt !== null);
  const refundPosts = adminTrace.filter(event => event.method === "POST" && event.path === "/orders/admin-order-future/refund");
  assert.equal(refundPosts.length, 1);
  assert.equal(refundPosts[0].status, 200);
  assert.ok(refundPosts[0].idempotencyKey);
  assert.ok(adminTrace.some(event => event.method === "GET" && event.path === "/orders/admin-order-future"));
  await dismissToast();

  // Order detail jumps to calls filtered by the same subject.
  await click(".pb-order-subject-calls");
  await waitGone(".pb-drawer-order");
  await waitFor(".pb-calls");
  await waitText(".pb-subject-chip", "主体筛选：个人 · admin-user-subject");
  await page.wait("document.querySelectorAll('.pb-calls-table tbody tr.pb-call-row').length === 2 && Boolean(document.querySelector('.pb-call-row[data-attempt=\"admin-call-01\"]') && document.querySelector('.pb-call-row[data-attempt=\"admin-call-04\"]'))");
  const subjectQuery = new URLSearchParams(adminTrace.filter(event => event.method === "GET" && event.path === "/calls").at(-1).query);
  assert.equal(subjectQuery.get("ownerKind"), "USER");
  assert.equal(subjectQuery.get("ownerId"), "admin-user-subject");

  // ---- Calls: filters, budget diff, pagination, detail drawer and copy ----
  await click(".pb-clear-subject");
  await page.wait("document.querySelectorAll('.pb-calls-table tbody tr.pb-call-row').length === 10");
  assertIncludes(await text(".pb-budget-hint"), "实际总 Token − 预估总 Token", "budget hint");
  assertIncludes(await text('.pb-call-row[data-attempt="admin-call-01"]'), "+20,000", "call 1 budget diff");
  assertIncludes(await text('.pb-call-row[data-attempt="admin-call-02"]'), "超冻差额", "call 2 attribution");
  assertIncludes(await text('.pb-call-row[data-attempt="admin-call-03"]'), "平台故障", "call 3 attribution");
  await click('.pb-calls .tm-page-navigation button[aria-label="下一页"]');
  await page.wait("document.querySelector('.pb-calls .tm-page-navigation')?.innerText.includes('第 2 页') && document.querySelectorAll('.pb-calls-table tbody tr.pb-call-row').length === 2");
  await click('.pb-calls .tm-page-navigation button[aria-label="上一页"]');
  await page.wait("document.querySelector('.pb-calls .tm-page-navigation')?.innerText.includes('第 1 页') && document.querySelectorAll('.pb-calls-table tbody tr.pb-call-row').length === 10");
  await click('.pb-calls [data-usage-filter="OFFICIAL"]');
  await page.wait("document.querySelectorAll('.pb-calls-table tbody tr.pb-call-row').length === 3");
  await click('.pb-calls [data-usage-filter="ALL"]');
  await page.wait("document.querySelectorAll('.pb-calls-table tbody tr.pb-call-row').length === 10");
  await fill('input[aria-label="搜索调用"]', "upstream-req-002");
  await click(".pb-calls .pb-search-btn");
  await page.wait("document.querySelectorAll('.pb-calls-table tbody tr.pb-call-row').length === 1 && Boolean(document.querySelector('.pb-call-row[data-attempt=\"admin-call-02\"]'))");
  assert.ok(adminTrace.some(event => event.method === "GET" && event.path === "/calls" && new URLSearchParams(event.query).get("q") === "upstream-req-002"));
  await click(".pb-calls .pb-clear-search");
  await page.wait("document.querySelectorAll('.pb-calls-table tbody tr.pb-call-row').length === 10");

  const callTrigger = '.pb-call-row[data-attempt="admin-call-02"] .pb-call-detail';
  await activate(callTrigger);
  await waitFor(".pb-drawer-call[open]");
  await waitText(".pb-drawer-call", "Token 用量与预算差");
  await waitText(".pb-drawer-call", "冻结与结案");
  const callText = await text(".pb-drawer-call");
  for (const part of [
    "部分官方", "超冻差额", "upstream-req-002", "+60,000", "超出预算",
    "hold-02", "续期次数", "¥0.47", "¥0.07", "¥0.02", "USAGE_DIFF", "仅记审计", "250 bps",
  ]) assertIncludes(callText, part, "call drawer");
  await click(".pb-copy-attempt");
  await waitText("body > .account-toast[role=status]", "已复制调用 ID");
  assert.ok(await page.evaluate("window.__pbCopied.includes('admin-call-02')"));
  await dismissToast();
  await click(".pb-copy-upstream");
  await waitText("body > .account-toast[role=status]", "已复制上游请求 ID");
  assert.ok(await page.evaluate("window.__pbCopied.includes('upstream-req-002')"));
  await dismissToast();
  await pressKey("Escape", 27);
  await waitGone(".pb-drawer-call");
  assert.ok(
    await page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(callTrigger)})`),
    "call drawer restores focus to the trigger",
  );

  // Active (already started) order cannot be refunded from the drawer.
  await clickByText(".pb-subtab", "付费订单");
  await page.wait("document.querySelectorAll('.pb-orders-table tbody tr.pb-order-row').length === 10");
  await click('.pb-order-row[data-order="admin-order-active"] .pb-order-detail');
  await waitFor(".pb-drawer-order[open]");
  await waitText(".pb-drawer-order", "仅未生效的未来订单支持整笔退款");
  assert.equal(await page.evaluate("Boolean(document.querySelector('.pb-drawer-order .pb-refund-btn'))"), false);
  await pressKey("Escape", 27);
  await waitGone(".pb-drawer-order");

  // ---- Risk tab: realtime KPIs, independent scope, filter, pagination, release ----
  await clickByText(".pb-tab", "风控与审计");
  await waitFor(".pb-risk");
  await page.wait("document.querySelectorAll('.pb-risk-table tbody tr.pb-risk-row').length === 10");
  const scopeNote = await text(".pb-time-scope");
  assertIncludes(scopeNote, "Asia/Shanghai", "risk scope timezone");
  assertIncludes(scopeNote, dayKey, "risk scope dayKey");
  await waitText('[data-risk-kpi="limited"] .pb-kpi-value', "1");
  await waitText('[data-risk-kpi="consecutive"] .pb-kpi-value', "3");
  assertIncludes(await text('[data-risk-kpi="consecutive"] .pb-kpi-sub'), "累计 5 次", "consecutive total");
  await waitText('[data-risk-kpi="daily-risk"] .pb-kpi-value', "¥1.35");
  await waitText('[data-risk-kpi="released"] .pb-kpi-value', "1");
  const limitedRow = '.pb-risk-row[data-abuse-id="risk-limited-1"]';
  assertIncludes(await text(limitedRow), "受限", "limited row check");
  assertIncludes(await text(limitedRow), "强制非流式并限制输入", "limited policy");

  await click('.pb-risk [data-status-filter="LIMITED"]');
  await page.wait("document.querySelectorAll('.pb-risk-table tbody tr.pb-risk-row').length === 1 && Boolean(document.querySelector('.pb-risk-row[data-abuse-id=\"risk-limited-1\"]'))");
  await click('.pb-risk [data-status-filter="ALL"]');
  await page.wait("document.querySelectorAll('.pb-risk-table tbody tr.pb-risk-row').length === 10");
  await fill('input[aria-label="搜索风控主体"]', "risky-user-1");
  await click(".pb-risk .pb-search-btn");
  await page.wait("document.querySelectorAll('.pb-risk-table tbody tr.pb-risk-row').length === 1 && Boolean(document.querySelector('.pb-risk-row[data-abuse-id=\"risk-limited-1\"]'))");
  await click(".pb-risk .pb-clear-search");
  await page.wait("document.querySelectorAll('.pb-risk-table tbody tr.pb-risk-row').length === 10");
  await fill('input[aria-label="搜索风控主体"]', "no-such-risk-entity");
  await click(".pb-risk .pb-search-btn");
  await waitText(".pb-risk .pb-empty-state", "没有符合条件的风控记录");
  await click(".pb-risk .pb-reset-filters");
  await page.wait("document.querySelectorAll('.pb-risk-table tbody tr.pb-risk-row').length === 10");
  await click('.pb-risk .tm-page-navigation button[aria-label="下一页"]');
  await page.wait("document.querySelector('.pb-risk .tm-page-navigation')?.innerText.includes('第 2 页') && document.querySelectorAll('.pb-risk-table tbody tr.pb-risk-row').length === 2");
  await click('.pb-risk .tm-page-navigation button[aria-label="上一页"]');
  await page.wait("document.querySelector('.pb-risk .tm-page-navigation')?.innerText.includes('第 1 页') && document.querySelectorAll('.pb-risk-table tbody tr.pb-risk-row').length === 10");

  const releaseTrigger = '.pb-risk-row[data-abuse-id="risk-limited-1"] .pb-release-btn';
  await activate(releaseTrigger);
  await waitFor(".pb-release-dialog[open]");
  await waitText(".pb-release-dialog", "解除限流确认");
  assertIncludes(await text(".pb-release-dialog"), "个人 · risky-user-1", "release subject");
  await pressKey("Escape", 27);
  await waitGone(".pb-release-dialog[open]");
  assert.ok(
    await page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(releaseTrigger)})`),
    "release dialog cancel restores focus",
  );
  await activate(releaseTrigger);
  await waitFor(".pb-release-dialog[open]");
  await click(".pb-confirm-release");
  await waitText("body > .account-toast[role=status]", "已解除限流");
  await waitGone(".pb-release-dialog[open]");
  await waitText(".pb-action-note", "已解除该主体的限流状态");
  await page.wait("document.querySelector('.pb-risk-row[data-abuse-id=\"risk-limited-1\"] .pb-status-pill')?.dataset.status === 'NORMAL' && !document.querySelector('.pb-release-btn')");
  await waitText('[data-risk-kpi="limited"] .pb-kpi-value', "0");
  await waitText('[data-risk-kpi="consecutive"] .pb-kpi-value', "2");
  assertIncludes(await text('[data-risk-kpi="consecutive"] .pb-kpi-sub'), "累计 2 次", "consecutive total after release");
  await waitText('[data-risk-kpi="daily-risk"] .pb-kpi-value', "¥0.35");
  await waitText('[data-risk-kpi="released"] .pb-kpi-value', "2");
  const releasePost = adminTrace.find(event => event.method === "POST" && event.path === "/abuse/risk-limited-1/release");
  assert.equal(releasePost.status, 200);
  assert.ok(releasePost.idempotencyKey);
  assert.equal(billing.admin.abuseRow("risk-limited-1").status, "NORMAL");
  await dismissToast();

  // Failure feedback and retry on the risk list.
  billing.admin.failOnce("GET /abuse", 503, "BILLING_UNAVAILABLE");
  await click(".pb-refresh");
  await waitText(".pb-risk-alert", "账务服务暂时不可用");
  await click(".pb-risk-alert .pb-retry");
  await waitGone(".pb-risk-alert");
  await page.wait("document.querySelectorAll('.pb-risk-table tbody tr.pb-risk-row').length === 10");

  // ---- Immediate permission revocation clears the page until authority returns ----
  await authDb.prepare(
    "UPDATE auth_platform_permission SET status='REVOKED', revoked_at=?, version=version+1 WHERE user_id=? AND permission='PLATFORM_PERMISSION_WRITE'",
  ).bind(Date.now(), adminUserId).run();
  await click(".pb-refresh");
  await waitText(".platform-billing-page > .pb-alert", "平台管理员权限已被撤销");
  assert.equal(await page.evaluate("Boolean(document.querySelector('.pb-risk'))"), false);
  assert.ok(adminTrace.some(event => event.status === 403 && event.code === "FORBIDDEN"));
  await authDb.prepare(
    "UPDATE auth_platform_permission SET status='ACTIVE', revoked_at=NULL, version=version+1 WHERE user_id=? AND permission='PLATFORM_PERMISSION_WRITE'",
  ).bind(adminUserId).run();
  await click(".platform-billing-page > .pb-alert .pb-retry");
  await waitFor(".pb-risk");
  await page.wait("document.querySelectorAll('.pb-risk-table tbody tr.pb-risk-row').length === 10");

  // ---- Overview responsive check and evidence screenshots ----
  await clickByText(".pb-tab", "毛利总览");
  await waitFor(".pb-overview");
  await waitFor('.pb-provider-row[data-provider="deepseek"]');
  await waitText(".pb-source-row .pb-source-badge", "月账单");
  for (const width of [1440, 390]) {
    await page.viewport(width, width === 390 ? 844 : 900);
    assert.ok(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "platform billing fits " + width + "px");
    await page.evaluate("scrollTo(0, 0)");
    await save("platform-billing-overview-" + width);
  }
  await page.viewport(1440, 900);
  console.log("PASS platform billing overview, statement estimate switch, orders/calls drawers, risk release, permission revocation and responsive layout");
}
