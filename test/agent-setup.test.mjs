import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";

import {
  ADAPTERS,
  buildServerEntry,
  maybePrintHint,
  mergeJsonServer,
  removeJsonServer,
  runAgentSetup,
} from "../src/agent-setup.js";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "gitlytics-setup-test-"));
}

function makeBufferStream() {
  let buf = "";
  const stream = new Writable({
    write(chunk, _enc, cb) {
      buf += chunk.toString("utf8");
      cb();
    },
  });
  return { stream, text: () => buf };
}

test("buildServerEntry defaults to Cloud OAuth URL and toolset uses /mcp/x/<toolset>", () => {
  const cloud = buildServerEntry({ mode: "cloud" });
  assert.equal(cloud.key, "gitlytics");
  assert.equal(cloud.url, "https://api.gitlytics.dev/mcp-oauth");
  assert.equal(cloud.command, null);

  const sec = buildServerEntry({ mode: "cloud", toolset: "security" });
  assert.equal(sec.key, "gitlytics");
  assert.equal(sec.url, "https://api.gitlytics.dev/mcp/x/security");

  const local = buildServerEntry({ mode: "local", dataDir: "/tmp/my vault dir" });
  assert.equal(local.key, "gitlytics-local");
  assert.equal(local.url, null);
  assert.deepEqual(local.command, ["python", "-m", "gitlytics", "mcp", "--data-dir", "/tmp/my vault dir"]);
});

test("cursor, antigravity, and opencode adapters write verified shapes", () => {
  const dir = makeTempDir();
  try {
    const home = path.join(dir, "home");
    const entry = buildServerEntry({ mode: "cloud" });

    const cRes = ADAPTERS.cursor.apply(entry, "global", { dryRun: false, home, cwd: dir, which: () => null });
    assert.equal(cRes.status, "added");
    const cData = JSON.parse(fs.readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"));
    assert.deepEqual(cData.mcpServers.gitlytics, { url: "https://api.gitlytics.dev/mcp-oauth" });
    assert.equal(/token|secret|authorization|apikey/i.test(JSON.stringify(cData)), false);

    const aRes = ADAPTERS.antigravity.apply(entry, "global", { dryRun: false, home, cwd: dir, which: () => null });
    assert.equal(aRes.status, "added");
    const aData = JSON.parse(fs.readFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), "utf8"));
    assert.deepEqual(aData.mcpServers.gitlytics, { serverUrl: "https://api.gitlytics.dev/mcp-oauth" });

    const oRes = ADAPTERS.opencode.apply(entry, "global", { dryRun: false, home, cwd: dir, which: () => null });
    assert.equal(oRes.status, "added");
    const oData = JSON.parse(fs.readFileSync(path.join(home, ".config", "opencode", "opencode.json"), "utf8"));
    assert.deepEqual(oData.mcp.servers.gitlytics, {
      type: "remote",
      url: "https://api.gitlytics.dev/mcp-oauth",
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("opencode refuses JSONC sibling with comments", () => {
  const dir = makeTempDir();
  try {
    const home = path.join(dir, "home");
    const ocDir = path.join(home, ".config", "opencode");
    fs.mkdirSync(ocDir, { recursive: true });
    const jsonc = path.join(ocDir, "opencode.jsonc");
    const original = '{\n  // user comment\n  "mcp": { "servers": {} }\n}\n';
    fs.writeFileSync(jsonc, original, "utf8");

    const res = ADAPTERS.opencode.apply(buildServerEntry({ mode: "cloud" }), "global", {
      dryRun: false,
      home,
      cwd: dir,
      which: () => null,
    });
    assert.equal(res.status, "manual");
    assert.equal(fs.readFileSync(jsonc, "utf8"), original);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("mergeJsonServer is idempotent, creates backup once, and refuses malformed JSON", () => {
  const dir = makeTempDir();
  try {
    const cfg = path.join(dir, "mcp.json");
    fs.writeFileSync(cfg, '{"mcpServers":{"other":{"url":"https://other.example/mcp"}}}\n', "utf8");

    const first = mergeJsonServer(cfg, ["mcpServers"], "gitlytics", { url: "https://api.gitlytics.dev/mcp-oauth" }, { dryRun: false });
    assert.equal(first.status, "added");
    const bak = path.join(dir, "mcp.json.gitlytics.bak");
    assert.equal(fs.existsSync(bak), true);
    const bakText = fs.readFileSync(bak, "utf8");

    const second = mergeJsonServer(cfg, ["mcpServers"], "gitlytics", { url: "https://api.gitlytics.dev/mcp-oauth" }, { dryRun: false });
    assert.equal(second.status, "unchanged");
    assert.equal(fs.readFileSync(bak, "utf8"), bakText);

    const broken = path.join(dir, "broken.json");
    const brokenText = '{"mcpServers": { // broken';
    fs.writeFileSync(broken, brokenText, "utf8");
    const manual = mergeJsonServer(broken, ["mcpServers"], "gitlytics", { url: "https://api.gitlytics.dev/mcp-oauth" }, { dryRun: false });
    assert.equal(manual.status, "manual");
    assert.equal(fs.readFileSync(broken, "utf8"), brokenText);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("dryRun writes nothing and removeJsonServer leaves user-edited entry alone", () => {
  const dir = makeTempDir();
  try {
    const dryCfg = path.join(dir, "nested", "mcp.json");
    const dryRes = mergeJsonServer(dryCfg, ["mcpServers"], "gitlytics", { url: "https://api.gitlytics.dev/mcp-oauth" }, { dryRun: true });
    assert.equal(dryRes.status, "added");
    assert.equal(fs.existsSync(dryCfg), false);

    const cfg = path.join(dir, "mcp.json");
    const exact = { url: "https://api.gitlytics.dev/mcp-oauth" };
    mergeJsonServer(cfg, ["mcpServers"], "gitlytics", exact, { dryRun: false });
    const rmOk = removeJsonServer(cfg, ["mcpServers"], "gitlytics", exact, { dryRun: false });
    assert.equal(rmOk.status, "removed");
    assert.deepEqual(JSON.parse(fs.readFileSync(cfg, "utf8")).mcpServers, {});

    const edited = { url: "https://custom.example/mcp" };
    mergeJsonServer(cfg, ["mcpServers"], "gitlytics", edited, { dryRun: false });
    const rmSkip = removeJsonServer(cfg, ["mcpServers"], "gitlytics", exact, { dryRun: false });
    assert.equal(rmSkip.status, "skipped");
    assert.deepEqual(JSON.parse(fs.readFileSync(cfg, "utf8")).mcpServers.gitlytics, edited);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runAgentSetup handles non-TTY without --yes, unknown target, and --print-config", async () => {
  const dir = makeTempDir();
  try {
    const home = path.join(dir, "home");
    fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });

    const out1 = makeBufferStream();
    const err1 = makeBufferStream();
    const code1 = await runAgentSetup(["--target", "cursor"], {
      isTty: false,
      stdout: out1.stream,
      stderr: err1.stream,
      home,
      cwd: dir,
      which: () => null,
    });
    assert.equal(code1, 2);
    assert.match(out1.text(), /https:\/\/api\.gitlytics\.dev\/mcp-oauth/);
    assert.equal(fs.existsSync(path.join(home, ".cursor", "mcp.json")), false);

    const out2 = makeBufferStream();
    const err2 = makeBufferStream();
    const code2 = await runAgentSetup(["--target", "nope", "--yes"], {
      isTty: false,
      stdout: out2.stream,
      stderr: err2.stream,
      home,
      cwd: dir,
      which: () => null,
    });
    assert.equal(code2, 1);
    assert.match(err2.text(), /nope/);

    const out3 = makeBufferStream();
    const err3 = makeBufferStream();
    const code3 = await runAgentSetup(["--target", "cursor", "--toolset", "security", "--print-config"], {
      isTty: false,
      stdout: out3.stream,
      stderr: err3.stream,
      home,
      cwd: dir,
      which: () => null,
    });
    assert.equal(code3, 0);
    assert.match(out3.text(), /https:\/\/api\.gitlytics\.dev\/mcp\/x\/security/);
    assert.equal(fs.existsSync(path.join(home, ".cursor", "mcp.json")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("maybePrintHint writes once to stderr and stays silent for mcp, json, non-tty, CI, and opt-out", () => {
  const dir = makeTempDir();
  try {
    const home = path.join(dir, "home");
    const err1 = makeBufferStream();
    assert.equal(maybePrintHint("analyze", { stderr: err1.stream, env: {}, home, isTty: true, jsonOutput: false }), true);
    assert.match(err1.text(), /gitlytics setup/);

    const err2 = makeBufferStream();
    assert.equal(maybePrintHint("analyze", { stderr: err2.stream, env: {}, home, isTty: true, jsonOutput: false }), false);
    assert.equal(err2.text(), "");

    const freshHome = path.join(dir, "fresh");
    for (const opts of [
      { cmd: "mcp", env: {}, isTty: true, jsonOutput: false },
      { cmd: "setup", env: {}, isTty: true, jsonOutput: false },
      { cmd: "install-mcp", env: {}, isTty: true, jsonOutput: false },
      { cmd: "analyze", env: { GITLYTICS_NO_HINTS: "1" }, isTty: true, jsonOutput: false },
      { cmd: "analyze", env: { CI: "true" }, isTty: true, jsonOutput: false },
      { cmd: "analyze", env: {}, isTty: false, jsonOutput: false },
      { cmd: "analyze", env: {}, isTty: true, jsonOutput: true },
    ]) {
      const s = makeBufferStream();
      assert.equal(
        maybePrintHint(opts.cmd, { stderr: s.stream, env: opts.env, home: freshHome, isTty: opts.isTty, jsonOutput: opts.jsonOutput }),
        false,
      );
      assert.equal(s.text(), "");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
