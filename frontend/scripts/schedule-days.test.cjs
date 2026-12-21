const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

// Node runs each test file in a separate process.
process.env.TZ = "America/Toronto";

function load(name) {
  const source = readFileSync(require.resolve("../src/utils/" + name + ".ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports });
  return exports;
}

const { groupScheduleDays, moveMonth, addDays } = load("scheduleDays");
const { formatShiftRange } = load("format");

test("overnight duty appears on both days with a single original assignment, even across months", () => {
  const shift = { start: "2027-02-01T04:00Z", end: "2027-02-01T12:00Z" };
  const after = { start: shift.end, end: "2027-02-02T05:00Z" };
  const feb = new Date(2027, 1, 1);
  const jan = addDays(feb, -1);
  const groups = groupScheduleDays([after, shift], jan, addDays(feb, 2));
  assert.deepEqual([...groups.keys()], [+jan, +feb]);
  assert.equal(groups.get(+jan)[0], shift);
  assert.equal(groups.get(+feb)[0], shift);
  assert.equal(groups.get(+feb)[1], after);
  assert.equal(groups.get(+feb).length, 2);
  assert.deepEqual([...groupScheduleDays([shift], feb, addDays(feb, 1)).keys()], [+feb]);
  assert.match(formatShiftRange(shift.start, shift.end, true), /Jan 31.*11:00.*Feb 1.*7:00/);
});

test("local boundaries survive both clock changes and clip long shifts to the visible range", () => {
  for (const [day, hours] of [[new Date(2027, 2, 14), 23], [new Date(2027, 10, 7), 25]]) {
    const next = addDays(day, 1);
    assert.equal(+next - day, hours * 3600000);
    const long = { start: "2026-12-01T05:00Z", end: "2030-01-01T05:00Z" };
    const previous = { start: long.start, end: day.toISOString() };
    const later = { start: next.toISOString(), end: long.end };
    const groups = groupScheduleDays([long, previous, later], day, next);
    assert.deepEqual([...groups.keys()], [+day]);
    assert.equal(groups.get(+day).length, 1);
    assert.equal(groups.get(+day)[0], long);
  }
});

test("repeated wall-clock hours on the same date show different time zones", () => {
  const first = formatShiftRange("2027-11-07T05:00Z", "2027-11-07T05:30Z");
  const second = formatShiftRange("2027-11-07T06:00Z", "2027-11-07T06:30Z");
  assert.notEqual(first, second);
  assert.match(first, /1:00.*(EDT|GMT-4).*1:30/);
  assert.match(second, /1:00.*(EST|GMT-5).*1:30/);
  assert.match(formatShiftRange("2027-11-07T05:30Z", "2027-11-07T06:30Z"), /1:30.*(EDT|GMT-4).*1:30.*(EST|GMT-5)/);
});

test("month navigation clamps the selected date to the new month and respects leap years", () => {
  assert.equal(+moveMonth(new Date(2027, 0, 31), 1), +new Date(2027, 1, 28));
  assert.equal(+moveMonth(new Date(2028, 2, 31), -1), +new Date(2028, 1, 29));
  assert.equal(+moveMonth(new Date(2027, 11, 20), 1), +new Date(2028, 0, 20));
});
