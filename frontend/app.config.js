const { validateNative } = require("./scripts/native-config.cjs");

module.exports = ({ config }) => {
  const projectId = process.env.EAS_PROJECT_ID || process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
  const services = process.env.GOOGLE_SERVICES_JSON;
  const resolved = {
    ...config,
    plugins: config.plugins.map(plugin =>
      plugin === "expo-notifications" && process.env.EAS_BUILD_PROFILE === "production"
        ? [plugin, { mode: "production" }]
        : plugin
    ),
    android: {
      ...config.android,
      ...(services ? { googleServicesFile: services } : {}),
    },
    extra: {
      ...(config.extra || {}),
      ...(projectId ? { eas: { projectId } } : {}),
    },
  };
  // Secret files are materialized on the build worker, not on the developer's Mac.
  if (process.env.EAS_BUILD_PROFILE === "production" && process.env.EAS_BUILD_PLATFORM) {
    validateNative(resolved, process.env, process.env.EAS_BUILD_PLATFORM);
  }
  return resolved;
};
