// Exercise the real client in isolation from native Expo modules and network.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const source = readFileSync(require.resolve("../src/api/client.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});

async function setup(fetch, platform = "ios") {
  const store = new Map();
  const client = {};
  vm.runInNewContext(outputText, {
    exports: client, fetch, process: { env: {} }, AbortController, setTimeout, clearTimeout, FormData,
    localStorage: {
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value),
      removeItem: key => store.delete(key),
    },
    require(name) {
      if (name === "react-native") return { Platform: { OS: platform } };
      assert.equal(name, "expo-secure-store");
      return {
        getItemAsync: async key => store.get(key) ?? null,
        setItemAsync: async (key, value) => store.set(key, value),
        deleteItemAsync: async key => store.delete(key),
      };
    },
  });
  await client.setSession("first", "refresh");
  return client;
}

test("web uploads send selected bytes and filename with authentication only on the API request", async () => {
  const client = await setup(async (url, opts) => {
    if (url.startsWith("data:")) {
      assert.equal(opts, undefined);
      return fetch(url);
    }
    assert.equal(url, "/api/uploads");
    assert.equal(opts.headers.Authorization, "Bearer first");
    const file = opts.body.get("file");
    assert.equal(file.name, "card.png");
    assert.equal(file.type, "image/png");
    assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [137, 80, 78, 71]);
    return Response.json({ url: "/api/files/attachments/example.png" });
  }, "web");
  const result = await client.apiUpload("/uploads", { uri: "data:image/png;base64,iVBORw==", name: "card.png" });
  assert.equal(result.url, "/api/files/attachments/example.png");
  await assert.rejects(client.apiUpload("/uploads", { uri: "https://example.org/x" }), /device/);
});

test("pending file reads cannot send a previous guard's file under a new account", async () => {
  const reply = Promise.withResolvers();
  let requests = 0;
  const client = await setup(async () => { requests++; return reply.promise; }, "web");
  const pending = client.apiUpload("/uploads", { uri: "blob:test" });
  await client.setSession("second", "other");
  reply.resolve(new Response("example"));
  await assert.rejects(pending, /SESSION_CHANGED/);
  assert.equal(requests, 1);
});

test("network failure never automatically repeats a mutation", async () => {
  let attempts = 0;
  const client = await setup(async () => { attempts++; throw new Error("offline"); });
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    await assert.rejects(client.api("/sos", { method }), /Network error/);
  }
  assert.equal(attempts, 4);
});

test("simultaneous failures rotate once and retry under the same account", async () => {
  let rotations = 0;
  const client = await setup(async (url, opts) => {
    if (url.endsWith("/refresh")) {
      rotations++;
      return Response.json({ access_token: "second", refresh_token: "replacement" });
    }
    return opts.headers.Authorization === "Bearer second" ? Response.json("ok") : new Response(null, { status: 401 });
  });
  const results = await Promise.all([client.api("/first"), client.api("/second")]);
  assert.deepEqual(results, ["ok", "ok"]);
  assert.equal(rotations, 1);
});

test("late refresh cannot overwrite a different login or replay a write", async () => {
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  let writes = 0;
  const client = await setup(async url => {
    if (url.endsWith("/refresh")) { started.resolve(); return reply.promise; }
    writes++;
    return new Response(null, { status: 401 });
  });
  const pending = client.api("/incidents", { method: "POST" });
  await started.promise;
  await client.setSession("another", "other-refresh");
  reply.resolve(Response.json({ access_token: "stale", refresh_token: "stale-refresh" }));
  await assert.rejects(pending, /SESSION_CHANGED/);
  assert.equal(await client.getToken(), "another");
  assert.equal(writes, 1);
});

test("temporary refresh failures leave credentials intact", async () => {
  let expired = false;
  const client = await setup(async url => new Response(null, { status: url.endsWith("/refresh") ? 503 : 401 }));
  client.setUnauthorizedHandler(() => { expired = true; });
  await assert.rejects(client.api("/auth/me"), /Unable to refresh/);
  assert.equal(expired, false);
  assert.equal(await client.getToken(), "first");
});

test("sign-out clears credentials before remote revocation finishes", async () => {
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const client = await setup(async () => { started.resolve(); return reply.promise; });
  const pending = client.revokeSession();
  await started.promise;
  assert.equal(await client.getToken(), null);
  await client.setSession("another", "other-refresh");
  reply.resolve(new Response(null, { status: 204 }));
  await pending;
  assert.equal(await client.getToken(), "another");
});
