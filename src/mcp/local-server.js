/**
 * Zero-dependency local stdio MCP 2025-06-18 server mirroring Python `gitlytics mcp`.
 *
 * Security invariants:
 * - Tool schemas NEVER accept raw GitHub tokens (preventing secrets in chat transcripts).
 * - Live GitHub calls read GITLYTICS_TOKEN / GITHUB_TOKEN strictly from process.env.
 * - CSV vault queries enforce strict path containment under `dataDir`.
 * - `--readonly` blocks mutating tools before argument/disk/token/network access.
 * - `--lockdown` recursively scrubs untrusted free-text across tools and resources.
 * - stdout is reserved exclusively for JSON-RPC 2.0 lines.
 */

import readline from "node:readline";
import path from "node:path";
import { mergeAndWriteVault } from "../csv-vault.js";
import { fetchStarHistory, fetchTraffic } from "../github.js";
import { analyzeLocalRepo } from "../local-git.js";
import {
  readLocalAgentReadinessResource,
  readLocalCodeownersResource,
  readLocalPolicyResource,
  runLocalGateCheck,
  runLocalReleaseCheck,
  runLocalRepoAudit,
} from "../local-intelligence.js";
import { resolveContainedPath, validateOwnerRepo } from "../validation.js";
import { VERSION } from "../version.js";
import { buildWidgetBatch, buildWidgetEmbed } from "../widgets.js";
import {
  LOCAL_LEGACY_TOOL_ALIASES,
  LOCAL_PROMPT_DEFINITIONS,
  LOCAL_RESOURCE_DEFINITIONS,
  LOCAL_TOOLSETS,
  LOCAL_TOOL_ALLOWED_ARGS,
  LOCAL_TOOL_BY_NAME,
  LOCAL_TOOL_DEFINITIONS,
  LOCAL_WIDGET_BATCH_ONLY_KEYS,
  LOCAL_WIDGET_SINGLE_ONLY_KEYS,
  LocalMcpToolError,
  VALID_LOCAL_TOOLSET_NAMES,
  resolveLocalToolName,
} from "./schemas.js";
import { listVaultFiles, queryVaultWithPagination } from "./vault-pagination.js";

export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
export const LOCKDOWN_REDACTED_MARKER = "[redacted:lockdown]";
export const LOCAL_TOOLS = LOCAL_TOOL_DEFINITIONS;
export {
  LOCAL_LEGACY_TOOL_ALIASES,
  LOCAL_PROMPT_DEFINITIONS,
  LOCAL_RESOURCE_DEFINITIONS,
  LOCAL_TOOLSETS,
  LocalMcpToolError,
  VALID_LOCAL_TOOLSET_NAMES,
  resolveLocalToolName,
};

const TRUTHY_ENV = new Set(["1", "true", "yes", "on"]);
const GIT_REF_SAFE_RE = /^[A-Za-z0-9._/~^@-]{1,200}$/;

const LOCKDOWN_STRING_KEYS = new Set([
  "subject",
  "message",
  "commit_message",
  "body",
  "title",
  "pr_title",
  "release_title",
  "release_notes_markdown",
  "agent_prompt",
  "raw_content",
  "raw_text",
  "raw_yaml",
  "why_it_matters",
  "reason",
  "fix_prompt",
  "prompt",
  "how_to_fix",
  "autofix_label",
  "comment",
  "notes",
  "description",
  "proof",
  "summary",
  "detail",
  "pattern",
  "from",
  "to",
  "top_referrer",
  "top_referrers",
  "top_path",
  "top_paths",
  "referrers",
  "popular_paths",
  "referrer",
  "_raw_referrers",
  "_raw_paths",
  "suggested_codeowners_snippet",
  "suggested_patch",
  "branch",
  "head_branch",
  "base_branch",
  "since_tag",
  "author",
  "committer",
  "primary_author",
  "top_author",
  "author_name",
  "committer_name",
  "author_email",
  "committer_email",
  "email",
  "owner",
]);

const LOCKDOWN_LIST_KEYS = new Set([
  "guardrail_checks",
  "commit_messages",
  "comments",
  "authors",
  "reviewers",
  "owners",
  "suggested_owners",
  "declared_owners",
  "active_declared_owners",
  "stale_owners",
  "patch_suggestions",
  "warnings",
  "referrers",
  "popular_paths",
  "top_referrers",
  "top_paths",
]);

const LOCKDOWN_UNTRUSTED_ID_CONTAINERS = new Set(["repo_rules", "matched_rules", "forbidden_imports"]);
const LOCKDOWN_UNTRUSTED_PATH_CONTAINERS = new Set(["referrers", "popular_paths", "top_referrers", "top_paths"]);
const LOCKDOWN_FREE_TEXT_CONTAINERS = new Set(["code_guard"]);

function parseBoolEnv(val) {
  return TRUTHY_ENV.has(String(val ?? "").trim().toLowerCase());
}

function scrubLockdownValue(value, key = null, parentKey = null, inFreeText = false) {
  const insideFreeText = inFreeText || (key !== null && LOCKDOWN_FREE_TEXT_CONTAINERS.has(key));
  if (typeof value === "string") {
    if (insideFreeText) return LOCKDOWN_REDACTED_MARKER;
    if (key && LOCKDOWN_STRING_KEYS.has(key)) return LOCKDOWN_REDACTED_MARKER;
    if (key === "id" && parentKey && LOCKDOWN_UNTRUSTED_ID_CONTAINERS.has(parentKey)) {
      return LOCKDOWN_REDACTED_MARKER;
    }
    if ((key === "path" || key === "url") && parentKey && LOCKDOWN_UNTRUSTED_PATH_CONTAINERS.has(parentKey)) {
      return LOCKDOWN_REDACTED_MARKER;
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (insideFreeText || (key && LOCKDOWN_LIST_KEYS.has(key))) {
      return value.map((item) =>
        typeof item === "string"
          ? LOCKDOWN_REDACTED_MARKER
          : scrubLockdownValue(item, null, key, insideFreeText),
      );
    }
    return value.map((item) => scrubLockdownValue(item, null, key, insideFreeText));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const nextParent = v && typeof v === "object" ? k : parentKey;
      out[k] = scrubLockdownValue(v, k, nextParent, insideFreeText);
    }
    return out;
  }
  return value;
}

function applyLockdown(payload) {
  const scrubbed = scrubLockdownValue(payload);
  if (scrubbed && typeof scrubbed === "object" && !Array.isArray(scrubbed)) {
    const meta = scrubbed.meta && typeof scrubbed.meta === "object" && !Array.isArray(scrubbed.meta)
      ? { ...scrubbed.meta, lockdown: true }
      : { lockdown: true };
    scrubbed.meta = meta;
  }
  return scrubbed;
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function findClosestMatch(target, candidates, cutoff = 0.6) {
  if (!candidates || candidates.length === 0) return null;
  const t = String(target || "");
  let best = null;
  let bestScore = cutoff;
  for (const cand of candidates) {
    const maxLen = Math.max(t.length, cand.length);
    if (maxLen === 0) continue;
    const score = 1 - levenshtein(t, cand) / maxLen;
    if (score >= bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

function parseCsvOrArray(raw, paramName) {
  if (typeof raw === "string") {
    return raw.split(",").map((s) => s.trim()).filter(Boolean);
  }
  if (Array.isArray(raw)) {
    const items = [];
    for (const entry of raw) {
      if (typeof entry !== "string") throw new Error(`${paramName} entries must be strings.`);
      const cleaned = entry.trim();
      if (cleaned) items.push(cleaned);
    }
    return items;
  }
  throw new Error(`${paramName} must be a comma-separated string or array of strings.`);
}

export function resolveLocalEnabledTools({
  toolsets = undefined,
  exclude_tools = undefined,
  excludeTools = undefined,
  env = process.env,
} = {}) {
  const validDisplay = [...VALID_LOCAL_TOOLSET_NAMES].sort().join(", ");

  let rawToolsets;
  let toolsetsParam;
  if (toolsets === undefined || toolsets === null) {
    const envTs = env.GITLYTICS_MCP_TOOLSETS;
    rawToolsets = envTs && String(envTs).trim() ? envTs : null;
    toolsetsParam = "GITLYTICS_MCP_TOOLSETS";
  } else {
    rawToolsets = toolsets;
    toolsetsParam = "toolsets";
  }

  let activeToolsets;
  if (rawToolsets === null) {
    activeToolsets = new Set(Object.keys(LOCAL_TOOLSETS));
  } else {
    const parsedTs = parseCsvOrArray(rawToolsets, toolsetsParam).map((t) => t.toLowerCase());
    if (parsedTs.length === 0) {
      throw new Error(`${toolsetsParam} must specify at least one valid toolset. Valid toolsets: ${validDisplay}.`);
    }
    const invalid = [...new Set(parsedTs)].filter((t) => !VALID_LOCAL_TOOLSET_NAMES.has(t)).sort();
    if (invalid.length > 0) {
      throw new Error(`Invalid MCP toolset(s): ${JSON.stringify(invalid)}. Valid toolsets: ${validDisplay}.`);
    }
    activeToolsets = parsedTs.includes("all") ? new Set(Object.keys(LOCAL_TOOLSETS)) : new Set(parsedTs);
  }

  const explicitExclude = exclude_tools !== undefined ? exclude_tools : excludeTools;
  let rawExcluded;
  if (explicitExclude === undefined || explicitExclude === null) {
    const envEx = env.GITLYTICS_MCP_EXCLUDE_TOOLS;
    rawExcluded = envEx && String(envEx).trim() ? parseCsvOrArray(envEx, "GITLYTICS_MCP_EXCLUDE_TOOLS") : [];
  } else {
    rawExcluded = parseCsvOrArray(explicitExclude, "exclude_tools");
  }

  const excludedTools = new Set(rawExcluded.map((name) => resolveLocalToolName(name.toLowerCase())));
  const enabledTools = new Set();
  for (const ts of activeToolsets) {
    for (const toolName of LOCAL_TOOLSETS[ts]) {
      if (!excludedTools.has(toolName)) enabledTools.add(toolName);
    }
  }
  return { enabledTools, activeToolsets, excludedTools };
}

function isMutatingTool(canonicalName) {
  const def = LOCAL_TOOL_BY_NAME.get(canonicalName);
  return Boolean(def && def.annotations && def.annotations.readOnlyHint === false);
}

function buildUnknownArgsError(toolName, unknown, allowed) {
  const allowedSorted = [...allowed].sort();
  const hints = [];
  for (const badKey of unknown) {
    const match = findClosestMatch(badKey, allowedSorted);
    if (match) hints.push(`did you mean '${match}'?`);
  }
  if (hints.length > 0) {
    const hintText = hints.join("; ");
    return new LocalMcpToolError(
      `Unsupported argument(s) for ${toolName}: ${JSON.stringify(unknown)} (${hintText}).`,
      {
        code: "invalid_arguments",
        suggestion: `Check parameter names for ${toolName}: ${hintText} Allowed: ${allowedSorted.join(", ")}.`,
      },
    );
  }
  return new LocalMcpToolError(
    `Unsupported argument(s) for ${toolName}: ${JSON.stringify(unknown)}.`,
    {
      code: "invalid_arguments",
      suggestion: `Allowed parameters for ${toolName}: ${allowedSorted.join(", ")}.`,
    },
  );
}

function validateToolArguments(toolName, schema, args) {
  const properties = schema.properties || {};
  const required = schema.required || [];
  for (const reqKey of required) {
    if (!(reqKey in args) || args[reqKey] === null || args[reqKey] === undefined) {
      throw new LocalMcpToolError(
        `Missing required argument '${reqKey}' for ${toolName}.`,
        {
          code: "invalid_arguments",
          suggestion: `Provide required parameter '${reqKey}' when calling ${toolName}.`,
        },
      );
    }
  }

  for (const [key, val] of Object.entries(args)) {
    const prop = properties[key];
    if (!prop || typeof prop !== "object") continue;
    const expected = prop.type;
    if (expected === "boolean") {
      if (typeof val !== "boolean") {
        throw new LocalMcpToolError(`Argument '${key}' for ${toolName} must be a boolean.`, {
          code: "invalid_arguments",
          suggestion: `Pass true or false (JSON boolean) for '${key}'.`,
        });
      }
    } else if (expected === "integer") {
      if (typeof val !== "number" || !Number.isInteger(val)) {
        throw new LocalMcpToolError(`Argument '${key}' for ${toolName} must be an integer.`, {
          code: "invalid_arguments",
          suggestion: `Pass a JSON integer for '${key}'.`,
        });
      }
      if (prop.minimum !== undefined && val < prop.minimum) {
        throw new LocalMcpToolError(`Argument '${key}' for ${toolName} must be >= ${prop.minimum} (got ${val}).`, {
          code: "invalid_arguments",
          suggestion: `Pass an integer between ${prop.minimum} and ${prop.maximum}.`,
        });
      }
      if (prop.maximum !== undefined && val > prop.maximum) {
        throw new LocalMcpToolError(`Argument '${key}' for ${toolName} must be <= ${prop.maximum} (got ${val}).`, {
          code: "invalid_arguments",
          suggestion: `Pass an integer between ${prop.minimum} and ${prop.maximum}.`,
        });
      }
    } else if (expected === "string") {
      if (typeof val !== "string") {
        throw new LocalMcpToolError(`Argument '${key}' for ${toolName} must be a string.`, {
          code: "invalid_arguments",
        });
      }
      if (prop.enum && !prop.enum.includes(val)) {
        throw new LocalMcpToolError(`Argument '${key}' for ${toolName} must be one of ${JSON.stringify(prop.enum)}.`, {
          code: "invalid_arguments",
          suggestion: `Use one of: ${prop.enum.join(", ")}.`,
        });
      }
    } else if (expected === "array") {
      if (!Array.isArray(val)) {
        throw new LocalMcpToolError(`Argument '${key}' for ${toolName} must be an array.`, {
          code: "invalid_arguments",
        });
      }
      if (prop.minItems !== undefined && val.length < prop.minItems) {
        throw new LocalMcpToolError(`Argument '${key}' for ${toolName} must contain at least ${prop.minItems} item(s).`, {
          code: "invalid_arguments",
        });
      }
      if (prop.maxItems !== undefined && val.length > prop.maxItems) {
        throw new LocalMcpToolError(`Argument '${key}' for ${toolName} must contain at most ${prop.maxItems} item(s).`, {
          code: "invalid_arguments",
        });
      }
      const itemType = prop.items && prop.items.type;
      if (itemType === "string" && val.some((el) => typeof el !== "string")) {
        throw new LocalMcpToolError(`All elements of '${key}' for ${toolName} must be strings.`, {
          code: "invalid_arguments",
        });
      }
      if (itemType === "object" && val.some((el) => !el || typeof el !== "object" || Array.isArray(el))) {
        throw new LocalMcpToolError(`All elements of '${key}' for ${toolName} must be JSON objects.`, {
          code: "invalid_arguments",
        });
      }
    } else if (expected === "object") {
      if (!val || typeof val !== "object" || Array.isArray(val)) {
        throw new LocalMcpToolError(`Argument '${key}' for ${toolName} must be a JSON object.`, {
          code: "invalid_arguments",
        });
      }
    }
  }
}

function validatePromptPath(raw) {
  if (raw === undefined || raw === null) return ".";
  if (typeof raw !== "string") throw new Error("Prompt argument 'path' must be a string.");
  const cleaned = raw.trim();
  if (!cleaned) return ".";
  if (cleaned.length > 256 || cleaned.startsWith("-")) {
    throw new Error("Invalid prompt argument 'path'.");
  }
  if (/[\x00-\x1f\x7f'"`]/.test(cleaned)) {
    throw new Error("Prompt argument 'path' contains forbidden characters.");
  }
  if (cleaned.replace(/\\/g, "/").split("/").includes("..")) {
    throw new Error("Prompt argument 'path' must not contain '..' traversal segments.");
  }
  return cleaned;
}

function validatePromptSinceTag(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") throw new Error("Prompt argument 'since_tag' must be a string.");
  const cleaned = raw.trim();
  if (!cleaned) return null;
  if (cleaned.startsWith("-") || cleaned.includes("..") || !GIT_REF_SAFE_RE.test(cleaned)) {
    throw new Error("Prompt argument 'since_tag' must be a valid Git tag or ref.");
  }
  return cleaned;
}

function toolResponse(payload, isError = false, textOverride = null) {
  const text = textOverride !== null ? textOverride : JSON.stringify(payload, null, 2);
  const out = {
    content: [{ type: "text", text }],
    isError,
  };
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    out.structuredContent = payload;
  }
  return out;
}

function resolveAllowedRoot(explicitAllowedRoot, env) {
  if (explicitAllowedRoot) return path.resolve(explicitAllowedRoot);
  const envRoot = String(env.GITLYTICS_ANALYZE_ROOT || "").trim();
  if (envRoot) return path.resolve(envRoot);
  return path.resolve(process.cwd());
}

export function createLocalMcpServer({
  dataDir = "./data",
  env = process.env,
  fetchImpl = fetch,
  readonly = undefined,
  lockdown = undefined,
  allowedRoot = null,
  toolsets = undefined,
  exclude_tools = undefined,
  excludeTools = undefined,
} = {}) {
  const isReadonly = readonly !== undefined ? Boolean(readonly) : parseBoolEnv(env.GITLYTICS_MCP_READONLY);
  const isLockdown = lockdown !== undefined ? Boolean(lockdown) : parseBoolEnv(env.GITLYTICS_MCP_LOCKDOWN);
  const { enabledTools, activeToolsets, excludedTools } = resolveLocalEnabledTools({
    toolsets,
    exclude_tools,
    excludeTools,
    env,
  });

  const finalize = (payload, textOverride = null) => {
    if (isLockdown) {
      return toolResponse(applyLockdown(payload), false, null);
    }
    return toolResponse(payload, false, textOverride);
  };

  const getAllowedRoot = () => resolveAllowedRoot(allowedRoot, env);

  const readResource = (uri) => {
    let parsed;
    try {
      parsed = new URL(uri);
    } catch {
      return null;
    }
    const baseUri = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    const relPath = parsed.searchParams.get("path") || ".";
    const hasQuery = Boolean(parsed.search);

    let data = null;
    if (baseUri === "gitlytics://local/vault-summary" && !hasQuery) {
      data = queryVaultWithPagination({ dataDir, days: 90, granularity: "summary" });
    } else if (baseUri === "gitlytics://local/files" && !hasQuery) {
      data = {
        data_dir: path.resolve(dataDir),
        files: listVaultFiles(dataDir),
        meta: { source: "local_csv_vault", truncated: false },
      };
    } else if (baseUri === "gitlytics://local/policy") {
      data = readLocalPolicyResource(relPath, getAllowedRoot());
    } else if (baseUri === "gitlytics://local/agent-readiness") {
      data = readLocalAgentReadinessResource(relPath, getAllowedRoot());
    } else if (baseUri === "gitlytics://local/codeowners") {
      data = readLocalCodeownersResource(relPath, getAllowedRoot());
    } else {
      return null;
    }

    if (isLockdown) data = applyLockdown(data);
    return {
      contents: [
        {
          uri,
          mimeType: "application/json",
          text: JSON.stringify(data),
        },
      ],
    };
  };

  const getPrompt = (name, args = {}) => {
    const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};
    if (name === "audit_local_vault") {
      const days = Number(safeArgs.days || 90);
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        throw new Error("Prompt argument 'days' must be an integer between 1 and 3650.");
      }
      return {
        description: LOCAL_PROMPT_DEFINITIONS[0].description,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text:
                `Audit the local Gitlytics CSV vault over the last ${days} days.\n` +
                `1. Call local_vault_summary(days=${days}) to inspect tracked repos and date coverage.\n` +
                `2. Call local_query_csv_vault(days=${days}, granularity='weekly') for trend velocity.\n` +
                "3. Summarize views, clones, clone-to-visitor ratio, and any missing archive days.",
            },
          },
        ],
      };
    }
    if (name === "create_badge_row") {
      const [owner, repo] = validateOwnerRepo(safeArgs.owner, safeArgs.repo);
      const theme = String(safeArgs.theme || "gitlytics-dark").trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(theme)) {
        throw new Error("Invalid prompt argument 'theme'.");
      }
      return {
        description: LOCAL_PROMPT_DEFINITIONS[1].description,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text:
                `Build a unified Gitlytics badge row for ${owner}/${repo}.\n` +
                `Call local_widget_embed once with defaults={owner: '${owner}', repo: '${repo}', theme: '${theme}', variant: 'clay'}, ` +
                "layout='inline_markdown', and items for live_badge (views, clones, stars) plus stack tech_badges.",
            },
          },
        ],
      };
    }
    if (name === "pre_commit_guard") {
      const repoPath = validatePromptPath(safeArgs.path);
      const rawStaged = safeArgs.staged === undefined ? true : safeArgs.staged;
      let useStaged;
      if (typeof rawStaged === "boolean") {
        useStaged = rawStaged;
      } else if (typeof rawStaged === "string" && ["true", "false", "1", "0", "yes", "no"].includes(rawStaged.trim().toLowerCase())) {
        useStaged = !["false", "0", "no"].includes(rawStaged.trim().toLowerCase());
      } else {
        throw new Error("Prompt argument 'staged' must be a boolean or 'true'/'false'.");
      }
      return {
        description: LOCAL_PROMPT_DEFINITIONS[2].description,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text:
                `Run a pre-commit behavioral risk guard on '${repoPath}'.\n` +
                `1. Call local_gate_check(path='${repoPath}', staged=${useStaged}) to inspect risk level, matched .gitlytics.yml rules, and missing co-change partners.\n` +
                "2. Read gitlytics://local/policy and gitlytics://local/codeowners if rules or owners are flagged.\n" +
                "3. Report blocking issues and suggested reviewers before committing.",
            },
          },
        ],
      };
    }
    if (name === "release_readiness_audit") {
      const repoPath = validatePromptPath(safeArgs.path);
      const sinceTag = validatePromptSinceTag(safeArgs.since_tag);
      const tagArg = sinceTag ? `, since_tag='${sinceTag}'` : "";
      return {
        description: LOCAL_PROMPT_DEFINITIONS[3].description,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text:
                `Run an offline pre-release readiness audit on '${repoPath}'.\n` +
                `1. Call local_release_check(path='${repoPath}'${tagArg}) to check changes since the base tag.\n` +
                `2. Call local_repo_audit(path='${repoPath}', days=90) to inspect agent readiness and CODEOWNERS drift.\n` +
                "3. Summarize release blockers and recommended pre-tag actions.",
            },
          },
        ],
      };
    }
    return null;
  };

  const callTool = async (name, rawArgs) => {
    if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
      return toolResponse(
        new LocalMcpToolError("Tool arguments must be a JSON object.", { code: "invalid_arguments" }).toPayload(),
        true,
      );
    }

    const canonicalName = resolveLocalToolName(name);
    const allowed = LOCAL_TOOL_ALLOWED_ARGS.get(canonicalName);
    if (!allowed) {
      const pool = [...enabledTools].sort();
      const match = findClosestMatch(name, pool);
      const suggestion = match ? `Did you mean '${match}'?` : null;
      return toolResponse(
        new LocalMcpToolError(`Unknown tool: ${name}`, { code: "unknown_tool", suggestion }).toPayload(),
        true,
      );
    }

    // Enforce --readonly and toolset/exclude policies BEFORE arg checks, disk, or network.
    if (isReadonly && isMutatingTool(canonicalName)) {
      return toolResponse(
        new LocalMcpToolError(`Tool '${canonicalName}' is blocked in --readonly mode.`, {
          code: "readonly_blocked",
          suggestion: "Restart `gitlytics mcp` without `--readonly` to allow mutating operations.",
        }).toPayload(),
        true,
      );
    }

    if (!enabledTools.has(canonicalName)) {
      const reason = excludedTools.has(canonicalName)
        ? `Tool '${canonicalName}' is disabled by --exclude-tools.`
        : `Tool '${canonicalName}' is disabled under active toolsets (${[...activeToolsets].sort().join(", ")}).`;
      const suggestion = excludedTools.has(canonicalName)
        ? `Remove '${canonicalName}' from --exclude-tools / GITLYTICS_MCP_EXCLUDE_TOOLS to enable it.`
        : "Include its toolset via --toolsets (vault, git, widgets, or all).";
      return toolResponse(
        new LocalMcpToolError(reason, { code: "tool_disabled", suggestion }).toPayload(),
        true,
      );
    }

    const unknown = Object.keys(rawArgs).filter((k) => !allowed.has(k)).sort();
    if (unknown.length > 0) {
      return toolResponse(buildUnknownArgsError(name, unknown, allowed).toPayload(), true);
    }

    const toolDef = LOCAL_TOOL_BY_NAME.get(canonicalName);
    try {
      validateToolArguments(name, toolDef.inputSchema, rawArgs);
    } catch (err) {
      if (err instanceof LocalMcpToolError) {
        return toolResponse(err.toPayload(), true);
      }
      return toolResponse(
        new LocalMcpToolError(err instanceof Error ? err.message : String(err), { code: "invalid_arguments" }).toPayload(),
        true,
      );
    }

    const token = String(env.GITLYTICS_TOKEN || env.GITHUB_TOKEN || "").trim();

    try {
      if (canonicalName === "local_vault_summary") {
        const summary = queryVaultWithPagination({
          dataDir,
          days: rawArgs.days ?? 90,
          granularity: "summary",
        });
        summary.files = listVaultFiles(dataDir);
        return finalize(summary);
      }

      if (canonicalName === "local_query_csv_vault") {
        const targetDir = rawArgs.sub_dir ? resolveContainedPath(dataDir, rawArgs.sub_dir) : dataDir;
        const result = queryVaultWithPagination({
          dataDir: targetDir,
          subDir: rawArgs.sub_dir || "",
          repoName: rawArgs.repo_name || null,
          days: rawArgs.days ?? 90,
          granularity: rawArgs.granularity || "daily",
          limit: rawArgs.limit ?? null,
          cursor: rawArgs.cursor ?? null,
        });
        return finalize(result);
      }

      if (canonicalName === "local_fetch_traffic") {
        if (!token) {
          throw new LocalMcpToolError("Missing GITLYTICS_TOKEN or GITHUB_TOKEN in process environment.", {
            code: "missing_token",
            suggestion: "Configure GITLYTICS_TOKEN or GITHUB_TOKEN in the MCP client environment.",
          });
        }
        const res = await fetchTraffic({
          token,
          repoName: rawArgs.repo_name || null,
          returnFormat: rawArgs.return_format || "summary",
          publicOnly: !rawArgs.include_private,
          fetchImpl,
        });
        return finalize({
          repositories: res.repositories || undefined,
          records: res.records || undefined,
          meta: { source: "github_live_api", window_days: 14, truncated: false },
        });
      }

      if (canonicalName === "local_sync_archive") {
        if (!token) {
          throw new LocalMcpToolError("Missing GITLYTICS_TOKEN or GITHUB_TOKEN in process environment.", {
            code: "missing_token",
            suggestion: "Configure GITLYTICS_TOKEN or GITHUB_TOKEN in the MCP client environment.",
          });
        }
        const { records } = await fetchTraffic({
          token,
          repoName: rawArgs.repo_name || null,
          publicOnly: rawArgs.public_only === undefined ? true : rawArgs.public_only,
          fetchImpl,
        });
        const written = mergeAndWriteVault(records, {
          dataDir,
          outputMode: rawArgs.output_mode || "monthly",
        });
        return finalize({
          synced_records: records.length,
          ...written,
          meta: { source: "local_csv_vault", window_days: 14, truncated: false },
        });
      }

      if (canonicalName === "local_star_history") {
        const [owner, repo] = validateOwnerRepo(rawArgs.owner, rawArgs.repo);
        const points = await fetchStarHistory(owner, repo, { token, fetchImpl });
        return finalize({
          repository: `${owner}/${repo}`,
          points_count: points.length,
          latest_stars: points.length > 0 ? points[points.length - 1].stars : 0,
          points,
          meta: { source: "github_star_history", truncated: false },
        });
      }

      if (canonicalName === "local_repo_analyze") {
        const report = analyzeLocalRepo({
          repoPath: rawArgs.path || ".",
          days: rawArgs.days ?? 90,
          allowedRoot: getAllowedRoot(),
        });
        return finalize({
          ...report,
          meta: { source: "local_git", window_days: report.days, truncated: false },
        });
      }

      if (canonicalName === "local_gate_check") {
        const gate = runLocalGateCheck({
          repoPath: rawArgs.path || ".",
          baseRef: rawArgs.base_ref || null,
          headRef: rawArgs.head_ref || null,
          files: rawArgs.files || null,
          staged: Boolean(rawArgs.staged),
          mode: rawArgs.mode || null,
          allowedRoot: getAllowedRoot(),
        });
        return finalize(gate);
      }

      if (canonicalName === "local_release_check") {
        const rel = runLocalReleaseCheck({
          repoPath: rawArgs.path || ".",
          sinceTag: rawArgs.since_tag || null,
          allowedRoot: getAllowedRoot(),
        });
        return finalize(rel);
      }

      if (canonicalName === "local_repo_audit") {
        const audit = runLocalRepoAudit({
          repoPath: rawArgs.path || ".",
          days: rawArgs.days ?? 90,
          includeMermaid: Boolean(rawArgs.include_mermaid),
          allowedRoot: getAllowedRoot(),
        });
        return finalize(audit);
      }

      if (canonicalName === "local_widget_embed") {
        if (name === "local_build_widget_embed") {
          const batchOnly = Object.keys(rawArgs).filter((k) => LOCAL_WIDGET_BATCH_ONLY_KEYS.has(k)).sort();
          if (batchOnly.length > 0) {
            throw new LocalMcpToolError(`Unsupported batch parameter(s) ${JSON.stringify(batchOnly)} for ${name}.`, {
              code: "invalid_arguments",
              suggestion: "Use 'local_widget_embed' (with 'items') for batch embeds.",
            });
          }
          if (!rawArgs.kind) {
            throw new LocalMcpToolError(`Missing required argument 'kind' for ${name}.`, {
              code: "invalid_arguments",
              suggestion: `Provide required parameter 'kind' when calling ${name}.`,
            });
          }
          return finalize(buildWidgetEmbed(rawArgs));
        }

        if (name === "local_build_widget_batch") {
          const singleOnly = Object.keys(rawArgs).filter((k) => LOCAL_WIDGET_SINGLE_ONLY_KEYS.has(k)).sort();
          if (singleOnly.length > 0) {
            throw new LocalMcpToolError(
              `Unsupported single-widget parameter(s) ${JSON.stringify(singleOnly)} for ${name}.`,
              {
                code: "invalid_arguments",
                suggestion: "Place shared widget options inside 'defaults' or each entry of 'items'.",
              },
            );
          }
          if (!rawArgs.items) {
            throw new LocalMcpToolError(`Missing required argument 'items' for ${name}.`, {
              code: "invalid_arguments",
              suggestion: `Provide required parameter 'items' (1 to 30 widget specs) when calling ${name}.`,
            });
          }
        }

        if ("items" in rawArgs) {
          const singleOnly = Object.keys(rawArgs).filter((k) => LOCAL_WIDGET_SINGLE_ONLY_KEYS.has(k)).sort();
          if (singleOnly.length > 0) {
            throw new LocalMcpToolError(
              `Cannot mix batch 'items' with single-widget parameter(s): ${JSON.stringify(singleOnly)}.`,
              {
                code: "invalid_arguments",
                suggestion: "Place shared widget options inside 'defaults' or each entry of 'items'.",
              },
            );
          }
          const batchRes = buildWidgetBatch(rawArgs);
          let textOverride = null;
          if (batchRes.combined_snippet) {
            const lines = [`Built ${batchRes.succeeded}/${batchRes.requested} widgets.`, batchRes.combined_snippet];
            if (batchRes.errors.length > 0) lines.push(`Errors: ${JSON.stringify(batchRes.errors)}`);
            textOverride = lines.join("\n");
          }
          return finalize(batchRes, textOverride);
        }

        const batchOnly = Object.keys(rawArgs).filter((k) => LOCAL_WIDGET_BATCH_ONLY_KEYS.has(k)).sort();
        if (batchOnly.length > 0) {
          throw new LocalMcpToolError(`Batch parameter(s) ${JSON.stringify(batchOnly)} require 'items' for ${name}.`, {
            code: "invalid_arguments",
            suggestion: "Provide 'items' (1 to 30 widget specs) when using batch options.",
          });
        }
        if (!rawArgs.kind) {
          throw new LocalMcpToolError(`Missing required argument 'kind' or 'items' for ${name}.`, {
            code: "invalid_arguments",
            suggestion: "Pass 'kind' for a single widget or 'items' for a batch of 1 to 30 widgets.",
          });
        }
        return finalize(buildWidgetEmbed(rawArgs));
      }

      throw new LocalMcpToolError(`Unknown tool: ${name}`, { code: "unknown_tool" });
    } catch (err) {
      if (err instanceof LocalMcpToolError) {
        return toolResponse(err.toPayload(), true);
      }
      const message = err instanceof Error ? err.message : String(err);
      const code = /outside the allowed local workspace|escapes allowed/i.test(message)
        ? "path_outside_workspace"
        : "tool_execution_error";
      return toolResponse(new LocalMcpToolError(message, { code }).toPayload(), true);
    }
  };

  const handleSingleMessage = async (msg) => {
    if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || !msg.method) {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
    }
    const reqId = "id" in msg ? msg.id : null;
    if (reqId === null) return null;

    const { method, params = {} } = msg;
    if (method === "initialize") {
      const reqVer = String(params.protocolVersion || DEFAULT_PROTOCOL_VERSION);
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(reqVer) ? reqVer : DEFAULT_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id: reqId,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: { name: "gitlytics", version: VERSION },
          instructions:
            "Local Gitlytics MCP server: query offline CSV vaults with local_vault_summary or local_query_csv_vault, " +
            "run offline pure-Git intelligence with local_repo_analyze, local_gate_check, local_release_check, and " +
            "local_repo_audit, and generate single or batch README widgets in 1 call via local_widget_embed.",
        },
      };
    }
    if (method === "ping") {
      return { jsonrpc: "2.0", id: reqId, result: {} };
    }
    if (method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id: reqId,
        result: { tools: LOCAL_TOOL_DEFINITIONS.filter((t) => enabledTools.has(t.name)) },
      };
    }
    if (method === "tools/call") {
      const toolName = String(params.name || "");
      const toolArgs = params.arguments === undefined || params.arguments === null ? {} : params.arguments;
      const canonical = resolveLocalToolName(toolName);
      if (!LOCAL_TOOL_BY_NAME.has(canonical)) {
        const pool = [...enabledTools].sort();
        const match = findClosestMatch(toolName, pool);
        if (match) {
          const suggestion = `Did you mean '${match}'?`;
          return {
            jsonrpc: "2.0",
            id: reqId,
            error: {
              code: -32602,
              message: `Unknown tool: ${toolName} (${suggestion})`,
              data: { code: "unknown_tool", error_code: "unknown_tool", suggestion },
            },
          };
        }
        return { jsonrpc: "2.0", id: reqId, error: { code: -32602, message: `Unknown tool: ${toolName}` } };
      }
      return { jsonrpc: "2.0", id: reqId, result: await callTool(toolName, toolArgs) };
    }
    if (method === "resources/list") {
      return { jsonrpc: "2.0", id: reqId, result: { resources: LOCAL_RESOURCE_DEFINITIONS } };
    }
    if (method === "resources/read") {
      const uri = String(params.uri || "");
      try {
        const res = readResource(uri);
        if (!res) {
          return { jsonrpc: "2.0", id: reqId, error: { code: -32002, message: `Resource not found: ${uri}` } };
        }
        return { jsonrpc: "2.0", id: reqId, result: res };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id: reqId,
          error: { code: -32602, message: err instanceof Error ? err.message : String(err) },
        };
      }
    }
    if (method === "prompts/list") {
      return { jsonrpc: "2.0", id: reqId, result: { prompts: LOCAL_PROMPT_DEFINITIONS } };
    }
    if (method === "prompts/get") {
      const promptName = String(params.name || "");
      try {
        const res = getPrompt(promptName, params.arguments || {});
        if (!res) {
          return { jsonrpc: "2.0", id: reqId, error: { code: -32602, message: `Unknown prompt: ${promptName}` } };
        }
        return { jsonrpc: "2.0", id: reqId, result: res };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id: reqId,
          error: { code: -32602, message: err instanceof Error ? err.message : String(err) },
        };
      }
    }
    return { jsonrpc: "2.0", id: reqId, error: { code: -32601, message: `Method not found: ${method}` } };
  };

  const handleMessage = async (msg) => {
    if (Array.isArray(msg)) {
      if (msg.length === 0 || msg.length > 20) {
        return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batch must contain 1 to 20 requests" } };
      }
      const responses = [];
      for (const item of msg) {
        const r = await handleSingleMessage(item);
        if (r !== null) responses.push(r);
      }
      return responses.length > 0 ? responses : null;
    }
    return handleSingleMessage(msg);
  };

  return {
    enabledTools,
    activeToolsets,
    excludedTools,
    readonly: isReadonly,
    lockdown: isLockdown,
    handleMessage,
    callTool,
  };
}

export async function handleLocalJsonRpcMessage(msg, options = {}) {
  const server = createLocalMcpServer(options);
  return server.handleMessage(msg);
}

export function runLocalMcpServer({
  dataDir = "./data",
  env = process.env,
  readonly = undefined,
  lockdown = undefined,
  allowedRoot = null,
  toolsets = undefined,
  exclude_tools = undefined,
  excludeTools = undefined,
  input = process.stdin,
  output = process.stdout,
} = {}) {
  const server = createLocalMcpServer({
    dataDir,
    env,
    readonly,
    lockdown,
    allowedRoot,
    toolsets,
    exclude_tools,
    excludeTools,
  });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  const pending = [];
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      output.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
      );
      return;
    }
    const task = server
      .handleMessage(parsed)
      .then((res) => {
        if (res !== null) output.write(`${JSON.stringify(res)}\n`);
      })
      .catch((err) => {
        process.stderr.write(`[gitlytics mcp] ${err.message}\n`);
      });
    pending.push(task);
  });
  rl.on("close", async () => {
    await Promise.allSettled(pending);
  });
}
