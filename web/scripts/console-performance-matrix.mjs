import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compatibilityDate, webAssetConfig } from "../../worker/scripts/environment.mjs";
import { checkConsoleInteractions } from "./console-interaction-checks.mjs";

export async function startConsoleBillingRuntime({ authRoot, billingRoot, authBindings }) {
  const { Miniflare, convertV4MiniflareOptions } = createRequire(new URL("../../worker/package.json", import.meta.url))("miniflare");
  function modules(source, extra = []) {
    const modulesRoot = join(source, "worker/rust");
    return {
      modulesRoot,
      modules: [...extra, "build/index.js", "build/index_bg.wasm"].map(path => ({
        type: path.endsWith(".wasm") ? "CompiledWasm" : "ESModule",
        path: join(modulesRoot, path),
      })),
    };
  }
  const runtime = new Miniflare(convertV4MiniflareOptions({
    d1Persist: false,
    workers: [
      {
        name: "auth", compatibilityDate,
        ...modules(authRoot, ["src/runtime/entrypoint.js", "src/runtime/internal-transport.js"]),
        bindings: authBindings,
        d1Databases: { DB: "console-matrix-auth" },
        durableObjects: { PASSWORD_KDF: { className: "PasswordKdf", useSQLite: true } },
        assets: { ...webAssetConfig(join(authRoot, "web/dist")), routerConfig: { has_user_worker: true } },
        serviceBindings: { BILLING: { name: "billing", entrypoint: "BillingInternal" } },
      },
      {
        name: "billing", compatibilityDate,
        ...modules(billingRoot, ["src/runtime/entrypoint.js"]),
        bindings: {
          MOLIS_ENVIRONMENT: authBindings.MOLIS_ENVIRONMENT,
          ENVIRONMENT_ID: "console-matrix-billing",
          AUTH_ORIGIN: authBindings.AUTH_ORIGIN,
          MOLIS_INTERNAL_SECRET: authBindings.MOLIS_INTERNAL_SECRET,
        },
        d1Databases: { DB: "console-matrix-billing" },
        serviceBindings: { AUTH: { name: "auth", entrypoint: "AuthInternal" } },
      },
    ],
  }));
  try {
    const db = await runtime.getD1Database("DB", "billing");
    const { applySchema, sqlFile } = await import(pathToFileURL(join(billingRoot, "worker/tests/d1-fixture.ts")));
    await applySchema(db);
    await db.batch((await sqlFile("seeds/local-test-plans.sql")).map(sql => db.prepare(sql)));
    return {
      env: { DB: await runtime.getD1Database("DB", "auth") },
      fetch: async request => runtime.dispatchFetch(request.url, {
        method: request.method,
        headers: [...request.headers.entries()],
        body: request.body ? await request.arrayBuffer() : undefined,
        redirect: "manual",
      }),
      dispose: () => runtime.dispose(),
    };
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}

export async function measureConsoleRoutes({ page, origin, evidence, teamId, governedTeamId, login = false, liveBilling = false }) {
  const outcomes = [];
  const interactions = [];
  const routes = login ? [["login", ".auth-entry input[autocomplete=username]"]] : [
    ["account", ".profile-page"],
    ["security", ".security-method"],
    ["tenants", ".tenant-members"],
    ["pending", ".pending-page"],
    ["subscriptions", liveBilling ? ".billing-panel .billing-plan-card" : ".billing-panel", teamId],
    ["users", ".pu-user-item"],
    ["platform-tenants", ".pt-workbench-inner", governedTeamId],
    ["audit", ".pa-table tbody tr", governedTeamId],
    ["applications", ".applications-detail-inner .pc-list tbody tr"],
    ["role-policies", ".platform-role-policies .role-policy-table tbody tr"],
  ];
  await page.command("Page.enable");
  await page.command("Network.enable");
  await page.command("Network.setCacheDisabled", { cacheDisabled: true });
  const injection = await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `
    (() => {
      window.__perfRoutes = {cls: 0, shifts: [], boxes: {}, falseMethods: 0, emptyBilling: 0, active: 0};
      const sample = window.__perfRoutes;
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) {
          sample.cls += entry.value;
          sample.shifts.push({value:entry.value,sources:entry.sources.map(source => {
            const node = source.node;
            return {tag:node?.tagName, classes:String(node?.className ?? "").slice(0,160),
              before:source.previousRect.toJSON(), after:source.currentRect.toJSON()};
          })});
        }
      }).observe({type:"layout-shift", buffered:true});
      const request = window.fetch.bind(window);
      window.fetch = (...args) => {
        sample.active++;
        return request(...args).finally(() => sample.active--);
      };
      const sampleLayout = () => {
        for (const [key, selector] of [["shell",".sk-shell"],["page",".console-shell .sk-root"],["billing",".billing-directory-detail"],["content",".console-shell main, .entry-login-content"]]) {
          const element = document.querySelector(selector);
          if (!element) continue;
          const {x,y,width,height} = element.getBoundingClientRect();
          if (!sample.boxes[key]) sample.boxes[key] = {x,y,width,height};
          if (key === "billing" && height < 200) sample.emptyBilling++;
        }
        if (document.querySelector(".security-method") && sample.active &&
            [...document.querySelectorAll(".security-method-status")].every(el => el.textContent.includes("未绑定")))
          sample.falseMethods++;
        if (!sample.completed) requestAnimationFrame(sampleLayout);
      };
      requestAnimationFrame(sampleLayout);
    })();` });
  const viewportSizes = [[1440,900],[1024,768],[860,900],[390,844]];
  async function measure(name, selector, path, width, height, latency) {
    const url = new URL(path, origin);
    url.searchParams.set("check", "matrix-" + latency + "-" + width);
    await page.command("Page.navigate", { url: url.href });
    try {
      await page.wait(`location.pathname === ${JSON.stringify(url.pathname)} && new URLSearchParams(location.search).get("check") === ${JSON.stringify(url.searchParams.get("check"))} && Boolean(document.querySelector(${JSON.stringify(selector)})) && window.__perfRoutes?.active === 0`,
        { timeoutMs: 7000 });
      const values = await page.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({
        ...window.__perfRoutes, overflow: document.documentElement.scrollWidth - innerWidth,
        railHeight: document.querySelector(".tenant-page .collection-list, .platform-tenants-page .pt-rail, .billing-rail")?.getBoundingClientRect().height ?? null
      }))))`);
      await page.evaluate("window.__perfRoutes.completed = true");
      outcomes.push({route:name,width,height,latency,...values});
      if (latency && [1440,390].includes(width)) await page.screenshot(join(evidence, `matrix-${name}-${width}.png`));
      if (!latency && width === 1440) {
        await page.command("Page.bringToFront");
        interactions.push({route:name, ...await checkConsoleInteractions(page)});
        writeFileSync(join(evidence, login ? "login-interactions.json" : "console-interactions.json"), JSON.stringify(interactions, null, 2) + "\n");
      }
    } catch (error) {
      outcomes.push({route:name,width,height,latency,error:String(error.message).slice(0,280)});
    }
    writeFileSync(join(evidence, login ? "login-performance-matrix.json" : "console-performance-matrix.json"), JSON.stringify(outcomes, null, 2) + "\n");
  }
  try {
    for (const latency of [0, 200]) {
      await page.command("Network.emulateNetworkConditions", {
        offline:false, latency, downloadThroughput:-1, uploadThroughput:-1,
      });
      for (const [width,height] of viewportSizes) {
        await page.viewport(width,height);
        for (const [name,selector,subject] of routes) {
          const query = new URLSearchParams({page:name});
          if (subject) query.set("subject",subject);
          await measure(name,selector,login ? "/login" : "/console?" + query,width,height,latency);
        }
      }
    }
    console.log("PERF_MATRIX", outcomes.length, "console samples recorded");
    assert.equal(interactions.length, routes.length);
    for (const route of interactions) {
      assert.deepEqual(route.failures, [], `Layer 5 ${route.route} interaction failures`);
    }
    if (liveBilling) {
      for (const sample of outcomes) {
        assert.ifError(sample.error);
        assert.ok(sample.cls < (sample.width === 1440 ? 0.03 : 0.05), JSON.stringify(sample));
        assert.equal(sample.falseMethods, 0);
        assert.equal(sample.emptyBilling, 0);
        assert.equal(sample.overflow, 0);
        if (sample.width === 390 && ["tenants", "platform-tenants", "subscriptions"].includes(sample.route)) {
          assert.ok(sample.railHeight > 0 && sample.railHeight <= 280, JSON.stringify(sample));
        }
      }
    }
  } finally {
    await page.command("Network.emulateNetworkConditions", {
      offline:false, latency:0, downloadThroughput:-1, uploadThroughput:-1,
    });
    await page.command("Network.setCacheDisabled", { cacheDisabled:false });
    await page.command("Page.removeScriptToEvaluateOnNewDocument", { identifier:injection.identifier });
    await page.viewport(1440,900);
  }
}
