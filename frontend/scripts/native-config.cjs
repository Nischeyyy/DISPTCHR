const { readFileSync } = require("node:fs");

function validateAndroid(file, packageName) {
  let config;
  try {
    config = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("Set GOOGLE_SERVICES_JSON to a readable Android Firebase client configuration.");
  }
  const project = config?.project_info;
  const client = Array.isArray(config?.client) && config.client.find(
    item => item?.client_info?.android_client_info?.package_name === packageName
  );
  if (config.private_key || config.type === "service_account" ||
      !project?.project_id || !/^\d+$/.test(project.project_number) ||
      !client?.client_info?.mobilesdk_app_id?.startsWith("1:" + project.project_number + ":android:") ||
      !client.api_key?.some(key => key?.current_key?.trim())) {
    throw new Error("Android Firebase client must match the guard package and project. Do not use a service account key.");
  }
}

function validateIdentity(config, env) {
  const bindings = [
    ["DISPTCHR_EXPO_OWNER", config.owner, /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/],
    ["DISPTCHR_EXPO_SLUG", config.slug, /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/],
    ["DISPTCHR_IOS_BUNDLE_ID", config.ios?.bundleIdentifier, /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/],
    ["DISPTCHR_ANDROID_PACKAGE", config.android?.package, /^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/],
  ];
  for (const [key, value, pattern] of bindings) {
    if (!env[key] || value !== env[key] || !pattern.test(value)) {
      throw new Error("Supply a matching company identifier for " + key + ".");
    }
  }
}

function validateNative(config, env, platform) {
  const origin = env.EXPO_PUBLIC_BACKEND_URL;
  let url;
  try { url = new URL(origin); } catch { /* handled below */ }
  const fixture = env.GITHUB_ACTIONS === "true" && env.EAS_BUILD_PROFILE !== "production" &&
    !env.EAS_BUILD && origin === "https://guard-" + env.GITHUB_RUN_ID + ".example.invalid";
  const hostname = url?.hostname || "";
  if (!url || url.protocol !== "https:" || url.origin !== origin ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(hostname) ||
      hostname.split(".").some(label => !label || label.startsWith("-") || label.endsWith("-") || label.length > 63) ||
      (!fixture && /(?:^|\.)(?:localhost|local|internal|test|example|invalid|example\.(?:com|org|net))$/.test(hostname))) {
    throw new Error("Set EXPO_PUBLIC_BACKEND_URL to the public HTTPS workforce origin without a path or trailing slash.");
  }
  const id = config.extra?.eas?.projectId;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
      (!fixture && id === "00000000-0000-4000-8000-000000000001") ||
      id !== (env.EAS_PROJECT_ID || env.EXPO_PUBLIC_EAS_PROJECT_ID) ||
      (env.EXPO_PUBLIC_EAS_PROJECT_ID && id !== env.EXPO_PUBLIC_EAS_PROJECT_ID)) {
    throw new Error("Supply one consistent company EAS_PROJECT_ID.");
  }
  validateIdentity(config, env);
  if (!config.ios.infoPlist?.UIBackgroundModes?.includes("location") ||
      !["ACCESS_BACKGROUND_LOCATION", "FOREGROUND_SERVICE_LOCATION"].every(p => config.android.permissions?.includes(p))) {
    throw new Error("Native duty location permissions are required.");
  }
  if (platform !== "ios") validateAndroid(config.android.googleServicesFile, config.android.package);
}

module.exports = { validateIdentity, validateNative };
