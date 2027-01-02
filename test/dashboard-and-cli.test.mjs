import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runCli } from "../bin/gitlytics.js";
import { createDashboardServer } from "../src/dashboard/server.js";
import { VERSION } from "../src/version.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, "..");

test("package.json, src/version.js, and bundled static/index.html share a single version", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "package.json"), "utf8"));
  assert.equal(pkg.version, VERSION);
  assert.equal(pkg.dependencies, undefined);

  const indexHtml = fs.readFileSync(path.join(PKG_ROOT, "static", "index.html"), "utf8");
  assert.ok(indexHtml.includes(`"softwareVersion": "${VERSION}"`));
});

test("createDashboardServer rejects non-loopback host without --public-bind", () => {
  assert.throws(() => createDashboardServer({ host: "0.0.0.0", publicBind: false }));
  const srv = createDashboardServer({ host: "0.0.0.0", publicBind: true });
  assert.ok(srv);
});

test("CLI --version and --help exit cleanly with code 0", async () => {
  const codeHelp = await runCli(["--help"]);
  assert.equal(codeHelp, 0);
  const codeVer = await runCli(["--version"]);
  assert.equal(codeVer, 0);
});

test("CLI --help and --version print the package version 0.16.0", () => {
  const bin = path.join(PKG_ROOT, "bin", "gitlytics.js");
  // Help text is written to stderr, so spawn rather than relying on stdout.
  const help = spawnSync(process.execPath, [bin, "--help"], { encoding: "utf8" });
  const version = spawnSync(process.execPath, [bin, "--version"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.equal(version.status, 0);
  assert.match(`${help.stderr}${help.stdout}`, /gitlytics v0\.16\.0/);
  assert.match(version.stdout, /gitlytics 0\.16\.0/);
});
