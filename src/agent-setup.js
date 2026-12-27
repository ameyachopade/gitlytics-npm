/**
 * Interactive coding-agent MCP configuration helper (`gitlytics setup`).
 * Zero runtime dependencies: built-in Node.js modules only.
 *
 * Verified config shapes:
 * - Antigravity: ~/.gemini/config/mcp_config.json (project: .agents/mcp_config.json)
 * - Cursor: ~/.cursor/mcp.json (project: .cursor/mcp.json)
 * - OpenCode: ~/.config/opencode/opencode.json (project: opencode.json, nested under mcp.servers)
 * - Claude Code: `claude mcp add --transport http --scope user|project` (project fallback: .mcp.json)
 * - OpenAI Codex: `codex mcp add <key> --url <url>` (fallback: TOML snippet for config.toml)
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { parseArgs } from "node:util";

export const CLOUD_OAUTH_URL = "https://api.gitlytics.dev/mcp-oauth";
export const CLOUD_TOOLSETS = ["core", "security", "triage", "showcase", "docs"];
const HINT_SILENCED_COMMANDS = new Set(["mcp", "setup", "install-mcp"]);
const CI_ENV_VARS = ["CI", "GITHUB_ACTIONS", "GITLAB_CI", "BUILDKITE", "JENKINS_URL"];

function defaultWhich(binary) {
  const pathEnv = process.env.PATH || "";
  const exts = process.platform === "win32" ? [".cmd", ".exe", ".bat", ""] : [""];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, `${binary}${ext}`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function defaultRunner(cmd, args) {
  const res = spawnSync(cmd, args, { encoding: "utf8", shell: false });
  return {
    returncode: typeof res.status === "number" ? res.status : 1,
    stdout: res.stdout || "",
    stderr: res.stderr || (res.error ? res.error.message : ""),
  };
}

function formatCmdDisplay(args) {
  return args.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(" ");
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function buildServerEntry({ mode = "cloud", toolset = null, dataDir = null } = {}) {
  if (mode === "cloud") {
    let url = CLOUD_OAUTH_URL;
    if (toolset) {
      if (!CLOUD_TOOLSETS.includes(toolset)) {
        throw new Error(`Unknown toolset '${toolset}'. Expected one of: ${CLOUD_TOOLSETS.join(", ")}.`);
      }
      url = `https://api.gitlytics.dev/mcp/x/${toolset}`;
    }
    return { key: "gitlytics", url, command: null };
  }
  if (mode === "local") {
    const resolvedDir = String(dataDir || "./data");
    return {
      key: "gitlytics-local",
      url: null,
      command: ["python", "-m", "gitlytics", "mcp", "--data-dir", resolvedDir],
    };
  }
  throw new Error(`Unknown mode '${mode}'. Expected 'cloud' or 'local'.`);
}

function atomicWriteText(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = path.join(
    path.dirname(filePath),
    `.gitlytics-setup-${process.pid}-${Date.now()}.tmp`,
  );
  try {
    fs.writeFileSync(tmpPath, text, "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failures after write errors.
    }
    throw err;
  }
}

function backupOnce(filePath) {
  if (!fs.existsSync(filePath)) return;
  const bakPath = `${filePath}.gitlytics.bak`;
  if (!fs.existsSync(bakPath)) {
    fs.copyFileSync(filePath, bakPath);
  }
}

function readJsonObject(filePath) {
  if (!fs.existsSync(filePath)) return { data: {}, error: null };
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    return { data: null, error: `Could not read ${filePath}: ${err.message}` };
  }
  if (!raw.trim()) return { data: {}, error: null };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { data: null, error: `Existing file ${filePath} does not contain a JSON object; leaving untouched.` };
    }
    return { data: parsed, error: null };
  } catch (err) {
    return { data: null, error: `Existing file ${filePath} is not strict JSON (${err.message}); leaving untouched.` };
  }
}

function ensureNestedObject(root, keys) {
  let cur = root;
  for (const key of keys) {
    if (cur[key] === undefined || cur[key] === null) {
      cur[key] = {};
    } else if (typeof cur[key] !== "object" || Array.isArray(cur[key])) {
      return { container: null, error: `Key '${key}' is not a JSON object; leaving file untouched.` };
    }
    cur = cur[key];
  }
  return { container: cur, error: null };
}

function getNestedObject(root, keys) {
  let cur = root;
  for (const key of keys) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur) || !(key in cur)) return null;
    cur = cur[key];
  }
  return cur && typeof cur === "object" && !Array.isArray(cur) ? cur : null;
}

export function mergeJsonServer(filePath, serversPath, entryKey, value, { dryRun = false } = {}) {
  const { data, error } = readJsonObject(filePath);
  if (data === null) {
    const snippet = JSON.stringify({ [serversPath[serversPath.length - 1]]: { [entryKey]: value } }, null, 2);
    return { status: "manual", detail: `${error}\nAdd manually:\n${snippet}`, path: filePath };
  }
  const { container, error: nestErr } = ensureNestedObject(data, serversPath);
  if (container === null) {
    return { status: "manual", detail: nestErr, path: filePath };
  }
  if (deepEqual(container[entryKey], value)) {
    return { status: "unchanged", detail: `${entryKey} is already configured in ${filePath}`, path: filePath };
  }
  container[entryKey] = value;
  if (dryRun) {
    return { status: "added", detail: `[dry-run] Would write ${entryKey} to ${filePath}`, path: filePath };
  }
  backupOnce(filePath);
  atomicWriteText(filePath, `${JSON.stringify(data, null, 2)}\n`);
  return { status: "added", detail: `Configured ${entryKey} in ${filePath}`, path: filePath };
}

export function removeJsonServer(filePath, serversPath, entryKey, expectedValue, { dryRun = false } = {}) {
  if (!fs.existsSync(filePath)) {
    return { status: "unchanged", detail: `${filePath} does not exist`, path: filePath };
  }
  const { data, error } = readJsonObject(filePath);
  if (data === null) {
    return { status: "manual", detail: error, path: filePath };
  }
  const container = getNestedObject(data, serversPath);
  if (!container || !(entryKey in container)) {
    return { status: "unchanged", detail: `${entryKey} not present in ${filePath}`, path: filePath };
  }
  if (!deepEqual(container[entryKey], expectedValue)) {
    return { status: "skipped", detail: `Leaving customized ${entryKey} entry in ${filePath} untouched.`, path: filePath };
  }
  if (dryRun) {
    return { status: "removed", detail: `[dry-run] Would remove ${entryKey} from ${filePath}`, path: filePath };
  }
  backupOnce(filePath);
  delete container[entryKey];
  atomicWriteText(filePath, `${JSON.stringify(data, null, 2)}\n`);
  return { status: "removed", detail: `Removed ${entryKey} from ${filePath}`, path: filePath };
}

function makeJsonAdapter({
  name,
  detectDir,
  detectBins,
  globalRel,
  projectRel,
  serversPath,
  entryBuilder,
  checkJsoncSibling = false,
}) {
  const configPath = (scope, { home = os.homedir(), cwd = process.cwd() } = {}) =>
    scope === "project" ? path.join(cwd, ...projectRel) : path.join(home, ...globalRel);

  const renderSnippet = (entry) => {
    const payload = {};
    let cur = payload;
    for (let i = 0; i < serversPath.length; i += 1) {
      const key = serversPath[i];
      cur[key] = i === serversPath.length - 1 ? { [entry.key]: entryBuilder(entry) } : {};
      cur = cur[key];
    }
    return JSON.stringify(payload, null, 2);
  };

  const jsoncSibling = (filePath) => {
    if (!checkJsoncSibling) return null;
    const candidate = filePath.replace(/\.json$/i, ".jsonc");
    return fs.existsSync(candidate) ? candidate : null;
  };

  return {
    name,
    detect({ home = os.homedir(), which = defaultWhich } = {}) {
      if (fs.existsSync(path.join(home, detectDir))) return true;
      return detectBins.some((b) => which(b) !== null);
    },
    configPath,
    renderSnippet,
    apply(entry, scope, { dryRun = false, home = os.homedir(), cwd = process.cwd() } = {}) {
      const target = configPath(scope, { home, cwd });
      const jsonc = jsoncSibling(target);
      if (jsonc) {
        return {
          status: "manual",
          detail: `Found ${jsonc}; refusing to rewrite JSONC comments automatically.\nAdd manually:\n${renderSnippet(entry)}`,
          path: jsonc,
        };
      }
      return mergeJsonServer(target, serversPath, entry.key, entryBuilder(entry), { dryRun });
    },
    remove(entry, scope, { dryRun = false, home = os.homedir(), cwd = process.cwd() } = {}) {
      const target = configPath(scope, { home, cwd });
      const jsonc = jsoncSibling(target);
      if (jsonc) {
        return { status: "manual", detail: `Found ${jsonc}; remove '${entry.key}' manually to preserve comments.`, path: jsonc };
      }
      return removeJsonServer(target, serversPath, entry.key, entryBuilder(entry), { dryRun });
    },
  };
}

const claudeAdapter = {
  name: "claude",
  detect({ home = os.homedir(), which = defaultWhich } = {}) {
    return which("claude") !== null || fs.existsSync(path.join(home, ".claude.json")) || fs.existsSync(path.join(home, ".claude"));
  },
  configPath(scope, { home = os.homedir(), cwd = process.cwd() } = {}) {
    return scope === "project" ? path.join(cwd, ".mcp.json") : path.join(home, ".claude.json");
  },
  _jsonValue(entry) {
    return entry.url ? { type: "http", url: entry.url } : { command: entry.command[0], args: entry.command.slice(1) };
  },
  _addArgs(entry, scope) {
    const cliScope = scope === "project" ? "project" : "user";
    if (entry.url) return ["claude", "mcp", "add", "--transport", "http", "--scope", cliScope, entry.key, entry.url];
    return ["claude", "mcp", "add", "--scope", cliScope, entry.key, "--", ...entry.command];
  },
  renderSnippet(entry, scope) {
    return formatCmdDisplay(this._addArgs(entry, scope));
  },
  apply(entry, scope, { dryRun = false, home = os.homedir(), cwd = process.cwd(), which = defaultWhich, runner = defaultRunner } = {}) {
    const cmd = this._addArgs(entry, scope);
    if (which("claude") !== null) {
      if (dryRun) return { status: "added", detail: `[dry-run] Would run: ${formatCmdDisplay(cmd)}`, path: null };
      const proc = runner(cmd[0], cmd.slice(1));
      if (proc.returncode === 0) return { status: "added", detail: `Registered ${entry.key} with Claude Code (${scope}).`, path: null };
      return { status: "manual", detail: `claude mcp add failed (${String(proc.stderr || proc.stdout).trim()}); run manually:\n${formatCmdDisplay(cmd)}`, path: null };
    }
    if (scope === "project") {
      return mergeJsonServer(this.configPath(scope, { home, cwd }), ["mcpServers"], entry.key, this._jsonValue(entry), { dryRun });
    }
    return { status: "manual", detail: `\`claude\` binary not found on PATH. Run manually:\n${formatCmdDisplay(cmd)}`, path: this.configPath(scope, { home, cwd }) };
  },
  remove(entry, scope, { dryRun = false, home = os.homedir(), cwd = process.cwd(), which = defaultWhich, runner = defaultRunner } = {}) {
    const cliScope = scope === "project" ? "project" : "user";
    const cmd = ["claude", "mcp", "remove", "--scope", cliScope, entry.key];
    if (which("claude") !== null) {
      if (dryRun) return { status: "removed", detail: `[dry-run] Would run: ${formatCmdDisplay(cmd)}`, path: null };
      const proc = runner(cmd[0], cmd.slice(1));
      if (proc.returncode === 0) return { status: "removed", detail: `Removed ${entry.key} from Claude Code (${scope}).`, path: null };
      return { status: "manual", detail: `Run manually:\n${formatCmdDisplay(cmd)}`, path: null };
    }
    if (scope === "project") {
      return removeJsonServer(this.configPath(scope, { home, cwd }), ["mcpServers"], entry.key, this._jsonValue(entry), { dryRun });
    }
    return { status: "manual", detail: `\`claude\` binary not found on PATH. Run manually:\n${formatCmdDisplay(cmd)}`, path: this.configPath(scope, { home, cwd }) };
  },
};

const codexAdapter = {
  name: "codex",
  detect({ home = os.homedir(), which = defaultWhich } = {}) {
    return which("codex") !== null || fs.existsSync(path.join(home, ".codex"));
  },
  configPath(scope, { home = os.homedir(), cwd = process.cwd() } = {}) {
    return scope === "project" ? path.join(cwd, ".codex", "config.toml") : path.join(home, ".codex", "config.toml");
  },
  _addArgs(entry) {
    if (entry.url) return ["codex", "mcp", "add", entry.key, "--url", entry.url];
    return ["codex", "mcp", "add", entry.key, "--", ...entry.command];
  },
  renderSnippet(entry, scope) {
    if (scope === "project") {
      if (entry.url) return `[mcp_servers.${entry.key}]\nurl = "${entry.url}"`;
      const argsToml = entry.command.slice(1).map((a) => JSON.stringify(a)).join(", ");
      return `[mcp_servers.${entry.key}]\ncommand = ${JSON.stringify(entry.command[0])}\nargs = [${argsToml}]`;
    }
    return formatCmdDisplay(this._addArgs(entry));
  },
  apply(entry, scope, { dryRun = false, home = os.homedir(), cwd = process.cwd(), which = defaultWhich, runner = defaultRunner } = {}) {
    const target = this.configPath(scope, { home, cwd });
    if (scope === "project") {
      return { status: "manual", detail: `Add to ${target}:\n${this.renderSnippet(entry, scope)}`, path: target };
    }
    const cmd = this._addArgs(entry);
    if (which("codex") === null) {
      return { status: "manual", detail: `\`codex\` binary not found on PATH. Run manually:\n${formatCmdDisplay(cmd)}`, path: target };
    }
    if (dryRun) return { status: "added", detail: `[dry-run] Would run: ${formatCmdDisplay(cmd)}`, path: null };
    const proc = runner(cmd[0], cmd.slice(1));
    if (proc.returncode === 0) return { status: "added", detail: `Registered ${entry.key} with Codex.`, path: null };
    return { status: "manual", detail: `codex mcp add failed (${String(proc.stderr || proc.stdout).trim()}); run manually:\n${formatCmdDisplay(cmd)}`, path: null };
  },
  remove(entry, scope, { dryRun = false, home = os.homedir(), cwd = process.cwd(), which = defaultWhich, runner = defaultRunner } = {}) {
    const target = this.configPath(scope, { home, cwd });
    if (scope === "project") {
      return { status: "manual", detail: `Remove [mcp_servers.${entry.key}] from ${target}.`, path: target };
    }
    const cmd = ["codex", "mcp", "remove", entry.key];
    if (which("codex") === null) {
      return { status: "manual", detail: `\`codex\` binary not found on PATH. Run manually:\n${formatCmdDisplay(cmd)}`, path: target };
    }
    if (dryRun) return { status: "removed", detail: `[dry-run] Would run: ${formatCmdDisplay(cmd)}`, path: null };
    const proc = runner(cmd[0], cmd.slice(1));
    if (proc.returncode === 0) return { status: "removed", detail: `Removed ${entry.key} from Codex.`, path: null };
    return { status: "manual", detail: `Run manually:\n${formatCmdDisplay(cmd)}`, path: null };
  },
};

export const ADAPTERS = {
  antigravity: makeJsonAdapter({
    name: "antigravity",
    detectDir: path.join(".gemini", "config"),
    detectBins: ["agy"],
    globalRel: [".gemini", "config", "mcp_config.json"],
    projectRel: [".agents", "mcp_config.json"],
    serversPath: ["mcpServers"],
    entryBuilder: (entry) => (entry.url ? { serverUrl: entry.url } : { command: entry.command[0], args: entry.command.slice(1) }),
  }),
  claude: claudeAdapter,
  codex: codexAdapter,
  cursor: makeJsonAdapter({
    name: "cursor",
    detectDir: ".cursor",
    detectBins: ["cursor"],
    globalRel: [".cursor", "mcp.json"],
    projectRel: [".cursor", "mcp.json"],
    serversPath: ["mcpServers"],
    entryBuilder: (entry) => (entry.url ? { url: entry.url } : { type: "stdio", command: entry.command[0], args: entry.command.slice(1) }),
  }),
  opencode: makeJsonAdapter({
    name: "opencode",
    detectDir: path.join(".config", "opencode"),
    detectBins: ["opencode"],
    globalRel: [".config", "opencode", "opencode.json"],
    projectRel: ["opencode.json"],
    serversPath: ["mcp", "servers"],
    entryBuilder: (entry) => (entry.url ? { type: "remote", url: entry.url } : { type: "local", command: [...entry.command] }),
    checkJsoncSibling: true,
  }),
};

function printSnippets(targets, entry, scope, stdout) {
  for (const name of targets) {
    stdout.write(`\n[${name}] (${scope})\n${ADAPTERS[name].renderSnippet(entry, scope)}\n`);
  }
}

function askLine(stdin, stdout, promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: stdin, output: stdout });
    rl.question(promptText, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase());
    });
  });
}

export async function runAgentSetup(
  argv = [],
  {
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    isTty = Boolean(process.stdin.isTTY),
    home = os.homedir(),
    cwd = process.cwd(),
    which = defaultWhich,
    runner = defaultRunner,
  } = {},
) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        target: { type: "string" },
        scope: { type: "string", default: "global" },
        mode: { type: "string", default: "cloud" },
        toolset: { type: "string" },
        "data-dir": { type: "string", default: "./data" },
        yes: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        "print-config": { type: "boolean", default: false },
        uninstall: { type: "boolean", default: false },
      },
      allowPositionals: false,
    }));
  } catch (err) {
    stderr.write(`Error: ${err.message}\n`);
    return 1;
  }

  const scope = values.scope;
  if (scope !== "global" && scope !== "project") {
    stderr.write(`Error: Invalid --scope '${scope}'. Expected 'global' or 'project'.\n`);
    return 1;
  }

  let entry;
  try {
    entry = buildServerEntry({ mode: values.mode, toolset: values.toolset || null, dataDir: values["data-dir"] });
  } catch (err) {
    stderr.write(`Error: ${err.message}\n`);
    return 1;
  }

  let targets = [];
  if (values.target) {
    const names = [...new Set(values.target.split(",").map((p) => p.trim().toLowerCase()).filter(Boolean))];
    const unknown = names.filter((n) => !(n in ADAPTERS));
    if (unknown.length > 0) {
      stderr.write(`Error: Unknown target(s): ${unknown.join(", ")}. Allowed: ${Object.keys(ADAPTERS).sort().join(", ")}.\n`);
      return 1;
    }
    targets = names;
  } else {
    targets = Object.keys(ADAPTERS).filter((name) => ADAPTERS[name].detect({ home, which }));
  }

  if (values["print-config"]) {
    printSnippets(targets.length > 0 ? targets : Object.keys(ADAPTERS), entry, scope, stdout);
    return 0;
  }

  if (targets.length === 0) {
    stderr.write("No supported coding agents detected. Pass --target or --print-config.\n");
    printSnippets(Object.keys(ADAPTERS), entry, scope, stdout);
    return 2;
  }

  if (!values.yes && !values["dry-run"]) {
    if (!isTty) {
      stderr.write("Non-interactive session without --yes; printing config snippets without writing files.\n");
      printSnippets(targets, entry, scope, stdout);
      return 2;
    }
    if (!values.target) {
      stdout.write("Detected coding agents:\n");
      targets.forEach((name, idx) => stdout.write(`  ${idx + 1}. ${name}\n`));
      const answer = await askLine(stdin, stdout, "Select agents by number/name (comma-separated, 'all', or Enter to cancel): ");
      if (!answer) {
        stderr.write("Setup cancelled; no files were modified.\n");
        return 0;
      }
      if (answer !== "all") {
        const picked = [];
        for (const token of answer.split(",").map((t) => t.trim()).filter(Boolean)) {
          if (/^\d+$/.test(token)) {
            const pos = Number(token);
            if (pos >= 1 && pos <= targets.length) picked.push(targets[pos - 1]);
          } else if (targets.includes(token)) {
            picked.push(token);
          }
        }
        targets = [...new Set(picked)];
        if (targets.length === 0) {
          stderr.write("Setup cancelled; no files were modified.\n");
          return 0;
        }
      }
    } else {
      const verb = values.uninstall ? "Remove" : "Configure";
      const answer = await askLine(stdin, stdout, `${verb} Gitlytics MCP (${entry.key}, ${scope}) for: ${targets.join(", ")}? [y/N]: `);
      if (answer !== "y" && answer !== "yes") {
        stderr.write("Setup cancelled; no files were modified.\n");
        return 0;
      }
    }
  }

  let needsManual = false;
  for (const name of targets) {
    const adapter = ADAPTERS[name];
    const res = values.uninstall
      ? adapter.remove(entry, scope, { dryRun: values["dry-run"], home, cwd, which, runner })
      : adapter.apply(entry, scope, { dryRun: values["dry-run"], home, cwd, which, runner });
    if (res.status === "manual") needsManual = true;
    stdout.write(`[${name}] ${res.status}: ${res.detail}\n`);
  }
  return needsManual ? 2 : 0;
}

export function maybePrintHint(
  command,
  { stderr = process.stderr, env = process.env, home = os.homedir(), isTty = Boolean(process.stderr.isTTY), jsonOutput = false } = {},
) {
  if (!command || HINT_SILENCED_COMMANDS.has(command)) return false;
  if (jsonOutput) return false;
  const optOut = String(env.GITLYTICS_NO_HINTS || "").trim().toLowerCase();
  if (optOut === "1" || optOut === "true" || optOut === "yes") return false;
  if (CI_ENV_VARS.some((v) => String(env[v] || "").trim().length > 0)) return false;
  if (!isTty) return false;

  const marker = path.join(home, ".gitlytics", "hint-shown");
  if (fs.existsSync(marker)) return false;
  try {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, "1\n", "utf8");
  } catch {
    return false;
  }
  stderr.write("Tip: run `gitlytics setup` to connect Gitlytics MCP to your coding agents (set GITLYTICS_NO_HINTS=1 to silence).\n");
  return true;
}
