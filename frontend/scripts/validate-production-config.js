#!/usr/bin/env node
const { validateNative } = require("./native-config.cjs");

try {
  const config = require("../app.config.js")({ config: require("../app.json").expo });
  validateNative(config, process.env);
  console.log("Guard build configuration passed structural checks. Device delivery is unverified.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
