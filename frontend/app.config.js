const { validateIdentity, validateNative } = require("./scripts/native-config.cjs");

module.exports = ({ config }) => {
  const projectId = process.env.EAS_PROJECT_ID || process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
  const services = process.env.GOOGLE_SERVICES_JSON;
  const { DISPTCHR_EXPO_OWNER: owner, DISPTCHR_EXPO_SLUG: slug,
    DISPTCHR_IOS_BUNDLE_ID: bundleIdentifier, DISPTCHR_ANDROID_PACKAGE: packageName } = process.env;
  const resolved = {
    ...config,
    ...(owner ? { owner } : {}),
    ...(slug ? { slug } : {}),
    ios: {
      ...config.ios,
      ...(bundleIdentifier ? { bundleIdentifier } : {}),
    },
    plugins: config.plugins.map(plugin =>
      plugin === "expo-notifications" && process.env.EAS_BUILD_PROFILE === "production"
        ? [plugin, { mode: "production" }]
        : plugin
    ),
    android: {
      ...config.android,
      ...(packageName ? { package: packageName } : {}),
      ...(services ? { googleServicesFile: services } : {}),
    },
    extra: {
      ...(config.extra || {}),
      ...(projectId ? { eas: { projectId } } : {}),
    },
  };
  // Resolve store identifiers before EAS attempts to select signing credentials.
  if (process.env.EAS_BUILD_PROFILE === "production") validateIdentity(resolved, process.env);
  // Secret files are materialized on the build worker, not on the developer's Mac.
  if (process.env.EAS_BUILD_PROFILE === "production" && process.env.EAS_BUILD_PLATFORM) {
    validateNative(resolved, process.env, process.env.EAS_BUILD_PLATFORM);
  }
  return resolved;
};
