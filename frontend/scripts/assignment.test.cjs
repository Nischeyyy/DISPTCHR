const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const source = readFileSync(require.resolve("../src/utils/assignment.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
const helpers = {};
vm.runInNewContext(outputText, { exports: helpers });
const { assignmentDetails, clockShift } = helpers;

const site = { name: "HQ", address: "Main Street", supervisor: "HQ contact",
  supervisor_phone: "416 555 0100", instructions: "Use front door" };
const project = { name: "Event", address: "Harbour", location_name: "West gate",
  contact_name: "Lead", contact_phone: "+1 (416) 555-0101", instructions: "Check in at gate",
  latitude: 43.64, longitude: -79.38 };

test("standalone and linked assignments use the project's verified location, contact and instructions", () => {
  for (const parent of [site, null]) {
    const details = assignmentDetails({ project, site: parent });
    assert.equal(details.name, "Event");
    assert.equal(details.venue, "West gate");
    assert.equal(details.mapUrl, "https://maps.google.com/?q=43.64%2C-79.38");
    assert.equal(details.address, project.address);
    assert.equal(details.contact, project.contact_name);
    assert.equal(details.phoneUrl, "tel:+14165550101");
    assert.equal(details.instructions, project.instructions);
  }
});

test("missing project details never route a guard to the parent site", () => {
  for (const value of [null, { contact_phone: "invalid" }]) {
    const details = assignmentDetails({ project_id: "event", site, project: value });
    assert.equal(details.mapUrl, null);
    assert.equal(details.phoneUrl, null);
    assert.equal(details.instructions, undefined);
  }
  const permanent = assignmentDetails({ site });
  assert.equal(permanent.phoneUrl, "tel:4165550100");
  assert.equal(permanent.mapUrl, "https://maps.google.com/?q=Main%20Street");
});

test("clock-in selects the current shift over earlier or upcoming grace windows", () => {
  const prior = { status: "scheduled", start: "2026-12-11T01:00Z", end: "2026-12-11T03:00Z" };
  const current = { status: "scheduled", start: prior.end, end: "2026-12-11T05:00Z" };
  const now = Date.parse("2026-12-11T04:00Z");
  assert.equal(clockShift([prior, current], now), current);
  assert.equal(clockShift([current, prior], Date.parse(prior.end)), current);
  assert.equal(clockShift([{ ...current, status: "cancelled" }], now), null);
  assert.equal(clockShift([current], Date.parse("2026-12-11T09:01Z")), null);
  assert.equal(clockShift([current], Date.parse("2026-12-11T00:59Z")), null);
});

test("a missing rate is distinct from a valid zero rate in schedules, details and swaps", () => {
  const format = {};
  vm.runInNewContext(ts.transpileModule(readFileSync(require.resolve("../src/utils/format.ts"), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports: format });
  for (const invalid of [undefined, null, "25", -1, 1001, NaN, Infinity]) {
    assert.equal(format.isShiftRate(invalid), false);
    assert.equal(format.hourlyRate(invalid), "Rate unavailable");
  }
  assert.equal(format.hourlyRate(0), "$0.00/hr");
  assert.equal(format.hourlyRate(18.25), "$18.25/hr");
});
