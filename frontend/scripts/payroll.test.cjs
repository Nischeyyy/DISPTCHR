const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const source = readFileSync(require.resolve("../src/utils/payroll.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
const helpers = {};
vm.runInNewContext(outputText, { exports: helpers });

test("pay periods display the recorded calendar date even when an offset is present", () => {
  assert.equal(helpers.payDate("2026-06-01T00:00:00+05:00"), "6/1/2026");
  assert.equal(helpers.payDate("2026-06-01"), "6/1/2026");
  assert.equal(helpers.payDate(null), "Unavailable");
});

test("deductions stay itemized and legacy differences do not invent tax", () => {
  const row = { gross: 100, net: 85, deductions: [{ label: "Item", amount: 5 }] };
  const rows = helpers.payDeductions({ ...row, tax_withheld: 10 });
  assert.equal(rows[0].label, "Withholding");
  assert.equal(rows[1].label, "Item");
  assert.equal(helpers.payDeductions(row)[1].label, "Other deductions");
  assert.equal(helpers.payDeductions({ ...row, net: 95 }).length, 1);
});
