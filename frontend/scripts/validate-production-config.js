#!/usr/bin/env node

const base = require("../app.json").expo;

const errors = [];
const backend = process.env.EXPO_PUBLIC_BACKEND_URL || "";
const projectId = process.env.EAS_PROJECT_ID || process.env.EXPO_PUBLIC_EAS_PROJECT_ID || "";

try {
  const url = new URL(backend);
  if (url.protocol !== "https:") errors.push("EXPO_PUBLIC_BACKEND_URL must use HTTPS");
  if (["localhost", "127.0.0.1", "0.0.0.0"].includes(url.hostname)) {
    errors.push("EXPO_PUBLIC_BACKEND_URL must not use a local address");
  }
} catch {
  errors.push("EXPO_PUBLIC_BACKEND_URL must be a valid production URL");
}

if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(projectId)) {
  errors.push("EAS_PROJECT_ID must be the UUID of the company-owned Expo project");
}
if (!base.owner || !base.slug) errors.push("Expo owner and slug are required");
if (!base.ios?.bundleIdentifier || !base.android?.package) errors.push("iOS and Android application identifiers are required");
if (!base.ios?.infoPlist?.UIBackgroundModes?.includes("location")) errors.push("iOS background location mode is required");
for (const permission of ["ACCESS_BACKGROUND_LOCATION", "FOREGROUND_SERVICE_LOCATION"]) {
  if (!base.android?.permissions?.includes(permission)) errors.push(`Android permission ${permission} is required`);
}

if (errors.length) {
  console.error("Guard production configuration is NOT ready:");
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}
console.log("Guard production configuration is structurally ready. Secret values were not printed.");
