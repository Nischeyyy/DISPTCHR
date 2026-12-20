// Read the generated Expo configuration, including the permissions added by plugins.
// The output can contain deployment paths, so never echo the raw config in CI.
const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");

const config = JSON.parse(readFileSync(0, "utf8"));
require("./native-config.cjs").validateIdentity(config, process.env);
const { ios, android } = config._internal.modResults;
const project = process.env.EAS_PROJECT_ID || process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
assert(project && config.extra?.eas?.projectId === project, "Expo project binding is missing or inconsistent.");
assert(config.android.googleServicesFile && config.android.googleServicesFile === process.env.GOOGLE_SERVICES_JSON,
  "Missing or unexpected Android Firebase configuration.");
assert(ios.entitlements["aps-environment"] === "production", "Production Apple push entitlement is missing.");
for (const mode of ["location", "remote-notification"]) {
  assert(ios.infoPlist.UIBackgroundModes.includes(mode), "Missing iOS background mode " + mode);
}
for (const permission of ["Camera", "LocationWhenInUse", "LocationAlwaysAndWhenInUse", "PhotoLibrary"]) {
  const description = ios.infoPlist["NS" + permission + "UsageDescription"];
  assert(description && !description.includes("$(PRODUCT_NAME)"), "Missing iOS explanation for " + permission);
}
for (const permission of ["Microphone", "Motion", "FaceID"]) {
  assert(!ios.infoPlist["NS" + permission + "UsageDescription"], "Unused iOS permission " + permission);
}
const uses = android.manifest.manifest["uses-permission"].map(entry => entry.$);
const active = name => uses.some(entry => entry["android:name"] === "android.permission." + name &&
  entry["tools:node"] !== "remove");
for (const name of ["CAMERA", "ACCESS_FINE_LOCATION", "ACCESS_BACKGROUND_LOCATION",
  "FOREGROUND_SERVICE_LOCATION", "POST_NOTIFICATIONS"]) {
  assert(active(name), "Missing Android permission " + name);
}
for (const name of ["RECORD_AUDIO", "SYSTEM_ALERT_WINDOW", "READ_EXTERNAL_STORAGE", "READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO"]) {
  assert(!active(name) && uses.some(entry => entry["android:name"] === "android.permission." + name &&
    entry["tools:node"] === "remove"), "Android must explicitly block " + name);
}
console.log("Guard native permissions, project binding and production push entitlement verified before signing.");
