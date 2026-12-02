import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export async function checkConsoleDensity({ page, db, origin, click, actor, teamId, evidence }) {
  const cte = count => "WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM numbers WHERE n<" + count + ") ";
  const now = Date.now();
  const defaultSession = await db.prepare(
    "SELECT client_id,created_seq,user_epoch FROM auth_login_session WHERE user_id=? AND revoked_at IS NULL ORDER BY last_active_at DESC LIMIT 1",
  ).bind(actor).first();
  const app = await db.prepare(
    "SELECT application_id,environment_id FROM auth_client WHERE client_id='qa-auth-client'",
  ).first();
  const result = {};
  async function open(route, selector, subject) {
    const params = new URLSearchParams({page:route,check:"density-" + route});
    if (subject) params.set("subject",subject);
    await page.command("Page.navigate", { url: origin + "/console?" + params });
    await page.wait(`new URLSearchParams(location.search).get("check") === ${JSON.stringify("density-" + route)} && Boolean(document.querySelector(${JSON.stringify(selector)}))`);
  }
  async function measure(label, selector, expectedRows, maxHeight, maxRow = Infinity) {
    await page.wait(`document.querySelectorAll(${JSON.stringify(selector + " tbody tr")}).length >= ${expectedRows}`);
    result[label] = {};
    for (const [width, height] of [[1440,900],[1024,768],[860,900],[390,844]]) {
      await page.viewport(width,height);
      const sample = await page.evaluate(`(() => {
        const region = document.querySelector(${JSON.stringify(selector)});
        const rows = [...region.querySelectorAll("tbody tr")];
        return { rows:rows.length, height:region.getBoundingClientRect().height,
          maxRow:Math.max(...rows.map(row=>row.getBoundingClientRect().height)),
          header:getComputedStyle(region.querySelector("thead th")).position,
          documentOverflow:document.documentElement.scrollWidth-innerWidth };
      })()`);
      assert.equal(sample.documentOverflow,0, label + " page overflow at " + width);
      assert.equal(sample.header,"sticky",label + " header at " + width);
      assert.ok(sample.height <= maxHeight + 1, JSON.stringify({label,width,...sample}));
      assert.ok(sample.maxRow <= maxRow, JSON.stringify({label,width,...sample}));
      result[label][width] = sample;
    }
    writeFileSync(join(evidence,"console-density.json"),JSON.stringify(result,null,2)+"\n");
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:"start"})`);
    await page.screenshot(join(evidence,"dense-" + label + "-390.png"));
    await page.viewport(1440,900);
    await page.screenshot(join(evidence,"dense-" + label + "-1440.png"));
  }
  async function paginate(id, table) {
    const menu = "#" + id;
    const rows = table + " tbody tr:not([data-collection-status])";
    const controls = menu + " ~ nav";
    const firstRow = () => page.evaluate("document.querySelector(" + JSON.stringify(rows) + ").textContent");
    await page.wait("document.querySelectorAll(" + JSON.stringify(rows) + ").length === 10");
    const original = await firstRow();
    await page.click(controls + " [aria-label=下一页]");
    await page.wait("document.querySelector(" + JSON.stringify(controls) + ")?.textContent.includes('第 2 页')");
    assert.notEqual(await firstRow(),original);
    assert.ok(await page.evaluate("document.querySelectorAll(" + JSON.stringify(rows) + ").length <= 10"));
    await page.click(controls + " [aria-label=上一页]");
    assert.equal(await firstRow(),original);
    for (const size of [20,50]) {
      await page.click("[popovertarget=" + id + "]");
      await page.click(menu + " button:nth-child(" + (size === 20 ? 2 : 3) + ")");
      await page.wait("document.querySelector(" + JSON.stringify("[popovertarget="+id+"]") + ")?.textContent.includes('" + size + "') && !document.querySelector(" + JSON.stringify("[popovertarget="+id+"]") + ").disabled && document.querySelectorAll("+JSON.stringify(rows)+").length > 10");
      assert.ok(await page.evaluate("document.querySelectorAll("+JSON.stringify(rows)+").length <= "+size));
    }
    return controls;
  }
  const summary = JSON.stringify(Array.from({length:5},(_,i) => origin + "/account/density-callback-" + i));
  await db.batch([
    db.prepare(cte(100) + `INSERT INTO auth_login_session
      (id,user_id,client_id,authenticated_at,last_active_at,absolute_expires_at,user_epoch,created_seq)
      SELECT 'perf-density-session-'||n,?,?,? - n,? - n,? + 7776000000 - n,?,? FROM numbers`)
      .bind(actor,defaultSession.client_id,now,now,now,defaultSession.user_epoch,defaultSession.created_seq),
    db.prepare(cte(28) + "INSERT INTO auth_user(id,display_name,status,created_at,updated_at) SELECT 'perf-density-user-'||n,'压测成员 '||n,'ACTIVE',0,0 FROM numbers"),
    db.prepare(cte(28) + `INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at)
      SELECT 'perf-density-member-'||n,?,'perf-density-user-'||n,'MEMBER','ACTIVE',0 FROM numbers`).bind(teamId),
    db.prepare(cte(15) + `INSERT INTO auth_client(id,client_id,application_id,client_type,environment_id,allowed_origins,redirects)
      SELECT 'perf-density-client-'||n,'perf-density-client-'||n,?,'WEB',?,?,? FROM numbers`)
      .bind(app.application_id,app.environment_id,JSON.stringify([origin]),summary),
    db.prepare(cte(150) + `INSERT INTO auth_management_audit
      (id,actor_user_id,client_id,tenant_id,operation,target_type,target_id,outcome,request_id,occurred_at)
      SELECT 'perf-density-audit-'||n,?,?,?,'tenant.platform-transfer-owner','TENANT',?,
        'SUCCESS','perf-density-audit-request-'||n,? - n FROM numbers`).bind(actor,defaultSession.client_id,teamId,teamId,now),
    db.prepare(`INSERT INTO auth_management_audit
      (id,actor_user_id,client_id,tenant_id,operation,target_type,target_id,outcome,request_id,occurred_at)
      VALUES ('perf-density-audit-denied',?,?,?,'permission.set','USER',?,'DENIED','perf-density-denied',?)`).bind(actor,defaultSession.client_id,teamId,actor,now),
    db.prepare(cte(20) + `INSERT INTO auth_tenant_invitation
      (id,tenant_id,target_kind,target_user_id,inviter_membership_id,status,created_at,expires_at)
      SELECT 'perf-density-invite-'||n,?,'USER',?,
        (SELECT id FROM auth_tenant_membership WHERE tenant_id=? AND user_id=? AND status='ACTIVE'),
        'PENDING',?,? FROM numbers`).bind(teamId,actor,teamId,actor,now,now+600_000),
    db.prepare(cte(12) + `INSERT INTO auth_tenant(id,name,created_at,status,managed_by,managed_at,updated_at)
      SELECT 'perf-density-transfer-team-'||n,'压测移交团队 '||n,?,'ACTIVE','qa-auth-target',?,? FROM numbers`).bind(now,now,now),
    db.prepare(cte(12) + `INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at)
      SELECT 'perf-density-transfer-owner-'||n,'perf-density-transfer-team-'||n,'qa-auth-target','OWNER','ACTIVE',? FROM numbers
      UNION ALL SELECT 'perf-density-transfer-member-'||n,'perf-density-transfer-team-'||n,?,'MEMBER','ACTIVE',? FROM numbers`).bind(now,actor,now),
    db.prepare(cte(12) + `INSERT INTO auth_ownership_transfer
      (id,tenant_id,from_membership_id,to_membership_id,status,created_at,expires_at)
      SELECT 'perf-density-transfer-'||n,'perf-density-transfer-team-'||n,'perf-density-transfer-owner-'||n,
        'perf-density-transfer-member-'||n,'PENDING',?,? FROM numbers`).bind(now,now+600_000),

  ]);
  try {
    await open("security",".security-method");
    await click("登录会话");
    await measure("sessions",".login-session-table-wrap",100,460,56);
    await open("platform-tenants","#pt-member-heading",teamId);
    await paginate("platform-member-size", ".pt-card[aria-labelledby=pt-member-heading]");
    await measure("members",".pt-card[aria-labelledby=pt-member-heading] .console-table-wrap",30,360,56);
    await open("applications",".app-rail-item");
    const appName = await db.prepare("SELECT name FROM auth_application WHERE id=?").bind(app.application_id).first();
    await page.evaluate(`(() => {
      const item = [...document.querySelectorAll(".app-rail-item")].find(node => node.querySelector(".app-rail-name")?.textContent === ${JSON.stringify(appName.name)});
      item.click();
    })()`);
    await page.wait("document.querySelector('.pc-list')?.textContent.includes('perf-density-client-')");
    await paginate("platform-client-size", ".pc-list");
    await measure("clients",".pc-list",15,440,68);
    await open("audit",".pa-card .pa-table tbody tr",teamId);
    const auditNav = await paginate("platform-audit-size", ".pa-card .pa-table-wrap");
    const seen = new Set();
    for (let index = 1; index <= 3; index++) {
      if (index > 1) await page.click(auditNav + " [aria-label=下一页]");
      await page.wait("document.querySelector(" + JSON.stringify(auditNav) + ")?.textContent.includes('第 " + index + " 页')");

      const keys = await page.evaluate("[...document.querySelectorAll('.pa-table tbody tr')].map(row => row.dataset.eventId)");
      assert.equal(keys.length, 50);
      for (const id of keys) { assert.ok(id && !seen.has(id)); seen.add(id); }
    }
    assert.equal(seen.size,150);
    await measure("audit",".pa-card .pa-table-wrap",50,620);
    await page.click(".pa-filter-pill:last-child");
    await page.wait("Boolean(document.querySelector('tr[data-event-id=perf-density-audit-denied]'))");
    assert.ok(await page.evaluate("[...document.querySelectorAll('.pa-table tbody tr')].every(row => row.textContent.includes('已拒绝'))"));
    for (const [w,h] of [[1440,900],[390,844]]) {
      await page.viewport(w,h);
      await page.evaluate("document.querySelector('.pa-table-toolbar').scrollIntoView({block:'start'})");
      await page.evaluate("document.querySelector('.pa-table .pa-pill.is-danger').scrollIntoView({block:'nearest',inline:'nearest'})");
      await page.screenshot(join(evidence,"audit-denied-"+w+".png"));
      await page.click("tr[data-event-id=perf-density-audit-denied] .pa-time-main");
      await page.wait("Boolean(document.querySelector('.ad-drawer:modal'))");
      await page.screenshot(join(evidence,"audit-drawer-"+w+".png"));
      await page.click(".ad-close");
    }
    await page.viewport(1440,900);
    await open("pending",".pending-table");
    await measure("invitations",".pending-table[aria-label=待处理团队邀请]",20,440);
    await measure("transfers",".pending-table[aria-label=待处理所有权移交]",12,440);
    console.log("CONSOLE_DENSITY " + JSON.stringify(result));
  } finally {
    await db.batch([
      db.prepare("DELETE FROM auth_tenant_invitation WHERE id LIKE 'perf-density-invite-%'"),
      db.prepare("DELETE FROM auth_ownership_transfer WHERE id LIKE 'perf-density-transfer-%'"),
      db.prepare("DELETE FROM auth_tenant_membership WHERE id LIKE 'perf-density-transfer-%'"),
      db.prepare("DELETE FROM auth_tenant WHERE id LIKE 'perf-density-transfer-team-%'"),
      db.prepare("DELETE FROM auth_management_audit WHERE id LIKE 'perf-density-audit-%'"),
      db.prepare("DELETE FROM auth_client WHERE id LIKE 'perf-density-client-%'"),
      db.prepare("DELETE FROM auth_tenant_membership WHERE id LIKE 'perf-density-member-%'"),
      db.prepare("DELETE FROM auth_user WHERE id LIKE 'perf-density-user-%'"),
      db.prepare("DELETE FROM auth_login_session WHERE id LIKE 'perf-density-session-%'"),
    ]);
  }
}
