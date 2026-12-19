const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { validateNative } = require("./native-config.cjs");

function checkExport(directory, platform, origin) {
  const metadata = JSON.parse(readFileSync(join(directory, "metadata.json"), "utf8"));
  const bundle = metadata.fileMetadata?.[platform]?.bundle;
  if (!["ios", "android"].includes(platform) || !bundle?.startsWith("_expo/static/js/" + platform + "/") ||
      !/^[a-zA-Z0-9_-]+\.(hbc|js)$/.test(bundle.split("/").at(-1)) || bundle.split("/").length !== 5) {
    throw new Error("Missing or invalid " + platform + " application bundle.");
  }
  const bytes = readFileSync(join(directory, bundle));
  if (!origin || !bytes.includes(origin)) {
    throw new Error("The exported " + platform + " bundle does not contain the configured API origin.");
  }
}

if (require.main === module) {
  const [, , platform, directory] = process.argv;
  const config = require("../app.config.js")({ config: require("../app.json").expo });
  validateNative(config, process.env, platform);
  checkExport(directory, platform, process.env.EXPO_PUBLIC_BACKEND_URL);
  console.log(platform, "export contains the expected workforce origin.");
}

module.exports = { checkExport };
