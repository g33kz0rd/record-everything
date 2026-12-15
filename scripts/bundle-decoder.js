const esbuild = require("esbuild");
const path = require("path");

esbuild.buildSync({
  absWorkingDir: path.join(__dirname, ".."),
  entryPoints: ["src/renderer/decode-entry.js"],
  outfile: "src/renderer/decode-bundle.js",
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "chrome128",
  legalComments: "inline",
  minify: false,
  logLevel: "info",
});
