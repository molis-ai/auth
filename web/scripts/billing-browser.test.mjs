// Run the built Auth Worker and page in Chrome against an isolated Billing contract fixture.
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compatibilityDate, webAssetConfig } from "../../worker/scripts/environment.mjs";
import { initializeLocalRuntime } from "../../worker/scripts/local-runtime.mjs";
import { billingBrowserFixture } from "./billing-browser-fixture.mjs";
import { assertStateHover } from "./console-interaction-checks.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { Miniflare, Response: WorkerResponse, convertV4MiniflareOptions } = createRequire(new URL("../../worker/package.json", import.meta.url))("miniflare");
assert.ok(process.env.MOLIS_WORK_SOURCE, "Set MOLIS_WORK_SOURCE to a checkout with the built Chrome test kit");
const workSource = resolve(process.env.MOLIS_WORK_SOURCE);
const load = (source, file) => import(pathToFileURL(join(source, file)).href);
const { ChromeHarness } = await load(workSource, "packages/test-kit/dist/browser/index.js");
const { acquireSlot } = await load(workSource, "scripts/machine-slot.mjs");
await acquireSlot("browser", { label: "Auth subscription browser checks" });

const evidence = process.env.AUTH_BROWSER_EVIDENCE_DIR
  ? resolve(process.env.AUTH_BROWSER_EVIDENCE_DIR)
  : mkdtempSync(join(tmpdir(), "auth-billing-browser-evidence-"));
mkdirSync(evidence, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "auth-billing-chrome-"));
const secret = () => randomBytes(32).toString("base64url");
const shared = secret();
const phones = ["13800000991", "13800000992"];
const trace = [];
const adminTrace = [];
const tenantDetails = [];
const applicationErrors = [];
const prefix = "/api/account/billing";
const adminPrefix = "/api/account/platform/billing";
let origin, runtime, browser, page, auth, unavailable, identity;
let useMissingBinding = () => false;
let holdResponse;
let handlerError;
const billing = billingBrowserFixture(
  init => identity.fetch("https://auth.internal/internal/v1/subjects/verify", init),
  shared,
  init => identity.fetch("https://auth.internal/internal/v1/platform/billing/authorize", init),
);

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    const body = [];
    for await (const part of req) body.push(part);
    const billing = url.pathname.startsWith(prefix + "/");
    const admin = url.pathname.startsWith(adminPrefix + "/");
    if (/^\/api\/account\/tenants\/[^/]+$/.test(url.pathname) && req.method === "GET") {
      tenantDetails.push(decodeURIComponent(url.pathname.split("/").at(-1)));
    }
    const target = billing && useMissingBinding(url) ? unavailable : auth;
    if (billing || admin) {
      assert.ok(req.headers.cookie, "billing request carried the browser session");
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers["x-molis-internal-secret"], undefined);
      if (req.method !== "GET") {
        assert.ok(req.headers["x-csrf-token"]);
        assert.ok(req.headers["idempotency-key"]);
      }
    }
    const response = await target.fetch(url.href, {
      method: req.method, headers: req.headers, redirect: "manual",
      ...(body.length && { body: Buffer.concat(body) }),
    });
    const result = Buffer.from(await response.arrayBuffer());
    if (billing) {
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("authorization"), null);
      assert.equal(response.headers.get("x-molis-internal-secret"), null);
      const payload = JSON.parse(result.toString());
      assert.doesNotMatch(result.toString(), /"(?:accessToken|refreshToken|idToken)"\s*:/);
      const event = {
        method: req.method, path: url.pathname.slice(prefix.length),
        ownerKind: url.searchParams.get("ownerKind"),
        ownerId: url.searchParams.get("ownerId"),
        cursor: url.searchParams.get("cursor"),
        status: response.status, code: payload.error?.code,
      };
      trace.push(event);
      await holdResponse?.(event);
    }
    if (admin) {
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("authorization"), null);
      assert.equal(response.headers.get("x-molis-internal-secret"), null);
      const text = result.toString();
      const payload = JSON.parse(text);
      assert.doesNotMatch(text, /"(?:accessToken|refreshToken|idToken)"\s*:/);
      adminTrace.push({
        method: req.method,
        path: url.pathname.slice(adminPrefix.length),
        query: url.search,
        status: response.status,
        code: payload.error?.code,
        idempotencyKey: req.headers["idempotency-key"] ?? null,
        requestBody: body.length ? JSON.parse(Buffer.concat(body).toString()) : null,
      });
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(result);
  } catch (error) {
    handlerError = error;
    res.writeHead(500).end("Isolated QA unavailable");
  }
});

function workerModules(source, ...modules) {
  const modulesRoot = join(source, "worker/rust");
  return {
    modulesRoot,
    modules: [...modules.map(path => ({ type: "ESModule", path: join(modulesRoot, path) })),
      { type: "ESModule", path: join(modulesRoot, "build/index.js") },
      { type: "CompiledWasm", path: join(modulesRoot, "build/index_bg.wasm") }],
  };
}
function holdNext(predicate) {
  let reached, release;
  const arrived = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  holdResponse = event => {
    if (!predicate(event)) return;
    holdResponse = undefined;
    reached();
    return gate;
  };
  return {
    wait: () => Promise.race([arrived, new Promise((_, reject) =>
      setTimeout(() => reject(Error("The selected Billing response did not reach the gate")), 6000).unref())]),
    release,
  };
}

try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  origin = "http://127.0.0.1:" + server.address().port;
  const bindings = {
    MOLIS_ENVIRONMENT: "test", MOLIS_INTERNAL_SECRET: shared,
    AUTH_ORIGIN: origin, PROVIDER_STATE_KEY: secret(),
    AUTH_WEB_CLIENT_ID: "molis-auth-web-local", AUTH_WEB_SESSION_KEY: secret(),
    TENANT_CREATION_POLICY: "SELF_SERVICE",
    AUTH_TEST_ADMISSION: JSON.stringify({ emails: [], phones: phones.map(phone => "+86" + phone) }),
    UNIFIED_ACCOUNT_CONFIG: JSON.stringify({
      environmentId: "unified-local", kind: "TEST", authOrigin: origin,
      deliveryMode: "MOCK", providerMode: "MOCK",
    }),
  };
  const authWorker = {
    ...workerModules(root, "src/runtime/entrypoint.js", "src/runtime/internal-transport.js"),
    compatibilityDate, bindings, d1Databases: { DB: "auth-billing-browser" },
    durableObjects: { PASSWORD_KDF: { className: "PasswordKdf", useSQLite: true } },
  };
  const assets = webAssetConfig(join(root, "web/dist"));
  runtime = new Miniflare(convertV4MiniflareOptions({
    d1Persist: false,
    workers: [
      {
        ...authWorker, name: "auth",
        serviceBindings: {
          WORK_SUBSCRIPTION: async request => {
            assert.equal(request.url, "https://work.internal/internal/subscription/lifecycle");
            assert.equal(request.method, "POST");
            assert.equal(request.headers.get("x-molis-internal-secret"), shared);
            assert.equal(request.headers.get("authorization"), null);
            assert.equal(request.headers.get("cookie"), null);
            const { ownerKind, ownerId, noticeId } = await request.json();
            assert.ok(["USER", "TENANT"].includes(ownerKind) && ownerId);
            assert.equal(noticeId, undefined);
            return WorkerResponse.json({
              state: "none", notice: null, noticeId: null, acknowledged: false,
              expiresAt: null, cleanupAt: null, usedBytes: (ownerKind === "USER" ? 12 : 80) * 1024 ** 3,
            });
          },
          BILLING: async request => {
            const reply = await billing.fetch(request);
            return new WorkerResponse(await reply.arrayBuffer(), { status: reply.status, headers: reply.headers });
          },
        },
        assets: { ...assets, routerConfig: { has_user_worker: true } },
      },
      { ...authWorker, name: "without-billing" },
      {
        name: "verify-fixture", compatibilityDate, modules: true,
        script: `export default { fetch: (request, env) => env.AUTH.fetch(request) }`,
        serviceBindings: { AUTH: { name: "auth", entrypoint: "AuthInternal" } },
      },
    ],
  }));
  const authDb = await runtime.getD1Database("DB", "auth");
  await initializeLocalRuntime({ env: { DB: authDb } });
  const run = (db, sql, ...params) => db.prepare(sql).bind(...params).run();
  const first = (db, sql, ...params) => db.prepare(sql).bind(...params).first();
  await run(authDb, "UPDATE auth_environment SET kind='TEST',auth_origin=?", origin);
  await run(authDb, "UPDATE auth_client SET allowed_origins=?", JSON.stringify([origin]));
  await run(authDb, "UPDATE auth_client SET redirects=?", JSON.stringify([origin + "/account/callback"]));
  auth = { fetch: (url, options) => runtime.dispatchFetch(url, options) };
  unavailable = await runtime.getWorker("without-billing");
  identity = await runtime.getWorker("verify-fixture");
  browser = await ChromeHarness.start(profile, { extraArgs: ["--use-mock-keychain", "--password-store=basic"] });
  page = await browser.page();
  const captureError = (event, sessionId) => {
    if (sessionId === page.sessionId) applicationErrors.push(event.type ?? "uncaught");
  };
  browser.on("Runtime.exceptionThrown", captureError);
  browser.on("Runtime.consoleAPICalled", (event, sessionId) => {
    if (event.type === "error") captureError(event, sessionId);
  });
  await page.command("Runtime.enable");
  await page.command("Page.enable");
  await page.command("Emulation.setTimezoneOverride", { timezoneId: "Asia/Shanghai" });
  await page.viewport(1440, 900);
  await page.command("Page.navigate", { url: origin + "/login" });

  function includes(selector, text) {
    return `Boolean(document.querySelector(${JSON.stringify(selector)})?.innerText.includes(${JSON.stringify(text)}))`;
  }
  const waitText = (selector, text) => page.wait(includes(selector, text));
  const click = async (label, selector = "button") => {
    const button = `[...document.querySelectorAll(${JSON.stringify(selector)})].find(button =>
      button.innerText.trim() === ${JSON.stringify(label)} && !button.disabled && button.getClientRects().length)`;
    await page.wait(`Boolean(${button})`);
    await page.evaluate(`{
      document.querySelector('[data-billing-click]')?.removeAttribute('data-billing-click');
      (${button}).dataset.billingClick = '';
    }`);
    await page.click("[data-billing-click]");
  };
  const nav = (label) => click(label, ".console-tabs button");
  const panel = ".billing-panel";
  const dialog = ".billing-dialog[open]";
  const interval = async (value) => {
    const selector = `.billing-segmented button[data-interval="${value}"]`;
    await page.wait(`Boolean(document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled)`);
    await page.click(selector);
  };
  const openHistoryTab = async (prefixText) => {
    const button = `[...document.querySelectorAll('.billing-tab')].find(button =>
      button.innerText.trim().startsWith(${JSON.stringify(prefixText)}) && !button.disabled && button.getClientRects().length)`;
    await page.wait(`Boolean(${button})`);
    await page.evaluate(`{
      document.querySelector('[data-billing-tab]')?.removeAttribute('data-billing-tab');
      (${button}).dataset.billingTab = '';
    }`);
    await page.click("[data-billing-tab]");
  };
  const selectLedger = async (name) => {
    const button = `[...document.querySelectorAll('.billing-rail-item')].find(button =>
      button.querySelector('.billing-rail-name')?.innerText.trim() === ${JSON.stringify(name)})`;
    await page.wait(`Boolean(${button})`);
    await page.evaluate(`(${button}).click()`);
  };
  const save = name => page.screenshot(join(evidence, name + ".png"));
  const checkout = ".billing-checkout-bar";
  const seatForm = ".billing-seats .billing-seat-form";
  const planCard = id => `.billing-plan-card[data-plan-id=${JSON.stringify(id)}]`;
  const planCount = count => page.wait(`document.querySelectorAll('.billing-plan-grid > .billing-plan-card').length === ${count}`);
  const checkCatalogLayout = async (screenshot, count) => {
    await planCount(count);
    for (const width of [1366, 390]) {
      await page.viewport(width, 900);
      const layout = await page.evaluate(`(() => {
        const catalog = document.querySelector(".billing-catalog");
        const grid = catalog.querySelector(".billing-plan-grid");
        const cards = [...grid.children];
        const footer = catalog.querySelector(".billing-checkout-bar");
        const fits = [catalog, ...cards, ...(footer ? [footer] : [])].every(element =>
          element.getBoundingClientRect().right <= document.documentElement.clientWidth + 1 &&
          element.scrollWidth <= element.clientWidth + 1 &&
          element.scrollHeight <= element.clientHeight + 1
        );
        return { columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length, fits };
      })()`);
      assert.equal(layout.columns, width > 640 ? Math.min(count, 2) : 1);
      assert.ok(layout.fits, "plan cards and checkout fit at " + width + "px");
      if (screenshot) {
        await page.evaluate("document.querySelector('.billing-catalog').scrollIntoView({block: 'center'})");
        await save(`${screenshot}-${width}`);
      }
    }
    await page.viewport(1440, 900);
  };
  const checkSeatSelectLayout = async (width) => {
    await page.wait("Boolean(document.querySelector('.billing-seat-form select'))");
    const layout = await page.evaluate(`(() => {
      const region = document.querySelector(".billing-seat-form");
      const label = region.querySelector(".billing-plan-select");
      const text = document.createRange();
      text.selectNodeContents(label.querySelector("span"));
      const textBox = text.getBoundingClientRect();
      const selectBox = label.querySelector("select").getBoundingClientRect();
      const labelBox = label.getBoundingClientRect();
      const regionBox = region.getBoundingClientRect();
      return {
        lines: text.getClientRects().length,
        aligned: textBox.right <= selectBox.left + 1 &&
          textBox.top < selectBox.bottom && selectBox.top < textBox.bottom,
        fits: selectBox.right <= labelBox.right + 1 && labelBox.left >= regionBox.left - 1 &&
          labelBox.right <= regionBox.right + 1 && region.scrollWidth <= region.clientWidth + 1 &&
          regionBox.right <= document.documentElement.clientWidth + 1,
      };
    })()`);
    const context = `${seatForm} at ${width}px`;
    assert.equal(layout.lines, 1, context + " label stays on one line");
    assert.ok(layout.aligned, context + " label and select stay side by side");
    assert.ok(layout.fits, context + " stays within the available width");
  };
  const checkResponsiveSeatSelect = async () => {
    for (const width of [1366, 540, 390]) {
      await page.viewport(width, 900);
      await checkSeatSelectLayout(width);
    }
    await page.viewport(1440, 900);
  };
  const assertAbsent = async (selector) => assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), false);
  const waitToast = async (message, dismiss = true) => {
    await waitText("body > .account-toast[role=status]", message);
    await assertAbsent(".billing-notice");
    await assertAbsent(".billing-panel dialog[open]");
    if (dismiss) {
      await page.click(".account-toast-close");
      await assertAbsent(".account-toast");
    }
  };
  const waitReady = () => page.wait("Boolean(document.querySelector('.billing-header button:enabled'))");
  const tip = 'body > .info-tip-bubble[role="tooltip"]';
  const tipTrigger = label => `.info-tip-trigger[aria-label=${JSON.stringify(label)}]`;
  const availableTip = tipTrigger("什么是可用积分");
  const reservedTip = tipTrigger("什么是进行中任务暂扣");
  const seatTip = tipTrigger("什么是团队席位");
  const ledgerTip = tipTrigger("什么是积分流水");
  const pointAt = (selector, block = "center") => page.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    element.scrollIntoView({ block: ${JSON.stringify(block)}, behavior: "instant" });
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  const hoverTip = async (selector, block) => {
    await page.command("Input.dispatchMouseEvent", { type: "mouseMoved", ...await pointAt(selector, block) });
  };
  const expectTip = async (selector, message) => {
    await waitText(tip, message);
    assert.ok(await page.evaluate(`(() => {
      const bubbles = document.querySelectorAll(${JSON.stringify(tip)});
      const trigger = document.querySelector(${JSON.stringify(selector)});
      const bubble = bubbles[0];
      const { left, top, right, bottom, width, height } = bubble.getBoundingClientRect();
      return bubbles.length === 1 && trigger.getAttribute("aria-expanded") === "true" &&
        trigger.getAttribute("aria-describedby") === bubble.id &&
        left >= 15 && top >= 15 && right <= document.documentElement.clientWidth - 15 &&
        bottom <= innerHeight - 15 && bubble === document.elementFromPoint(left + width / 2, top + height / 2);
    })()`), "one visible tooltip stays within the viewport and is linked to its button");
  };
  const pressKey = async (key, code) => {
    for (const type of ["keyDown", "keyUp"]) {
      await page.command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code });
    }
  };
  const tap = async (selector) => {
    await page.command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [await pointAt(selector)] });
    await page.command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const balanceLayout = (selector) => page.evaluate(`(() => {
    const strip = document.querySelector(${JSON.stringify(selector)});
    const origin = strip.getBoundingClientRect();
    return [...strip.children].map(child => {
      const { x, y, width, height } = child.getBoundingClientRect();
      return [x - origin.x, y - origin.y, width, height];
    });
  })()`);
  const currentOrder = billing.latest;
  const login = async (phone) => {
    await run(authDb, "UPDATE auth_rate_bucket SET expires_at=0");
    await page.wait("Boolean(document.querySelector('.auth-entry input[autocomplete=username]'))");
    await click("手机验证");
    await page.fill("input[type=tel]", phone);
    await click("继续");
    await page.wait("Boolean(document.querySelector('input[autocomplete=one-time-code]'))");
    const delivery = await first(authDb, "SELECT credential FROM auth_mock_delivery WHERE destination=? ORDER BY created_at DESC LIMIT 1", "+86" + phone);
    await page.fill("input[autocomplete=one-time-code]", delivery.credential);
    await click("验证");
    await waitText(".console-tabs", "个人资料");
    await page.wait("Boolean(document.querySelector('.profile-identity'))");
    return (await first(authDb, "SELECT user_id FROM auth_user_phone WHERE canonical_phone=?", "+86" + phone)).user_id;
  };
  const logout = async () => {
    await page.click('[aria-label="账号菜单"]');
    await click("退出登录");
    await page.wait("Boolean(document.querySelector('.auth-entry input[autocomplete=username]'))");
    await assertAbsent(panel);
  };
  const createTeam = async (name) => {
    await click("＋ 创建团队");
    await page.fill("#tenant-create-name", name);
    await click("创建", ".tenant-create-dialog button");
    await waitText(".tm-heading", name);
    return (await first(authDb, "SELECT id FROM auth_tenant WHERE name=?", name)).id;
  };

  const buyer = await login(phones[0]);
  await waitText(".profile-summary-grid", "套餐与积分");
  assert.equal(trace.length, 0, "login and profile never read Billing");
  useMissingBinding = () => true;
  await nav("订阅与账单");
  await waitText(".billing-panel > [role=alert]", "账务服务暂时不可用");
  await assertAbsent(".billing-credit");
  assert.ok(trace.some(item => item.code === "BILLING_UNAVAILABLE" && item.status === 503));
  await save("A11-missing-binding");
  await nav("个人资料");
  await page.wait("Boolean(document.querySelector('.profile-identity'))");
  const beforeTenantSetup = trace.length;
  await nav("团队");
  const managerTeam = await createTeam("账单验收团队");
  const otherTeam = await createTeam("独立账单团队");
  await waitText(".tm-tabs [aria-current]", "成员管理");
  assert.equal(trace.length, beforeTenantSetup);
  useMissingBinding = () => false;

  const initialBalance = holdNext(event => event.ownerKind === "USER" && event.path === "/credits/balance");
  const loadingLayouts = new Map();
  await nav("订阅与账单");
  try {
    await initialBalance.wait();
    await page.wait("Boolean(document.querySelector('.sk-billing-balance'))");
    for (const width of [1366, 390]) {
      await page.viewport(width, 900);
      await pointAt(".billing-balance");
      const boxes = await balanceLayout(".sk-billing-balance");
      assert.equal(boxes.length, 3, "the skeleton has one balance and two metrics");
      loadingLayouts.set(width, boxes);
      await save(`balance-skeleton-${width}`);
    }
  } finally {
    initialBalance.release();
  }
  await waitText(".billing-rail", "账单验收团队");
  await waitText(".billing-subscription", "暂无生效套餐");
  assert.doesNotMatch(await page.evaluate("document.querySelector('.billing-subscription').innerText"), /编辑历史|版本历史/);
  await waitText(".billing-balance h3", "可用积分");
  await waitText(".billing-credit", "0.00 积分");
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll(".billing-credit-mini > span")].map(label => label.textContent)`), ["本期额度", "本期已用"]);
  await assertAbsent(".billing-reserved-note");
  await assertAbsent(tip);
  for (const width of [1366, 390]) {
    await page.viewport(width, 900);
    await pointAt(".billing-balance");
    const loaded = await balanceLayout(".billing-credit-strip");
    const skeleton = loadingLayouts.get(width);
    assert.ok(loaded.every((box, index) => box.every((value, axis) =>
      Math.abs(value - skeleton[index][axis]) <= 1
    )), "balance columns and box sizes stay aligned at " + width + "px");
    await save(`balance-loaded-${width}`);
  }
  await page.viewport(1366, 900);
  await hoverTip(availableTip, "start");
  await expectTip(availableTip, "积分按订阅月发放");
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(tip)}).dataset.side`), "below");
  await hoverTip(tip);
  assert.ok(await page.evaluate(`document.querySelector(${JSON.stringify(tip)}).matches(":hover")`));
  await page.command("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  await page.wait(`!document.querySelector(${JSON.stringify(tip)})`);
  await waitReady();
  await page.evaluate("document.querySelector('.billing-header .billing-refresh').focus()");
  await pressKey("Tab", 9);
  await expectTip(availableTip, "换期时重置");
  await pressKey("Escape", 27);
  await page.wait(`!document.querySelector(${JSON.stringify(tip)})`);
  assert.ok(await page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(availableTip + '[aria-expanded=false]')})`));
  await page.viewport(1440, 900);
  await waitText(checkout, "10.00");
  await waitText(".billing-plan-limits", "腾出空间");
  await waitText(".billing-plan-limits", "12 GiB");
  await waitText(".billing-plan-limits", "历史版本");
  const ledgerBeforePayment = () => trace.filter(item => item.path === "/credits/ledger").length;
  assert.equal(ledgerBeforePayment(), 0, "orders do not fetch the ledger before it is opened");
  await openHistoryTab("积分流水");
  await waitText(".billing-ledger", "暂无流水");
  assert.equal(ledgerBeforePayment(), 1);
  await openHistoryTab("订单");
  await openHistoryTab("积分流水");
  await waitText(".billing-ledger", "暂无流水");
  assert.equal(ledgerBeforePayment(), 1, "an empty ledger counts as successfully loaded");
  await openHistoryTab("订单");
  console.log("PASS empty ledger is fetched once across tab changes");
  const personalPlan = planCard("work-personal-test");
  const personalPlus = planCard("work-personal-test-plus");
  await waitText(personalPlan, "个人空间 Pages 文档和 PPT 演示稿的编辑历史保留 30 天");
  await waitText(personalPlus, "个人空间 Pages 文档和 PPT 演示稿的编辑历史保留 90 天");
  await waitText(personalPlus, "用户固定版本不受该期限限制");
  await waitText(personalPlus, "连续编辑可能合并为一条历史记录，历史稿占用云空间");
  await waitText(".billing-segmented button[data-interval=YEAR]", "省 2 个月");
  assert.equal(await page.evaluate("document.querySelector('[data-interval=MONTH]').innerText.trim()"), "月付");
  assert.equal(await page.evaluate(includes(".billing-segmented", "¥")), false);
  await page.click(personalPlus);
  await waitText(checkout, "20.00");
  await waitText(".billing-checkout-meta", "个人测试套餐加强版");
  await waitText(".billing-checkout-meta", "每月 100.00 积分");
  assert.ok(await page.evaluate(`Boolean(document.querySelector('${personalPlus}[aria-checked=true][tabindex="0"]') &&
    document.querySelector('${personalPlan}[aria-checked=false][tabindex="-1"]'))`));
  await interval("YEAR");
  await waitText(personalPlan + " .billing-plan-price", "100.00");
  await waitText(personalPlus + " .billing-plan-price", "200.00");
  await waitText(personalPlus + " .billing-plan-price", "16.67/月");
  await waitText(checkout + " .billing-save-tag", "40.00");
  await waitText(".billing-checkout-meta", "年付");
  await checkCatalogLayout("catalog-personal", 2);
  await page.evaluate(`document.querySelector('${personalPlus}').dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowLeft', bubbles:true}))`);
  assert.ok(await page.evaluate(`document.activeElement === document.querySelector('${personalPlan}[aria-checked=true]')`));
  await interval("MONTH");
  await waitText(checkout, "10.00");
  await assertAbsent(checkout + " .billing-save-tag");
  const checkoutStart = trace.length;
  await click("创建订单");
  await waitText(dialog, "100.00 积分");
  await assertAbsent(".account-toast");
  const firstReads = trace.slice(checkoutStart);
  const firstPost = firstReads.findIndex(item => item.path === "/orders" && item.method === "POST");
  for (const path of ["/subscriptions", "/catalog/plans", "/credits/balance"]) {
    assert.ok(firstReads.slice(0, firstPost).some(item => item.path === path), path);
  }
  assert.ok(firstPost > 0);
  const firstOrder = currentOrder(buyer, "PENDING_PAYMENT");
  assert.equal(firstOrder.amountMinor, 1000);
  assert.equal(firstOrder.planId, "work-personal-test");
  assert.equal(firstOrder.interval, "MONTH");
  assert.equal(firstOrder.billingTimeZone, "Asia/Shanghai");
  assert.equal(currentOrder(buyer, "PAID"), null);
  assert.equal(firstOrder.servicePeriod, null);
  await waitText(".billing-subscription", "暂无生效套餐");
  await waitText(".billing-credit", "0.00 积分");
  await click("确认模拟支付", dialog + " button");
  await waitToast("支付成功");
  await waitText(".billing-credit", "100.00 积分");
  await waitText(".billing-subscription", "UTC+08:00");
  await waitText(".billing-timeline-node.is-active", "个人空间 Pages 文档和 PPT 演示稿的编辑历史保留 30 天");
  await waitText(".billing-orders", "支付成功");
  await page.wait("document.querySelectorAll('.billing-plan-grid [role=radio]').length === 2");
  await waitText(personalPlan, "续费");
  await waitText(personalPlus, "升级");
  await checkCatalogLayout(null, 2);
  await page.click(personalPlus);
  await waitText(checkout, "月付全价");
  await waitText(checkout, "20.00");
  await waitText(checkout, "100.00 积分");
  await waitText(checkout, "支付成功立即生效");
  await click("核对升级权益");
  await waitText(".billing-upgrade", "当前可用积分 100.00");
  assert.match(await page.evaluate("document.querySelector('.billing-upgrade').innerText"), /剩余约 \d+ 天/);
  await click("取消升级");
  await page.click(personalPlan);
  await waitText(checkout, "当前服务期结束时");
  const paid = currentOrder(buyer, "PAID");
  assert.equal(paid.servicePeriod.startsAt, paid.paidAt);
  const originalPaidThrough = await page.evaluate("document.querySelector('.billing-paid-through dd').innerText");
  assert.deepEqual(await page.evaluate(`(() => {
    const region = document.querySelector(".billing-orders");
    const actions = region ? [...region.querySelectorAll(".billing-order-actions")] : [];
    const refunds = actions.flatMap(action => [...action.querySelectorAll("button")])
      .filter(button => button.innerText.trim() === "申请退款");
    return {
      actions: actions.length,
      refunds: refunds.length,
      disabled: Boolean(refunds[0]?.disabled),
      note: refunds[0]?.closest(".billing-order-actions")?.querySelector(".billing-refund-note")?.innerText.trim() ?? "",
    };
  })()`), { actions: 1, refunds: 1, disabled: true, note: "已生效月份不可退" });
  await save("A02-personal-paid");
  const initialLedgerReads = trace.filter(item => item.path === "/credits/ledger").length;
  assert.equal(initialLedgerReads, 1, "order actions do not load the ledger again");
  await openHistoryTab("积分流水");
  await waitText(".billing-ledger", "发放");
  assert.equal(trace.filter(item => item.path === "/credits/ledger").length, initialLedgerReads + 1);
  await openHistoryTab("订单");
  const layout = await page.evaluate(`(() => {
    const table = document.querySelector('.billing-order-table');
    const heights = Array.from(table.querySelectorAll('tbody tr'), row => row.getBoundingClientRect().height);
    return { maxOrderRow: Math.max(...heights), maxContainer: table.getBoundingClientRect().height,
      sticky: getComputedStyle(table.querySelector('thead th')).position };
  })()`);
  assert.ok(layout.maxOrderRow <= 68, JSON.stringify(layout));
  assert.equal(layout.sticky, "sticky");
  console.log("BILLING_LAYOUT", JSON.stringify({ ...layout, defaultLedgerReads: 0, onDemandLedgerReads: 1 }));
  await page.command("Emulation.setTimezoneOverride", { timezoneId: "America/New_York" });
  await nav("个人资料");
  await nav("订阅与账单");
  await waitText(".billing-subscription", "America/New_York，UTC-");
  assert.equal(paid.billingTimeZone, "Asia/Shanghai");
  await page.command("Emulation.setTimezoneOverride", { timezoneId: "Asia/Shanghai" });
  await nav("个人资料");
  await nav("订阅与账单");
  await waitText(".billing-subscription", "UTC+08:00");
  console.log("PASS A02 personal monthly checkout, payment timestamp, ¥10 and 100 displayed points");

  await waitReady();
  await interval("YEAR");
  await click("创建续费订单");
  await waitText(dialog, "100.00");
  const renewal = currentOrder(buyer, "PENDING_PAYMENT");
  const deadline = await page.evaluate("document.querySelector('.billing-dialog dl > div:last-child dd').innerText");
  await click("关闭", dialog + " button");
  await logout();
  assert.equal(await login(phones[0]), buyer);
  await nav("订阅与账单");
  await page.wait("Boolean(document.querySelector('.billing-action-primary'))");
  const payPoint = await page.evaluate(`(() => {
    const button = document.querySelector('.billing-action-primary');
    button.scrollIntoView({block:"center"});
    const rect = button.getBoundingClientRect();
    return {x: rect.x + rect.width/2, y: rect.y + rect.height/2};
  })()`);
  await page.command("Input.dispatchMouseEvent", {type:"mouseMoved", ...payPoint});
  await page.wait("document.querySelector('.billing-action-primary')?.matches(':hover')");
  const control = await page.evaluate(`(() => {
    const style = getComputedStyle(document.querySelector('.billing-action-primary'));
    const luminance = rgb => rgb.match(/[0-9]+/g).slice(0,3).map(value => {
      const channel = Number(value)/255;
      return channel <= .04045 ? channel/12.92 : ((channel+.055)/1.055)**2.4;
    }).reduce((sum,channel,index) => sum + channel*[.2126,.7152,.0722][index],0);
    const values = [luminance(style.color), luminance(style.backgroundColor)].sort((a,b)=>b-a);
    return {contrast:(values[0]+.05)/(values[1]+.05), background:style.backgroundImage, filter:style.filter, opacity:style.opacity};
  })()`);
  assert.ok(control.contrast >= 4.5, JSON.stringify(control));
  assert.deepEqual([control.background,control.filter,control.opacity],["none","none","1"]);
  console.log("BILLING_HOVER", JSON.stringify(control));
  await click("继续付款");
  await waitText(dialog, renewal.id);
  assert.equal(await page.evaluate("document.querySelector('.billing-dialog dl > div:last-child dd').innerText"), deadline);
  assert.equal((currentOrder(buyer, "PENDING_PAYMENT")).paymentExpiresAt, renewal.paymentExpiresAt);
  await save("A04-resume-locked-quote");
  await click("关闭", dialog + " button");
  await waitReady();
  await click("创建续费订单");
  await waitText(dialog, "10.00");
  const monthlyRenewal = currentOrder(buyer, "PENDING_PAYMENT");
  assert.notEqual(monthlyRenewal.id, renewal.id);
  assert.equal(monthlyRenewal.amountMinor, 1000);
  await click("确认模拟支付", dialog + " button");
  await waitText(".billing-future", monthlyRenewal.id);
  await waitText(".billing-future", "编辑历史保留 30 天");
  await waitText(".billing-future", "用户固定版本不受该期限限制");
  await waitText(".billing-credit", "100.00 积分");
  assert.notEqual(await page.evaluate("document.querySelector('.billing-paid-through dd').innerText"), originalPaidThrough);
  await click("申请退款");
  await waitText(dialog, "退款将撤回本订单的下期服务");
  await waitText(dialog, "10.00");
  await save("A07-refund-confirm");
  const refundHover = await assertStateHover(page, ".billing-dialog[open] .billing-primary.is-danger", "danger");
  console.log("PASS Layer 5 refund keeps its red hover", JSON.stringify(refundHover.after));
  await click("确认退款", dialog + " button");
  await waitToast("已退款");
  await waitText(".billing-credit", "100.00 积分");
  await page.click(".billing-order:has([data-status=REFUNDED]) .billing-action-detail");
  await waitText(".billing-order-detail[open]", "退款金额");
  await pressKey("Escape", 27);
  assert.equal(await page.evaluate("document.querySelector('.billing-paid-through dd').innerText"), originalPaidThrough);
  await assertAbsent(".billing-future");
  await waitText(personalPlus, "升级");
  assert.equal((currentOrder(buyer, "REFUNDED")).id, monthlyRenewal.id);
  assert.equal((currentOrder(buyer, "PAID")).id, paid.id);
  await save("A07-refunded");
  console.log("PASS A07 renewal appears immediately, pre-start refund restores paid-through and preserves the active order and balance");

  await click("继续付款");
  await waitText(dialog, renewal.id);
  await click("确认模拟支付", dialog + " button");
  await waitText(".billing-future", renewal.id);
  assert.equal((currentOrder(buyer, "PAID")).id, renewal.id);

  // Verify switching to a team ledger directly inside the unified Billing Center left rail.
  await selectLedger("独立账单团队");
  await waitText(".billing-header h2", "独立账单团队");
  await waitText(".billing-credit", "0.00 积分");
  await waitText(checkout, "30.00");
  await waitText(".billing-plan-limits", "回收席位");
  await waitText(".billing-plan-limits", "80 GiB");
  await waitText(".billing-segmented .billing-save-tag", "年付优惠");
  await page.click(planCard("work-team-test-plus"));
  await interval("YEAR");
  await waitText(checkout, "630.00");
  await waitText(checkout + " .billing-save-tag", "90.00");
  await waitText(".billing-checkout-meta", "每月 50,000.00 积分");
  await click("创建订单");
  await waitText(dialog, "630.00");
  await assertAbsent(".account-toast");
  const alternateTeamOrder = currentOrder(otherTeam, "PENDING_PAYMENT");
  assert.equal(alternateTeamOrder.planId, "work-team-test-plus");
  assert.equal(alternateTeamOrder.interval, "YEAR");
  assert.equal(alternateTeamOrder.amountMinor, 63000);
  await waitText(dialog, "50,000.00 积分");
  await click("确认模拟支付", dialog + " button");
  await waitToast("支付成功", false);
  const toastVisibleAt = performance.now();
  await save("billing-payment-toast");
  await page.wait("!document.querySelector('.account-toast')", { timeoutMs: 6500 });
  assert.ok(performance.now() - toastVisibleAt >= 4_000, "payment toast stays visible before auto-dismiss");
  await waitText(".billing-credit", "50,000.00 积分");
  await page.wait("document.querySelectorAll('.billing-plan-grid [role=radio]').length === 1");
  await assertAbsent(planCard("work-team-test"));
  await waitText(planCard("work-team-test-plus"), "续费");
  await checkCatalogLayout(null, 1);
  await page.viewport(1366, 900);
  const activeRailBalance = '.billing-rail-item[aria-current=true] .billing-rail-cr';
  await waitText(activeRailBalance, "50,000.00 积分");
  await page.viewport(1366, 900);
  const railLayout = await page.evaluate(`(() => {
    const balance = document.querySelector(${JSON.stringify(activeRailBalance)});
    const rail = balance.closest(".billing-rail");
    const row = balance.closest(".billing-rail-sub").getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(balance);
    const bounds = text.getBoundingClientRect();
    return {
      width: rail.getBoundingClientRect().width,
      lines: text.getClientRects().length,
      fits: bounds.left >= row.left - 1 && bounds.right <= row.right + 1 && rail.scrollWidth <= rail.clientWidth + 1,
    };
  })()`);
  assert.deepEqual(railLayout, { width: 244, lines: 1, fits: true });
  const accountCopy = await page.evaluate(`[...document.querySelectorAll(".billing-rail, .billing-panel")]
    .map(region => region.innerText).join("\\n")`);
  assert.doesNotMatch(accountCopy, /\b(?:Credit|Cr)\b/i);
  await save("points-rail-1366");
  await page.viewport(1440, 900);
  await selectLedger("Molis 用户");
  await waitText(".billing-credit", "100.00 积分");
  await waitText(".billing-future", renewal.id);
  await waitText(".billing-future-locked", "已购买下期服务");
  await waitText(".billing-future-locked", "整笔退款");
  await assertAbsent(".billing-upgrade");
  await assertAbsent(checkout);
  await assertAbsent(".billing-plan-grid");

  // Keep a pending order while the fixture clock reaches its original deadline.
  await click("申请退款");
  await waitText(dialog, renewal.id);
  await click("确认退款", dialog + " button");
  await waitToast("已退款");
  await click("创建续费订单");
  await waitText(dialog, "10.00");
  const expiring = currentOrder(buyer, "PENDING_PAYMENT");
  billing.setClock(expiring.paymentExpiresAt);
  await click("确认模拟支付", dialog + " button");
  await waitText(".billing-panel > [role=alert]", "订单超时");
  await page.wait("Boolean(document.querySelector('.billing-order-status[data-status=EXPIRED]'))");
  assert.ok(trace.some(item => item.status === 409 && item.code === "ORDER_EXPIRED"));
  await page.evaluate("document.querySelector('.billing-order-status[data-status=EXPIRED]').scrollIntoView({block:'center'})");
  await save("A04-expired");
  console.log("PASS A04 logout/relogin, same quote and deadline, alternate pending order, 409 and expired list status");

  await nav("团队");
  await waitText(".tenant-directory", "账单验收团队");
  const selectTeam = async (name) => {
    const expression = `[...document.querySelectorAll('.tenant-choice')].find(button =>
      button.querySelector('.tenant-choice-name').innerText === ${JSON.stringify(name)})`;
    await page.wait(`Boolean(${expression})`);
    await page.evaluate(`(${expression}).click()`);
    await waitText(".tm-heading", name);
  };
  await selectTeam("账单验收团队");
  await click("套餐与账单");
  await waitText(".tm-heading", "账单验收团队");
  await waitText(".billing-catalog", "团队测试套餐加强版");
  await waitText(".billing-catalog", "云同步 50 GiB");
  assert.doesNotMatch(await page.evaluate("document.querySelector('.billing-catalog').innerText"), /版本历史|编辑历史|180 天|365 天/);
  await waitText(".billing-seats", "开通含席位的团队套餐后可分配席位");
  const teamHover = await assertStateHover(page, ".billing-catalog .billing-primary.is-team", "team");
  console.log("PASS Layer 5 team purchase keeps its blue hover", JSON.stringify(teamHover.after));
  await checkCatalogLayout("catalog-my-team", 2);
  await interval("YEAR");
  await click("创建订单");
  await waitText(dialog, "300.00");
  await click("确认模拟支付", dialog + " button");
  await waitToast("支付成功");
  await waitText(".billing-credit", "500.00 积分");
  await waitText(".billing-orders", "支付成功");
  await waitText(".billing-subscription", "已付至");
  const teamPaidThrough = await page.evaluate("document.querySelector('.billing-paid-through dd').innerText");
  const teamAnnual = currentOrder(managerTeam, "PAID");
  assert.equal(teamAnnual.amountMinor, 30000);
  assert.equal(teamAnnual.interval, "YEAR");
  assert.deepEqual(await page.evaluate(`(() => {
    const region = document.querySelector(".billing-orders");
    const actions = region ? [...region.querySelectorAll(".billing-order-actions")] : [];
    const refunds = actions.flatMap(action => [...action.querySelectorAll("button")])
      .filter(button => button.innerText.trim() === "申请退款");
    return {
      actions: actions.length,
      refunds: refunds.length,
      disabled: Boolean(refunds[0]?.disabled),
      note: refunds[0]?.closest(".billing-order-actions")?.querySelector(".billing-refund-note")?.innerText.trim() ?? "",
    };
  })()`), { actions: 1, refunds: 1, disabled: true, note: "已生效月份不可退" });
  const teamBase = planCard("work-team-test");
  const teamPlus = planCard("work-team-test-plus");
  await waitText(teamBase, "续费");
  await waitText(teamPlus, "升级");
  await page.click(teamPlus);
  await click("核对升级权益");
  await waitText(".billing-upgrade", "完整月度额度 50,000.00");
  await waitText(".billing-upgrade", "当前可用积分 500.00");
  assert.match(await page.evaluate("document.querySelector('.billing-upgrade').innerText"), /剩余约 \d+ 个月 \d+ 天/);
  const createdOrders = () => trace.filter(event => event.path === "/orders" && event.method === "POST").length;
  const priorOrders = createdOrders();
  billing.setReserved(managerTeam, 1);
  await click("确认创建升级订单");
  await waitText(".billing-panel > [role=alert]", "请重新核对后下单");
  await waitText(".billing-upgrade", "当前可用积分 499.00");
  await assertAbsent(dialog);
  assert.equal(createdOrders(), priorOrders);
  billing.setReserved(managerTeam, 0);
  await page.click(teamBase);
  await save("A09-manager");
  await waitText(".billing-subscription", "云同步 50 GiB");
  await waitText(".billing-subscription", "已购套餐约定保留 180 天版本历史，团队通用文档编辑历史尚未开放");
  await waitText(".billing-seats", "已分配 0 / 1 席位");
  billing.setReserved(managerTeam, 80);
  await click("刷新账单");
  await waitText(".billing-credit", "420.00 积分");
  await waitText(".billing-reserved-note", "进行中任务暂扣 80.00 积分");
  await page.viewport(1366, 900);
  await hoverTip(reservedTip);
  await expectTip(reservedTip, "仍有效的本期余额");
  await save("balance-reserved-tip-1366");
  await hoverTip(ledgerTip);
  await expectTip(ledgerTip, "团队普通成员");
  assert.ok(await page.evaluate(`!document.querySelector(${JSON.stringify(ledgerTip)}).closest('[role=tablist]')`));
  await pressKey("Escape", 27);
  await page.wait(`!document.querySelector(${JSON.stringify(tip)})`);
  await page.viewport(390, 900);
  await page.command("Emulation.setTouchEmulationEnabled", { enabled: true });
  await tap(seatTip);
  await expectTip(seatTip, "席位会自动回收");
  await save("seat-tip-390");
  await tap(seatTip);
  await page.wait(`!document.querySelector(${JSON.stringify(tip)})`);
  await tap(seatTip);
  await expectTip(seatTip, "团队云同步");
  await tap(".billing-seats .billing-card-head .billing-pill");
  await page.wait(`!document.querySelector(${JSON.stringify(tip)})`);
  await page.command("Emulation.setTouchEmulationEnabled", { enabled: false });
  await page.viewport(1440, 900);
  await waitReady();
  billing.setReserved(managerTeam, 0);
  await click("刷新账单");
  await waitText(".billing-credit", "500.00 积分");
  await assertAbsent(".billing-reserved-note");
  console.log("PASS balance metrics match the skeleton, reservations are conditional, and infotips work with hover, keyboard and touch");
  await checkResponsiveSeatSelect();
  console.log("PASS plan selection, keyboard navigation, pricing, order, single-plan renewal and responsive layout");
  const chooseSeat = async () => {
    await page.wait("Boolean(document.querySelector('.billing-seats select option[value=" + JSON.stringify(buyer) + "]'))");
    await page.evaluate(`(() => {
      const select = document.querySelector('.billing-seats select');
      select.value = ${JSON.stringify(buyer)};
      select.dispatchEvent(new Event('change'));
    })()`);
    await click("分配席位", ".billing-seats button");
    await waitToast("席位已分配");
    await waitText(".billing-seats", "已分配 1 / 1 席位");
  };
  await chooseSeat();
  await waitText(".billing-seats", "当前席位已满");
  await assertAbsent(".billing-seat-form");
  await click("回收", ".billing-seats button");
  await waitText(".billing-seats dialog", "新的共享积分消耗");
  await click("确认回收", ".billing-seats dialog button");
  await waitToast("席位已回收");
  await waitText(".billing-seats", "已分配 0 / 1 席位");
  await chooseSeat();
  await waitReady();
  await interval("MONTH");
  await click("创建续费订单");
  await waitText(dialog, "30.00");
  const teamPending = currentOrder(managerTeam, "PENDING_PAYMENT");
  await click("关闭", dialog + " button");
  await waitReady();

  const hold = holdNext(event => event.ownerId === managerTeam && event.path === "/credits/balance");
  await click("刷新账单");
  await hold.wait();
  const nextBalance = holdNext(event => event.ownerId === otherTeam && event.path === "/credits/balance");
  await selectTeam("独立账单团队");
  await waitText(".tm-heading", "独立账单团队");
  await nextBalance.wait();
  await assertAbsent(".billing-credit");
  hold.release();
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  await assertAbsent(".billing-credit");
  assert.equal(await page.evaluate(includes(panel, teamPending.id)), false);
  nextBalance.release();
  await waitText(".billing-credit", "50,000.00 积分");
  await selectTeam("账单验收团队");
  await waitText(".billing-credit", "500.00 积分");
  await waitReady();

  useMissingBinding = url => url.pathname.endsWith("/credits/balance");
  await click("刷新账单");
  await waitText(".billing-balance [role=alert]", "账务服务暂时不可用");
  await waitText(".billing-subscription", "已付至");
  await assertAbsent(".billing-credit");
  await waitReady();
  await save("A11-balance-retry");
  useMissingBinding = () => false;
  const retryTraceStart = trace.length;
  await click("重试余额");
  await waitText(".billing-credit", "500.00 积分");
  await waitReady();
  assert.deepEqual(trace.slice(retryTraceStart).map(item => item.path), ["/credits/balance"]);
  await run(authDb, "UPDATE auth_tenant SET status='DISABLED' WHERE id=?", managerTeam);
  await click("刷新账单");
  await waitText(".tm-billing-body .billing-readonly-banner", "该团队已停用");
  await page.wait(`Boolean(document.querySelector('.tm-billing-body .billing-orders [title="${teamPending.id}"]'))`);
  assert.ok(trace.some(item => item.code === "TENANT_DISABLED" && item.status === 403));
  await nav("个人资料");
  await nav("团队");
  await selectTeam("账单验收团队");
  await waitText(".tm-heading", "已停用");
  const disabledDetailFromTeam = tenantDetails.length;
  await click("套餐与账单");
  await waitText(".tm-billing-body .billing-readonly-banner", "该团队已停用");
  await waitText(".tm-billing-body .billing-subject-row .billing-pill:last-child", "所有者 · 只读");
  await page.wait(`Boolean(document.querySelector('.tm-billing-body .billing-orders [title="${teamPending.id}"]'))`);
  assert.ok(tenantDetails.slice(disabledDetailFromTeam).includes(managerTeam));
  await assertAbsent(".tm-billing-body .billing-order-actions");
  await openHistoryTab("积分流水");
  await waitText('.tm-billing-body .billing-ledger[aria-label="积分流水"]', "发放");
  await click("账单中心全屏查看 →");
  await waitText(".billing-rail-item[aria-current=true]", "账单验收团队");
  console.log("PASS disabled owner opens read-only history from My Teams and expands the same ledger");
  await waitText(".billing-readonly-banner", "该团队已停用");
  await waitText(".billing-subject-row .billing-pill:last-child", "所有者 · 只读");
  await page.wait(`Boolean(document.querySelector('.billing-orders [title="${teamPending.id}"]'))`);
  await waitText(".billing-subscription .billing-card-head", "已停用");
  await waitText(".billing-seats", "已分配 1 / 1 席位");
  await assertAbsent(".billing-seat-form");
  await assertAbsent(".billing-seat-row button");
  assert.equal(await page.evaluate(includes(".billing-subscription", "管理员可在当前服务期到期前提前续购")), false);
  await assertAbsent(checkout);
  await assertAbsent(".billing-order-actions");
  await openHistoryTab("积分流水");
  await waitText(".billing-ledger", "发放");
  await save("disabled-owner-ledger");
  // Reenter with a cached directory and confirm the disabled selection needs no detail query.
  await nav("个人资料");
  await nav("订阅与账单");
  const disabledDetailStart = tenantDetails.length;
  await selectLedger("账单验收团队");
  await page.wait(`Boolean(document.querySelector('.billing-orders [title="${teamPending.id}"]'))`);
  assert.equal(tenantDetails.slice(disabledDetailStart).includes(managerTeam), false);
  assert.equal(await page.evaluate(includes('.billing-rail-item[aria-current=true]', '账单验收团队')), true);
  console.log("PASS disabled owner can reopen history and points ledger without order controls");
  await run(authDb, "UPDATE auth_tenant SET status='ACTIVE' WHERE id=?", managerTeam);
  await nav("团队");
  await selectTeam("账单验收团队");
  await click("套餐与账单");
  await waitText(".billing-credit", "500.00 积分");
  await waitText(".billing-subscription", "已付至");
  assert.equal(await page.evaluate("document.querySelector('.billing-paid-through dd').innerText"), teamPaidThrough);
  await click("成员管理");
  await page.wait("Boolean(document.querySelector('.tm-table-wrap').getClientRects().length)");
  await assertAbsent(panel);
  console.log("PASS A11 missing binding, local balance retry, disable/restore and late team response");

  // Keep a real member and administrator on the same team for the visibility checks.
  await run(authDb, "UPDATE auth_tenant_membership SET role='MEMBER' WHERE tenant_id=? AND user_id=?", managerTeam, buyer);
  await run(authDb, "INSERT INTO auth_user(id,display_name,status,created_at,updated_at) VALUES ('fixture-colleague','验收同事','ACTIVE',0,0)");
  await run(authDb, "INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at) VALUES ('fixture-coworker',?,'fixture-colleague','OWNER','ACTIVE',0)", managerTeam);
  billing.useCredit(managerTeam, buyer, "my-work-task");
  billing.useCredit(managerTeam, "fixture-colleague", "other-work-task");
  await nav("个人资料");
  await nav("团队");
  await selectTeam("账单验收团队");
  const memberTraceStart = trace.length;
  await click("套餐与账单");
  await waitText(".billing-credit", "498.00 积分");
  async function expandUsageRows(count) {
    // The fixture prepends consumption entries. Reference IDs appear only in expanded details.
    for (let index = 1; index <= count; index++) {
      const row = `.billing-ledger tr:nth-child(${index} of .billing-entry)`;
      await waitText(row, "消费 · -1.00 积分");
      await page.click(row + ' .task-toggle[aria-expanded="false"]');
      await waitText(row + ':has([aria-expanded="true"]) + .call-line', "关联编号");
    }
  }
  await expandUsageRows(1);
  await waitText(".billing-ledger", "my-work-task");
  await waitText(".billing-ledger", "-1.00 积分");
  await waitText(".billing-tabs", "我的团队积分用量");
  await waitText(".billing-seats", "你已获得团队席位");
  await assertAbsent(".billing-seat-list");
  assert.equal(await page.evaluate(includes(panel, "other-work-task")), false);
  assert.equal(await page.evaluate(includes(panel, "发放")), false);
  assert.equal(await page.evaluate(includes(panel, teamPending.id)), false);
  await assertAbsent(".billing-orders");
  await assertAbsent(checkout);
  await waitText(".billing-catalog h3", "套餐说明");
  await waitText(".billing-plan-card.is-readonly", "月付");
  await waitText(".billing-plan-card.is-readonly", "年付省");
  await waitText(".billing-plan-card.is-readonly", "1 个团队席位");
  await assertAbsent(".billing-plan-grid button");
  await assertAbsent(".billing-plan-radio");
  await assertAbsent(".billing-catalog .billing-segmented");
  await checkCatalogLayout("catalog-member", 2);
  assert.equal(trace.slice(memberTraceStart).some(item => item.path.startsWith("/orders")), false);
  await page.viewport(390, 900);
  assert.ok(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"));
  await save("A09-member-390");
  await page.evaluate("document.querySelector('.billing-balance').scrollIntoView({block:'start'})");
  await save("A09-member-credit-390");
  await page.viewport(1440, 900);
  await run(authDb, "UPDATE auth_tenant_membership SET status='LEFT',ended_at=? WHERE tenant_id=? AND user_id=?", Date.now(), managerTeam, buyer);
  await click("刷新账单");
  await waitText(".billing-panel > [role=alert]", "无法访问");
  await assertAbsent(".billing-credit");
  assert.ok(trace.some(item => item.ownerId === managerTeam && item.status === 404));
  await logout();
  const admin = await login(phones[1]);
  assert.notEqual(admin, buyer);
  await nav("订阅与账单");
  await waitText(".billing-credit", "0.00 积分");
  assert.equal(await page.evaluate(includes(panel, paid.id)), false);
  await run(authDb, "INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at) VALUES ('fixture-admin',?,?,'ADMIN','ACTIVE',0)", managerTeam, admin);
  await nav("团队");
  await selectTeam("账单验收团队");
  await click("套餐与账单");
  await waitText(planCard("work-team-test-plus"), "升级");
  await waitText(planCard("work-team-test"), "续费");
  await openHistoryTab("积分流水");
  await expandUsageRows(2);
  await waitText(".billing-ledger", "other-work-task");
  await waitText(".billing-ledger", "my-work-task");
  await waitText(".billing-ledger", "其他成员");
  assert.equal(await page.evaluate(includes(".billing-ledger", "fixture-colleague")), false);
  await waitText(".billing-ledger", "发放");
  await openHistoryTab("订单");
  await click("继续付款");
  await waitText(dialog, teamPending.id);
  await click("确认模拟支付", dialog + " button");
  await waitText(".billing-future", teamPending.id);
  await waitText(".billing-future", "已购套餐约定保留 180 天版本历史，团队通用文档编辑历史尚未开放");
  assert.equal(billing.order(teamPending.id).status, "PAID");
  await click("申请退款");
  await waitText(dialog, teamPending.id);
  billing.setClock(teamPending.servicePeriod.startsAt);
  await click("确认退款", dialog + " button");
  await waitText(".billing-panel > [role=alert]", "当前不可退款");
  assert.ok(trace.some(item => item.code === "ORDER_NOT_REFUNDABLE" && item.status === 409));
  await waitText(".billing-timeline-node.is-active", "月付");
  await waitText(".billing-catalog", "创建续费订单");
  await waitText(teamPlus, "升级");
  await assertAbsent(dialog);
  await assertAbsent(".billing-future-locked");
  assert.equal(billing.order(teamPending.id).status, "PAID");
  console.log("PASS A09 member-only usage, admin ledger and former member order; A07 service-start refusal");

  await waitReady();
  await run(authDb, "UPDATE auth_tenant_membership SET role='MEMBER' WHERE tenant_id=? AND user_id=?", managerTeam, admin);
  billing.useCredit(managerTeam, admin, "my-work-after-downgrade");
  const downgradeTraceStart = trace.length;
  await click("刷新账单");
  await waitText(".tm-heading p", "成员 ·");
  await waitText('.tenant-choice[aria-current=true] span:last-child', "成员 · 正常");
  await expandUsageRows(1);
  await waitText(".billing-ledger", "my-work-after-downgrade");
  await waitText(".billing-seats", "你暂未获得可使用的团队席位");
  await waitReady();
  assert.ok(trace.slice(downgradeTraceStart).some(item => item.path === "/orders" && item.status === 403));
  await assertAbsent(".billing-orders");
  await assertAbsent(checkout);
  assert.equal(await page.evaluate(includes(panel, "other-work-task")), false);
  assert.equal(await page.evaluate(includes(panel, "发放")), false);
  assert.equal(await page.evaluate(includes(panel, teamPending.id)), false);
  await page.evaluate("document.querySelector('.billing-ledger').scrollIntoView({block:'center'})");
  await save("A09-role-downgraded");
  await click("成员管理");
  await page.wait("document.querySelector('.tm-self')?.closest('tr')?.cells[2].innerText === '成员'");
  await assertAbsent(".tm-tools .tm-primary");
  console.log("PASS A09 open billing panel clears order controls and unrelated ledger on role downgrade");

  await run(authDb, "UPDATE auth_tenant SET status='DISABLED' WHERE id=?", managerTeam);
  await nav("订阅与账单");
  await selectLedger("账单验收团队");
  await waitText(".billing-panel > [role=alert]", "团队已停用");
  await assertAbsent(".billing-orders");
  await assertAbsent(".billing-credit");
  await nav("团队");
  await selectTeam("账单验收团队");
  await click("套餐与账单");
  await waitText(".tm-card [role=alert]", "仅团队所有者和管理员");
  await assertAbsent(panel);
  await assertAbsent(".tm-topbar-action");
  await run(authDb, "UPDATE auth_tenant_membership SET role='ADMIN' WHERE tenant_id=? AND user_id=?", managerTeam, admin);
  await nav("个人资料");
  await nav("团队");
  await selectTeam("账单验收团队");
  await click("套餐与账单");
  await waitText(".tm-billing-body .billing-readonly-banner", "该团队已停用");
  await page.wait(`Boolean(document.querySelector('.billing-orders [title="${teamPending.id}"]'))`);
  await assertAbsent(".billing-order-actions");
  console.log("PASS disabled team hides history for MEMBER and keeps history for ADMIN");

  // The console link preserves a disabled team even when its entry is on page two.
  for (let index = 0; index < 20; index++) {
    const id = "0-browser-ledger-" + index;
    await run(authDb, "INSERT INTO auth_tenant(id,name,status,managed_by,created_at,managed_at,updated_at) VALUES (?,?,'ACTIVE',?,0,0,0)", id, "验收分页团队 " + index, admin);
    await run(authDb, "INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at) VALUES (?,?,?,'OWNER','ACTIVE',0)", "member-" + id, id, admin);
  }
  await nav("个人资料");
  await nav("团队");
  await waitText(".tenant-directory", "验收分页团队");
  assert.equal(await page.evaluate(includes(".tenant-directory", "账单验收团队")), false);
  await click("加载更多团队");
  await selectTeam("账单验收团队");
  await click("套餐与账单");
  await page.wait(`Boolean(document.querySelector('.tm-billing-body .billing-orders [title="${teamPending.id}"]'))`);
  await click("账单中心全屏查看 →");
  await waitText(".billing-rail-item[aria-current=true]", "账单验收团队");
  await page.wait(`Boolean(document.querySelector('.billing-orders [title="${teamPending.id}"]'))`);
  console.log("PASS disabled team full-screen ledger resolves a team beyond the first directory page");


  billing.loadHistorySample(teamPending.id, admin);
  await click("刷新账单");
  await page.wait("document.querySelectorAll('.billing-order-table tbody tr').length === 20 && document.querySelectorAll('.billing-seat-list tbody tr').length === 25");
  await click("加载更多订单");
  await page.wait("document.querySelectorAll('.billing-order-table tbody tr').length >= 25");
  await page.click(".billing-order-table tbody .billing-action-detail");
  await waitText(".billing-order-detail[open]", "qa-load-order-24");
  await page.evaluate("Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{writeText:async value => { window.__copiedBillingOrder = value; }}})");
  await click("复制订单号", ".billing-order-detail button");
  await waitText(".account-toast", "已复制订单号");
  assert.equal(await page.evaluate("window.__copiedBillingOrder"), "qa-load-order-24");
  await pressKey("Escape", 27);
  await openHistoryTab("积分流水");
  await page.wait("document.querySelectorAll('.billing-ledger-table tbody tr').length === 20");
  for (const count of [40,50]) {
    await click("加载更多流水");
    await page.wait(`document.querySelectorAll('.billing-ledger-table tbody tr').length >= ${count}`);
  }
  const dense = {};
  for (const width of [1440,1024,860,390]) {
    await page.viewport(width, width === 390 ? 844 : 900);
    dense[width] = await page.evaluate(`(() => {
      const measure = selector => {
        const region = document.querySelector(selector);
        return {height:region.getBoundingClientRect().height, sticky:getComputedStyle(region.querySelector('thead th')).position,
          row:Math.max(...[...region.querySelectorAll('tbody tr')].map(el=>el.getBoundingClientRect().height))};
      };
      return {overflow:document.documentElement.scrollWidth-innerWidth, ledger:measure('.billing-ledger-table'), seats:measure('.billing-seat-list')};
    })()`);
    assert.equal(dense[width].overflow, 0);
    for (const table of [dense[width].ledger, dense[width].seats]) {
      assert.ok(table.height <= 440 && table.row <= 56 && table.sticky === "sticky", JSON.stringify(dense[width]));
    }
  }
  console.log("BILLING_DENSE", JSON.stringify(dense));
  await save("high-density-billing-390");

  const { runPlatformBillingBrowserScenario } = await import("./platform-billing-browser.mjs");
  await runPlatformBillingBrowserScenario({
    page, authDb, billing, adminTrace, evidence, save, pressKey, adminUserId: admin, origin,
  });
  writeFileSync(join(evidence, "platform-billing-admin-requests.json"), JSON.stringify(adminTrace, null, 2) + "\n");

  assert.ifError(handlerError);
  assert.deepEqual(applicationErrors, []);
  console.log("PASS 0 uncaught JavaScript exceptions or console.error calls");
  writeFileSync(join(evidence, "billing-requests.json"), JSON.stringify(trace, null, 2) + "\n");
  console.log("Browser evidence " + evidence);
} catch (error) {
  if (page) {
    await page.screenshot(join(evidence, "billing-failure.png")).catch(() => {});
    console.error(await page.evaluate("document.querySelector('main')?.innerText").catch(() => ""));
  }
  writeFileSync(join(evidence, "billing-requests.json"), JSON.stringify(trace, null, 2) + "\n");
  throw handlerError ?? error;
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await runtime?.dispose();
  rmSync(profile, { recursive: true, force: true });
}
