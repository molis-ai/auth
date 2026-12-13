import assert from "node:assert/strict";
import { test } from "node:test";
import { effectScope, ref } from "vue";
import { allowedGrants, canEditPolicies, cloneGrants, lockReason, policyDiff } from "../src/features/role-policy/policy-rules.ts";
import type { Capability, PolicyScope } from "../src/features/role-policy/types.ts";
import { matchesPermission, policyPageSizes, usePolicyPage } from "../src/features/role-policy/use-policy-page.ts";

const invite: Capability = {
  code: "team.member.invite", name: "邀请与移除普通成员", description: "发送入队邀请",
  allowDisabled: false, supportsSelf: false, guards: ["no-member-manage", "no-self"],
};

test("Work personal capabilities stay enabled while team grants remain editable", () => {
  const project: Capability = { ...invite, code: "work.project.create", name: "创建项目", guards: ["self-all"] };
  assert.deepEqual(allowedGrants(project, "SELF"), ["ALL"]);
  assert.match(lockReason(project, "SELF"), /个人云空间必须保留/);
  assert.deepEqual(allowedGrants(project, "ADMIN"), ["NONE", "ALL"]);
  assert.equal(lockReason(project, "ADMIN"), "");
});

test("permission pages reset when the size, module or search changes", () => {
  const lifecycle = effectScope();
  const capabilities = ref(Array.from({ length: 8 }, (_, index) => ({ ...invite, code: String(index) })));
  const module = ref("team-management");
  const search = ref("");
  const { page, size, pages, rows } = lifecycle.run(() => usePolicyPage(capabilities, [module, search]))!;
  assert.deepEqual(policyPageSizes, [5, 10, 20]);
  assert.equal(rows.value.length, 8);
  size.value = 5;
  assert.equal(pages.value, 2);
  page.value++;
  assert.deepEqual(rows.value.map(item => item.code), ["5", "6", "7"]);
  for (const change of [() => { module.value = "subscription-management"; }, () => { search.value = "入队"; }]) {
    page.value = 2;
    change();
    assert.equal(page.value, 1);
  }
  page.value = 2;
  size.value = 20;
  assert.equal(page.value, 1);
  assert.equal(rows.value.length, 8);
  assert.equal(matchesPermission(invite, search.value), true);
  assert.equal(matchesPermission(invite, invite.code), false);
  lifecycle.stop();
});

test("platform grant editing keeps read-only access, protected grants and discarded drafts separate", () => {
  assert.equal(canEditPolicies(["APPLICATION_READ"]), false);
  assert.equal(canEditPolicies(["APPLICATION_WRITE"]), false);
  assert.equal(canEditPolicies(["APPLICATION_READ", "APPLICATION_WRITE"]), true);
  assert.deepEqual(allowedGrants(invite, "MEMBER"), ["NONE"]);
  assert.deepEqual(allowedGrants(invite, "ADMIN"), ["NONE", "ALL"]);
  const scope: PolicyScope = {
    scopeId: "team-management", name: "团队管理", description: "团队成员",
    capabilities: [invite], policyVersion: 1,
    grants: { [invite.code]: { OWNER: "ALL", ADMIN: "ALL", MEMBER: "NONE", SELF: "NONE" } },
  };
  const draft = cloneGrants(scope.grants);
  draft[invite.code].ADMIN = "NONE";
  assert.deepEqual(policyDiff(scope, draft), [{ capability: invite, role: "ADMIN", before: "ALL", after: "NONE" }]);
  assert.deepEqual(policyDiff(scope, cloneGrants(scope.grants)), []);
});
