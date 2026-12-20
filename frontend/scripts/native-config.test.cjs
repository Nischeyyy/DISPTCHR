const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { checkExport } = require("./check-native-export.cjs");
const { validateNative } = require("./native-config.cjs");
const base = require("../app.json").expo;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "native-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { EXPO_PUBLIC_BACKEND_URL: "https://workforce.company.ca", EAS_PROJECT_ID: randomUUID(),
    DISPTCHR_EXPO_OWNER: "client-team", DISPTCHR_EXPO_SLUG: "client-guard",
    DISPTCHR_IOS_BUNDLE_ID: "ca.company.guard.ios", DISPTCHR_ANDROID_PACKAGE: "ca.company.guard.android" };
  const file = join(dir, "google-services.json");
  const config = { ...base, owner: env.DISPTCHR_EXPO_OWNER, slug: env.DISPTCHR_EXPO_SLUG,
    extra: { eas: { projectId: env.EAS_PROJECT_ID } },
    ios: { ...base.ios, bundleIdentifier: env.DISPTCHR_IOS_BUNDLE_ID },
    android: { ...base.android, package: env.DISPTCHR_ANDROID_PACKAGE, googleServicesFile: file } };
  const client = {
    project_info: { project_number: "12345", project_id: "disposable" },
    client: [{ client_info: { mobilesdk_app_id: "1:12345:android:abcdef", android_client_info: { package_name: config.android.package } },
      api_key: [{ current_key: "fixture" }] }],
  };
  writeFileSync(file, JSON.stringify(client));
  return { config, env, dir, file, client };
}

test("production guard builds require a bare HTTPS public API origin and one project", t => {
  const { config, env } = fixture(t);
  validateNative(config, env);
  for (const origin of ["", "http://company.ca", "https://127.0.0.1", "https://[::1]", "https://app.localhost",
    "https://test.example.invalid", "https://name:secret@company.ca", "https://company.ca/api", "https://company.ca/",
    "https://company.ca?debug", "https://company.ca#hash", "https://workforce..ca"]) {
    assert.throws(() => validateNative(config, { ...env, EXPO_PUBLIC_BACKEND_URL: origin }), /HTTPS workforce/);
  }
  assert.throws(() => validateNative(config, { ...env, EXPO_PUBLIC_EAS_PROJECT_ID: randomUUID() }), /EAS_PROJECT_ID/);
  assert.throws(() => validateNative({ ...config, extra: {} }, env), /EAS_PROJECT_ID/);
  assert.throws(() => validateNative(config, { ...env, EXPO_PUBLIC_BACKEND_URL: "https://guard-15.example.invalid",
    GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "15", EAS_BUILD_PROFILE: "production" }), /HTTPS workforce/);
});

test("Android requires matching Firebase client settings and rejects private account keys", t => {
  const { config, env, file, client } = fixture(t);
  rmSync(file);
  validateNative(config, env, "ios");
  assert.throws(() => validateNative(config, env, "android"), /GOOGLE_SERVICES_JSON/);
  for (const value of [{ type: "service_account" }, { ...client, private_key: "fixture" },
    { ...client, project_info: { project_number: "54321", project_id: "other" } }]) {
    writeFileSync(file, JSON.stringify(value));
    assert.throws(() => validateNative(config, env), /Firebase client/);
  }
  client.client[0].client_info.android_client_info.package_name = "other.guard";
  writeFileSync(file, JSON.stringify(client));
  assert.throws(() => validateNative(config, env), /Firebase client/);
});

test("a native export must contain its own expected API origin in the referenced bundle", t => {
  const { dir, env } = fixture(t);
  const bundle = "_expo/static/js/android/entry-1.hbc";
  mkdirSync(join(dir, "_expo/static/js/android"), { recursive: true });
  writeFileSync(join(dir, "metadata.json"), JSON.stringify({ fileMetadata: { android: { bundle } } }));
  writeFileSync(join(dir, bundle), env.EXPO_PUBLIC_BACKEND_URL);
  checkExport(dir, "android", env.EXPO_PUBLIC_BACKEND_URL);
  assert.throws(() => checkExport(dir, "ios", env.EXPO_PUBLIC_BACKEND_URL), /bundle/);
  assert.throws(() => checkExport(dir, "android", "https://other.company.ca"), /origin/);
});

test("the production build worker runs validation while resolving app.config.js", t => {
  const { env, file } = fixture(t);
  const resolve = require("../app.config.js");
  const clean = process.env;
  t.after(() => { process.env = clean; });
  process.env = { ...env, EAS_BUILD_PROFILE: "production", EAS_BUILD_PLATFORM: "android" };
  assert.throws(() => resolve({ config: base }), /GOOGLE_SERVICES_JSON/);
  process.env.GOOGLE_SERVICES_JSON = file;
  assert.equal(resolve({ config: base }).extra.eas.projectId, env.EAS_PROJECT_ID);
  delete process.env.EXPO_PUBLIC_BACKEND_URL;
  assert.throws(() => resolve({ config: base }), /HTTPS workforce/);
});

test("store identity is explicit before signing and never inherited from another client", t => {
  const resolve = require("../app.config.js");
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = {};
  const web = resolve({ config: base });
  assert.equal(web.owner, undefined);
  assert.equal(web.ios.bundleIdentifier, undefined);
  assert.equal(web.android.package, undefined);
  const { env, config } = fixture(t);
  process.env = { ...env, EAS_BUILD_PROFILE: "production" };
  const resolved = resolve({ config: base });
  assert.equal(resolved.owner, env.DISPTCHR_EXPO_OWNER);
  assert.equal(resolved.slug, env.DISPTCHR_EXPO_SLUG);
  assert.equal(resolved.ios.bundleIdentifier, env.DISPTCHR_IOS_BUNDLE_ID);
  assert.equal(resolved.android.package, env.DISPTCHR_ANDROID_PACKAGE);
  for (const key of Object.keys(env).filter(key => key.startsWith("DISPTCHR_"))) {
    delete process.env[key];
    assert.throws(() => resolve({ config: base }), new RegExp(key));
    process.env[key] = env[key];
    assert.throws(() => validateNative(config, { ...env, [key]: "another" }), new RegExp(key));
  }
  process.env.DISPTCHR_ANDROID_PACKAGE = "ca..guard";
  assert.throws(() => resolve({ config: base }), /DISPTCHR_ANDROID_PACKAGE/);
  assert.throws(() => validateNative(config, { ...env, EAS_PROJECT_ID: randomUUID() }), /EAS_PROJECT_ID/);
});
