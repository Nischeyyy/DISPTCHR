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

function loadModule(path, bindings) {
  const exports = {};
  const result = ts.transpileModule(readFileSync(require.resolve(path), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  vm.runInNewContext(result.outputText, { exports, ...bindings });
  return exports;
}

function client(api) {
  return loadModule("../src/api/payroll.ts", {
    require(name) {
      assert.equal(name, "./client");
      return { api };
    },
  });
}

const period = {
  id: "abc-1", period_start: "2026-06-01", period_end: "2026-06-15", status: "submitted",
  hours_regular: 7.75, gross: 200, net: 180,
};

test("history reads the next page and rejects malformed periods or looping cursors", async () => {
  const page = { periods: [period], next_cursor: period.id };
  const history = await client(async path => {
    assert.equal(path, "/payroll?limit=20&before=previous");
    return page;
  }).readPayHistory("previous");
  assert.equal(history.periods[0].hours_regular, 7.75);
  for (const data of [null, { ...page, next_cursor: "other" }, { periods: [{ ...period, gross: null }] },
    { periods: [{ ...period, status: "cancelled" }] }]) {
    await assert.rejects(client(async () => data).readPayHistory(), /verified/);
  }
  await assert.rejects(client(async () => page).readPayHistory(period.id), /verified/);
});

test("details must match the requested period and only released stubs may link to private PDFs", async () => {
  const stub = { ...period, status: "released", pay_stub_url: "/api/files/paystubs/abc-123.pdf" };
  const result = await client(async path => {
    assert.equal(path, "/payroll/abc-1/stub");
    return stub;
  }).readPayStub(period.id);
  assert.equal(result.net, 180);
  await assert.rejects(client(() => assert.fail()).readPayStub("../unsafe"), /Choose/);
  for (const record of [{ ...stub, id: "someone-else" }, { ...stub, status: "submitted" },
    { ...stub, pay_stub_url: "https://example.invalid/file.pdf" }, { ...stub, pay_stub_url: "/api/files/paystubs/../file.pdf" }]) {
    await assert.rejects(client(async () => record).readPayStub(period.id), /verified/);
  }
});

test("web downloads only a PDF and cleans up the temporary link", async () => {
  let downloaded, revoked, removed, response;
  const link = { click() { downloaded = this.href; }, remove() { removed = true; } };
  const web = loadModule("../src/utils/pay-stub.web.ts", {
    fetch: async (_, options) => {
      assert.equal(options.cache, "no-store");
      assert.equal(options.redirect, "error");
      return response;
    },
    document: { createElement: () => link, body: { append() {} } },
    URL: { createObjectURL: () => "blob:local", revokeObjectURL: url => { revoked = url; } },
    setTimeout(callback) { callback(); },
  });
  const pdf = body => new Response(body, { headers: { "Content-Type": "application/pdf" } });
  for (response of [new Response("error", { status: 403 }), new Response("<html>"), pdf("invalid")]) {
    await assert.rejects(web.openPayStub("private"));
    assert.equal(downloaded, undefined);
  }
  response = pdf("%PDF-1.6");
  await web.openPayStub("private");
  assert.equal(downloaded, "blob:local");
  assert.equal(revoked, downloaded);
  assert.equal(removed, true);
  assert.equal(link.download, "pay-stub.pdf");
});
