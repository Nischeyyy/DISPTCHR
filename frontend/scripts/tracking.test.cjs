const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const ts = require("typescript");
const { readFileSync } = require("node:fs");

const source = readFileSync(require.resolve("../src/background/locationTracking.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});

function phone(api, permissions = async () => ({ status: "granted" })) {
  let task, running = false, stored = null;
  const tracking = {};
  const devices = {
    "react-native": { Platform: { OS: "ios" } },
    "expo-task-manager": {
      isTaskDefined: () => false,
      defineTask: (_, handler) => { task = handler; },
    },
    "expo-secure-store": {
      getItemAsync: async () => stored,
      setItemAsync: async (_, value) => { stored = value; },
      deleteItemAsync: async () => { stored = null; },
    },
    "expo-location": {
      isBackgroundLocationAvailableAsync: async () => true,
      getForegroundPermissionsAsync: async () => ({ status: "granted" }),
      requestBackgroundPermissionsAsync: permissions,
      hasStartedLocationUpdatesAsync: async () => running,
      startLocationUpdatesAsync: async () => { running = true; },
      stopLocationUpdatesAsync: async () => { running = false; },
      Accuracy: { Balanced: 3 },
    },
    "@/src/api/client": { api },
  };
  vm.runInNewContext(outputText, { exports: tracking, require: name => devices[name] });
  const coords = { latitude: 43, longitude: -79, accuracy: 2 };
  return {
    ...tracking, running: () => running, stored: () => stored,
    ping: (timestamp = Date.now()) => task({ data: { locations: [{ coords, timestamp }] } }),
  };
}

test("background GPS ignores pre-duty fixes and stops after clock-out", async () => {
  const sent = [];
  const device = phone(async (_, { body }) => { sent.push(body); });
  assert.equal(await device.startDutyLocationTracking("clock"), true);
  await device.ping(Date.now() - 60_000);
  await device.ping();
  await device.stopDutyLocationTracking();
  await device.ping();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].timeclock_id, "clock");
  assert.equal(device.running(), false);
  assert.equal(device.stored(), null);
});

test("an expired session or closed duty stops callbacks, a temporary outage does not", async () => {
  for (const [reason, keep] of [[{status:409}, false], [new Error("SESSION_EXPIRED"), false], [new Error("offline"), true]]) {
    const device = phone(async () => { throw reason; });
    await device.startDutyLocationTracking("clock");
    await device.ping();
    assert.equal(device.running(), keep);
  }
});

test("permission granted after logout cannot restart tracking", async () => {
  const asked = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const device = phone(async () => {}, () => { asked.resolve(); return answer.promise; });
  const start = device.startDutyLocationTracking("old");
  await asked.promise;
  await device.stopDutyLocationTracking();
  answer.resolve({ status: "granted" });
  assert.equal(await start, false);
  assert.equal(device.running(), false);
});

test("a delayed rejection from the previous duty leaves the new duty intact", async () => {
  const pending = Promise.withResolvers();
  const sent = Promise.withResolvers();
  const device = phone(() => { sent.resolve(); return pending.promise; });
  await device.startDutyLocationTracking("old");
  const ping = device.ping();
  await sent.promise;
  await device.stopDutyLocationTracking();
  await device.startDutyLocationTracking("new");
  pending.reject({ status: 409 });
  await ping;
  assert.equal(device.running(), true);
  assert.equal(JSON.parse(device.stored()).id, "new");
});

test("disabling live sharing stops this device and gates a returning Time Clock screen", async () => {
  const saved = Promise.withResolvers();
  let reads = 0;
  const device = phone(async (url, options) => {
    assert.equal(url, "/settings");
    if (options?.method === "PUT") {
      assert.equal(options.body.location_sharing, false);
      return saved.promise;
    }
    reads++;
    return { location_sharing: false };
  });
  await device.startDutyLocationTracking("active");
  const pending = device.setLocationSharing(false);
  const returning = device.locationSharingEnabled();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(device.running(), false);
  assert.equal(device.stored(), null);
  assert.equal(reads, 0);
  saved.resolve({ location_sharing: false });
  assert.equal(await pending, true);
  assert.equal(await returning, false);
  assert.equal(reads, 1);
});

test("a remote opt-out stops the background task without treating the shift as over", async () => {
  const disabled = { status: 403 };
  const device = phone(async () => { throw disabled; });
  await device.startDutyLocationTracking("active");
  await device.ping();
  assert.equal(device.trackingDisabled(disabled), true);
  assert.equal(device.trackingEnded(disabled), false);
  assert.equal(device.running(), false);
  assert.equal(device.stored(), null);
});
