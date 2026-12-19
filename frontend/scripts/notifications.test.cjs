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
