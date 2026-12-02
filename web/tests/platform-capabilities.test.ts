import assert from "node:assert/strict";
import test from "node:test";
import config from "../vite.config.ts";
import schemas from "../../contracts/unified-account/schemas.json" with { type: "json" };

test("the console offers exactly the twelve individually grantable platform capabilities", () => {
  const values: string[] = JSON.parse(config.define!.__AUTH_PLATFORM_CAPABILITIES__ as string);
  assert.deepEqual(values, schemas.$defs.PlatformCapability.enum);
  assert.equal(values.length, 12);
  assert.equal(new Set(values).size, 12);
  assert.ok(values.every(value => /^[A-Z]+(?:_[A-Z]+)*$/.test(value)));
});
