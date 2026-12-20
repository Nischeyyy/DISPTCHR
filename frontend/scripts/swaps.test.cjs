const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");
const { readFileSync } = require("node:fs");

function setup(api) {
  const swaps = {};
  const source = readFileSync(require.resolve("../src/api/swaps.ts"), "utf8");
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports: swaps, require(name) {
    assert.equal(name, "./client");
    return { api };
  } });
  return swaps;
}

test("guard links cannot switch to a manager queue and history pages are checked", async () => {
  const paths = [];
  const client = setup(path => {
    paths.push(path);
    return { swaps: [], page: 3, total: 40, size: 20 };
  });
  assert.equal(client.initialSwapView("market"), "market");
  assert.equal(client.initialSwapView("accepted"), "mine");
  await client.readSwaps("offers", 3);
  assert.equal(paths[0], "/shift-swaps?view=offers&page=3&size=20");
  await assert.rejects(client.readSwaps("market", 2), /verify/);
});

test("withdrawals refer to the specific offer and every action checks its receipt", async () => {
  const client = setup((path, options) => {
    assert.equal(path, "/shift-swaps/s%2F1/withdraw");
    assert.equal(options.method, "POST");
    assert.equal(options.body.offer_id, "ticket");
    return { withdrawn: true };
  });
  await client.changeSwap({ id: "s/1", offer_id: "ticket" }, "withdraw");
  for (const action of ["cancel", "volunteer", "withdraw"]) {
    await assert.rejects(setup(() => ({})).changeSwap({ id: "s" }, action), /confirm/);
  }
});
