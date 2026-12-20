const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");
const { readFileSync } = require("node:fs");

function loadNotifications(api) {
  const source = readFileSync(require.resolve("../src/api/notifications.ts"), "utf8");
  const notifications = {};
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports: notifications, require(name) {
    assert.equal(name, "./client");
    return { api };
  } });
  return notifications;
}

test("alerts open known screens only and preserve record IDs as parameters", () => {
  const { notificationTarget } = loadNotifications();
  const link = "https://example.invalid/";
  const shift = notificationTarget({ category: "shift", shift_id: "shift-01", link });
  assert.equal(shift.pathname, "/shift/[id]");
  assert.equal(shift.params.id, "shift-01");
  const reply = notificationTarget({ category: "community", post_id: "post-01", link });
  assert.equal(reply.pathname, "/(tabs)/community");
  assert.equal(reply.params.postId, "post-01");
  for (const category of ["general", "shift", "community", "unknown"]) {
    assert.equal(notificationTarget({ category, link }), null);
  }
});

test("read actions send a POST and propagate failures for the screen to handle", async () => {
  const calls = [];
  const client = loadNotifications(async (url, options) => {
    calls.push([url, options.method]);
    throw new Error("Offline");
  });
  await assert.rejects(client.markNotificationRead("one"), /Offline/);
  await assert.rejects(client.markAllNotificationsRead(), /Offline/);
  assert.deepEqual(calls, [["/notifications/one/read", "POST"], ["/notifications/read-all", "POST"]]);
});

test("guard SOS receipts open only the matching status screen", () => {
  const { notificationTarget } = loadNotifications();
  const id = "286c4672-5b17-43c4-b61e-f2ec783b3151";
  const receipt = { category: "sos", sos_alert_id: id };
  assert.equal(notificationTarget(receipt).pathname, "/sos");
  assert.equal(notificationTarget(receipt).params.alertId, id);
  assert.equal(notificationTarget({ ...receipt, category: "general" }), null);
  assert.equal(notificationTarget({ ...receipt, sos_alert_id: "../../other" }), null);
  assert.equal(notificationTarget({ category: "sos" }), null);
});

test("incident updates open only a specific local report", () => {
  const { notificationTarget } = loadNotifications();
  const id = require("node:crypto").randomUUID();
  const open = link => notificationTarget({ category: "incident", link });
  assert.equal(open("/incidents/" + id).params.reportId, id);
  assert.equal(open("/incidents/" + id).pathname, "/incidents");
  assert.equal(open("https://example.invalid/incidents/" + id), null);
  assert.equal(open("/incidents/../settings"), null);
  assert.equal(open("/incidents/" + id + "?next=/"), null);
});

test("superseded or removed assignments open the schedule without an old shift ID", () => {
  const { notificationTarget } = loadNotifications();
  for (const fields of [{ former_start: "2026-12-10T13:00:00Z" }, { open_schedule: true }]) {
    const target = notificationTarget({ category: "shift", shift_id: "old", ...fields });
    assert.equal(target.pathname, "/(tabs)/schedule");
    assert.equal(target.params, undefined);
  }
  assert.equal(notificationTarget({ category: "shift", shift_id: "../other" }), null);
});

test("inbox history encodes scoped cursors and announcement links only open app screens", async () => {
  const calls = [];
  const client = loadNotifications(async url => { calls.push(url); return { notifications: [], next_cursor: "next" }; });
  assert.equal((await client.fetchNotifications("a&b", true)).next_cursor, "next");
  await client.markAllNotificationsRead("a&b");
  assert.deepEqual(calls, ["/notifications?limit=25&before=a%26b&unread_only=true", "/notifications/read-all?through=a%26b"]);
  const id = require("node:crypto").randomUUID();
  const target = announcement_id => client.notificationTarget({ category: "announcement", announcement_id });
  assert.equal(target(id).params.announcementId, id);
  assert.equal(target("../../unknown").params, undefined);
  assert.equal(target(undefined).pathname, "/announcements");
  assert.equal(client.notificationTarget({ category: "swap" }).pathname, "/shift-swaps");
  assert.equal(client.notificationTarget({ category: "payroll" }).pathname, "/payroll");
});

test("attendance links open only the selected record within the guard app", () => {
  const { notificationTarget } = loadNotifications();
  const notice = { category: "timeclock", timeclock_id: "record-1", link: "https://example.invalid" };
  assert.equal(notificationTarget(notice).pathname, "/time-history");
  assert.equal(notificationTarget(notice).params.entryId, "record-1");
  assert.equal(notificationTarget({ ...notice, timeclock_id: "../other" }), null);
});

test("swap receipts open the right guard tab and ignore arbitrary message URLs", () => {
  const client = loadNotifications();
  assert.equal(client.notificationTarget({ category: "swap", link: "/shift-swaps/offers" }).params.view, "offers");
  assert.equal(client.notificationTarget({ category: "swap", link: "https://example.org/" }).params.view, "mine");
});

test("payroll alerts route to a local period and ignore unrelated or malformed links", () => {
  const { notificationTarget } = loadNotifications();
  const target = link => notificationTarget({ category: "payroll", link });
  assert.equal(target("/payroll/period-1").params.periodId, "period-1");
  for (const link of [null, "/payroll", "/payroll/../private", "https://example.invalid/payroll/123"]) {
    assert.equal(target(link).pathname, "/payroll");
    assert.equal(target(link).params, undefined);
  }
});
