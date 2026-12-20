const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const source = readFileSync(require.resolve("../src/api/timeclock.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
function setup(status) {
  const clock = {};
  vm.runInNewContext(outputText, { exports: clock, require(name) {
    assert.equal(name, "./client");
    return { api: async (path, options) => {
      assert.equal(options.method, undefined);
      assert.equal(options.body, undefined);
      return status(path);
    } };
  } });
  return clock;
}
const current = { id: "first", shift_id: "site", clock_in: "2026-12-10T08:00:00Z", revision: 0, breaks: [] };
const next = { ...current, id: "second", shift_id: "other" };

test("clock-in recovery follows the selected shift and never retransmits a photo", async () => {
  let active = null;
  const clock = setup(path => {
    assert.equal(path, "/timeclock/status");
    return { active };
  });
  const change = { action: "in", shift_id: current.shift_id };
  assert.equal((await clock.checkClockChange(change)).confirmed, false);
  active = current;
  assert.equal((await clock.checkClockChange(change)).confirmed, true);
  active = next;
  assert.equal((await clock.checkClockChange(change)).confirmed, false);
});

test("a lost break response requires the expected entry, action and next revision", async () => {
  let active = current;
  const clock = setup(() => ({ active }));
  const start = { action: "start", ...clock.clockTarget(current) };
  assert.equal(start.expected_revision, 0);
  assert.equal(start.timeclock_id, current.id);
  assert.equal((await clock.checkClockChange(start)).confirmed, false);
  active = { ...current, revision: 1, breaks: [{ start: "09:00", end: null }] };
  assert.equal((await clock.checkClockChange(start)).confirmed, true);
  const end = { action: "end", ...clock.clockTarget(active) };
  active = { ...active, revision: 2, breaks: [{ start: "09:00", end: "09:30" }] };
  assert.equal((await clock.checkClockChange(end)).confirmed, true);
  active = { ...active, id: next.id };
  assert.equal((await clock.checkClockChange(end)).confirmed, false);
  active = { ...current, revision: 3, breaks: [{ start: "10:00", end: null }] };
  assert.equal((await clock.checkClockChange(start)).confirmed, false);
});

test("an idle screen alone cannot confirm clock-out, and a later clock stays active", async () => {
  let state = { active: null };
  let calls = 0;
  const clock = setup(path => {
    assert.equal(path, "/timeclock/status?timeclock_id=first");
    if (++calls === 1) throw new Error("offline");
    return state;
  });
  const change = { action: "out", ...clock.clockTarget(current) };
  await assert.rejects(clock.checkClockChange(change), /offline/);
  assert.equal((await clock.checkClockChange(change)).confirmed, false);
  state.completed = { id: "wrong", clock_out: "2026-12-10T17:00:00Z" };
  assert.equal((await clock.checkClockChange(change)).confirmed, false);
  state.completed.id = current.id;
  state.active = next;
  const status = await clock.checkClockChange(change);
  assert.equal(status.confirmed, true);
  assert.equal(status.active.id, next.id);
  assert.equal(calls, 4);
});

test("browser selfies use the same raw body as native and enforce the API limit before posting", () => {
  const { clockPhoto } = setup();
  const body = "A".repeat(500000);
  assert.equal(clockPhoto("data:image/jpeg;base64," + body), body);
  assert.equal(clockPhoto(body), body);
  assert.throws(() => clockPhoto(body + "AAAA"), /too large/);
  assert.throws(() => clockPhoto("data:text/plain;base64," + body), /read/);
  assert.throws(() => clockPhoto(null), /read/);
});

test("history pages and exact time entry links keep identifiers separate", async () => {
  const paths = [];
  const clock = setup(path => paths.push(path));
  await clock.timeHistory(undefined, "item&2");
  await clock.timeHistory("id&3", "old");
  await clock.timeAdjustments("id&3", "edit#4");
  assert.deepEqual(paths, [
    "/timeclock/history?limit=15&before=item%262",
    "/timeclock/history?limit=15&entry_id=id%263",
    "/timeclock/history/id%263/adjustments?before=edit%234",
  ]);
});
