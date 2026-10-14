const packageJson = require("./package.json");
const path = require("node:path");
const { assertLarkCliBuild, verifyLarkCliResources } = require("./shared/lark-cli-build.cjs");
const helper = assertLarkCliBuild(path.resolve(__dirname, ".."));
function verifyHelper(context) {
  const targetArch = typeof context.arch === "string" ? context.arch : ["ia32", "x64", "arm", "arm64", "universal"][context.arch];
  if (context.electronPlatformName !== process.platform || targetArch !== process.arch)
    throw new Error("Local Group Studio helper requires a verified native target build");
  const resources = context.electronPlatformName === "darwin"
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources")
    : path.join(context.appOutDir, "resources");
  verifyLarkCliResources(path.join(resources, "lark-cli"));
  const fs = require("node:fs");
  const { createRequire } = require("node:module");
  const fromBuilder = createRequire(require.resolve("app-builder-lib"));
  const asar = fromBuilder("@electron/asar");
  const { verifyPackagedModuleClosure } = require("./shared/group-packaged-module-closure.cjs");
  verifyPackagedModuleClosure(file => asar.extractFile(path.join(resources,"app.asar"),file));
}
module.exports = {
  ...packageJson.build,
  publish: null,
  extraResources: [...packageJson.build.extraResources, ...helper.resources, { from: "../LICENSE", to: "LICENSE" }, { from: "../NOTICE", to: "NOTICE" }],
  afterPack: verifyHelper,
  afterSign: verifyHelper,
  mac: { ...packageJson.build.mac, extraResources: [{ from: "native/managed-sandbox-helper/target/release/managed-sandbox-helper", to: "managed-sandbox-helper" }] },
};
