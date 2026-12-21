const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const source = readFileSync(require.resolve("../src/api/schedule.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});

function setup(api) {
  const schedule = {};
  vm.runInNewContext(outputText, {
    exports: schedule,
    require(name) {
      assert.equal(name, "./client");
      return { api };
    },
  });
  return schedule;
}

const first = { id: "a/b", start: "2027-03-01T04:00:00+00:00", end: "2027-03-01T12:00:00+00:00" };
const second = { ...first, id: "second" };
const page = { shifts: [first], next_cursor: first.id, range_start: first.start, range_end: first.end };

test("calendar carries exact bounds through pagination and cannot show partial results", async () => {
  const paths = [];
  const client = setup(async path => {
    paths.push(path);
    return paths.length === 1 ? page : { shifts: [second], next_cursor: null };
  });
  const calendar = await client.readSchedule("range=month");
  assert.equal(calendar.shifts.length, 2);
  assert.equal(calendar.shifts[1].id, second.id);
  assert.deepEqual(paths, ["/schedule?range=month",
    "/schedule?start=" + encodeURIComponent(first.start) + "&end=" + encodeURIComponent(first.end) + "&after=a%2Fb"]);
  await assert.rejects(setup(() => page).readSchedule("range=month"), /incomplete/);
  await assert.rejects(setup(() => ({ shifts: [] })).readSchedule("range=month"), /incomplete/);
  await assert.rejects(setup(path => path.includes("after=") ? Promise.reject(new Error("Offline")) : page)
    .readSchedule("range=month"), /Offline/);
});

test("the next seven days cutoff is applied by the server on every marketplace page", async () => {
  const client = setup(async path => {
    assert.equal(path, "/open-shifts?limit=20&to_date=" + encodeURIComponent(first.end) + "&after=a%2Fb");
    return { shifts: [second], next_cursor: null };
  });
  assert.equal((await client.readMarketplace(first.id, first.end)).shifts[0].id, second.id);
});

test("a shift already in progress stays in the calendar query across pages", async () => {
  const calls = [];
  const client = setup(async path => {
    calls.push(path);
    return calls.length === 1 ? page : { shifts: [second], next_cursor: null };
  });
  await client.readSchedule("range=week", { overlap: true });
  assert.deepEqual(calls, ["/schedule?overlap=true&range=week",
    "/schedule?overlap=true&start=" + encodeURIComponent(first.start) +
    "&end=" + encodeURIComponent(first.end) + "&after=a%2Fb"]);
});
