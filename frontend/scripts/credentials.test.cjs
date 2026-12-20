const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const source = readFileSync(require.resolve("../src/utils/credentials.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
const helpers = {};
vm.runInNewContext(outputText, { exports: helpers });

test("licence dates keep their printed day and reject impossible calendar dates", () => {
  assert.equal(helpers.credentialDate("2026-12-20"), "Dec 20, 2026");
  assert.equal(helpers.credentialDate("2026-12-20T00:00:00Z"), "Dec 20, 2026");
  assert.equal(helpers.credentialDate("2024-02-29"), "Feb 29, 2024");
  for (const value of [null, "", "2026-02-29", "2026-11-31", "2026-03-05Tbad"]) {
    assert.equal(helpers.credentialDate(value), "—");
  }
});

test("profiles never fill missing data with sample credentials or a default active status", () => {
  assert.equal(helpers.profileCredentials({}).length, 0);
  const rows = helpers.profileCredentials({ licence_number: "A", certifications: ["CPR", { name: "Aid", number: "42" }] });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].expiry, "—");
  assert.equal(rows[1].title, "CPR");
  assert.equal(rows[2].number, "42");
  for (const value of [null, "Inactive", "inactive - full time", "Employee", "Terminated"]) {
    assert.equal(helpers.isActiveEmployment(value), false);
  }
  assert.equal(helpers.isActiveEmployment("Active - Full Time"), true);
  assert.equal(helpers.isActiveEmployment("active"), true);
});
