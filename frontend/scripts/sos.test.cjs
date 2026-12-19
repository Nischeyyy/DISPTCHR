const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const source = readFileSync(require.resolve("../src/api/sos.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
function setup(api, timer = setTimeout) {
  const sos = {};
  vm.runInNewContext(outputText, {
    exports: sos, setTimeout: timer, clearTimeout,
    require(name) {
      if (name === "expo") return { uuid: { v4: randomUUID } };
      assert.equal(name, "./client");
      return { api };
    },
  });
  return sos;
}
const recorded = { id: randomUUID(), status: "active", created_at: new Date().toISOString() };

test("repeated taps share one send, a lost response retries the same snapshot and a new alert is distinct", async () => {
  const calls = [];
  let positions = 0;
  const locate = async () => ({ latitude: ++positions, longitude: 0 });
  const { createSosAttempt } = setup(async (path, opts) => {
    assert.equal(path, "/sos");
    assert.equal(opts.method, "POST");
    calls.push(opts.body);
    if (calls.length === 1) throw new Error("Connection interrupted");
    return recorded;
  });
  const attempt = createSosAttempt("  Test  ", locate);
  const inFlight = attempt();
  assert.equal(attempt(), inFlight);
  await assert.rejects(inFlight, /interrupted/);
  assert.equal((await attempt()).id, recorded.id);
  assert.equal(calls.length, 2);
  assert.equal(positions, 1);
  assert.equal(calls[0], calls[1]);
  assert.equal(calls[0].message, "Test");
  assert.equal(calls[0].longitude, 0);
  await createSosAttempt("Test", locate)();
  assert.notEqual(calls[0].request_id, calls[2].request_id);
});

test("GPS denial and a stalled permission prompt still submit without coordinates", async () => {
  let sends = 0;
  const { createSosAttempt } = setup(async (_, { body }) => {
    assert.equal(body.latitude, null);
    assert.equal(body.longitude, null);
    assert.equal(body.message, undefined);
    sends++;
    return recorded;
  }, (fn, ms) => {
    assert.equal(ms, 4000);
    return setTimeout(fn, 1);
  });
  await createSosAttempt("", async () => { throw new Error("Permission denied"); })();
  await createSosAttempt(" ", () => new Promise(() => {}))();
  assert.equal(sends, 2);
});

test("a sign-in page and an invalid state cannot appear as a successful SOS", async () => {
  const bad = setup(async () => "<html>Sign in</html>");
  await assert.rejects(bad.createSosAttempt("", async () => null)(), /confirm/);
  const { readSosStatus } = setup(async path => {
    assert.equal(path, "/sos/" + recorded.id + "/status");
    return { ...recorded, status: "unknown" };
  });
  await assert.rejects(readSosStatus(recorded.id), /confirm/);
});
