const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const source = readFileSync(require.resolve("../src/api/incidents.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
function setup(api) {
  const incidents = {};
  vm.runInNewContext(outputText, {
    exports: incidents,
    require(name) {
      if (name === "expo") return { uuid: { v4: randomUUID } };
      assert.equal(name, "./client");
      return { api };
    },
  });
  return incidents;
}
test("a retry preserves the certified evidence and concurrent taps share a single request", async () => {
  const requests = [];
  const { createIncidentAttempt } = setup(async (path, options) => {
    assert.equal(path, "/incidents");
    assert.equal(options.method, "POST");
    requests.push(options.body);
    if (requests.length === 1) throw new Error("Response lost");
    return { id: "receipt" };
  });
  const report = { description: "Gate issue", photos: ["data:image/png;base64,SGk=", "T0s="] };
  const send = createIncidentAttempt(report);
  const first = send();
  assert.equal(send(), first);
  await assert.rejects(first, /Response lost/);
  report.photos.length = 0;
  report.description = "Changed description";
  assert.equal(await send(), "receipt");
  assert.equal(await send(), "receipt");
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  assert.equal(requests[1].description, "Gate issue");
  assert.equal(requests[1].attested, true);
  assert.deepEqual([...requests[1].photos], ["SGk=", "T0s="]);
  await createIncidentAttempt(report)();
  assert.ok(requests[1].request_id);
  assert.notEqual(requests[1].request_id, requests[2].request_id);
});

test("an incomplete response cannot clear a draft", async () => {
  const { createIncidentAttempt } = setup(async () => ({}));
  const send = createIncidentAttempt({ photos: [] });
  await assert.rejects(send(), /Missing incident receipt/);
});
