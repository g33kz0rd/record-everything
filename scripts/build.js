const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");

function run(command, args, extraEnv = {}) {
  console.log(`\n> ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
    shell: process.platform === "win32",
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status || 1);
}

run(process.execPath, [path.join("scripts", "make-icons.js")]);
run(process.platform === "win32" ? "npm.cmd" : "npm", ["install"]);
run(process.execPath, [path.join("scripts", "bundle-decoder.js")]);
run(process.execPath, [path.join("scripts", "test-logic.js")]);

const electronName = process.platform === "win32" ? "electron.cmd" : "electron";
const electron = path.join(root, "node_modules", ".bin", electronName);
const smokeArgs = [".", "--record-everything-smoke"];
if (process.platform === "linux") smokeArgs.push("--no-sandbox", "--disable-gpu");

if (process.platform === "linux" && !process.env.DISPLAY) {
  run("xvfb-run", ["-a", "--server-args=-screen 0 1280x800x24", electron, ...smokeArgs]);
} else {
  run(electron, smokeArgs);
}

const builderName = process.platform === "win32" ? "electron-builder.cmd" : "electron-builder";
const builder = path.join(root, "node_modules", ".bin", builderName);
run(builder, ["--win", "portable", "--x64"], { CSC_IDENTITY_AUTO_DISCOVERY: "false" });

const dist = path.join(root, "dist");
const exes = fs.readdirSync(dist).filter((name) => name.toLowerCase().endsWith(".exe"));
if (!exes.length) {
  console.error("No exe was produced in dist/.");
  process.exit(1);
}
for (const name of exes) {
  const full = path.join(dist, name);
  const size = fs.statSync(full).size;
  console.log(`Built ${full} (${(size / (1024 * 1024)).toFixed(1)} MB)`);
  if (size < 1024 * 1024) {
    console.error("The exe is unexpectedly small.");
    process.exit(1);
  }
}
