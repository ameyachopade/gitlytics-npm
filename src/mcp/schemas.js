/**
 * Tool, resource, prompt schemas and structured error class for the local stdio MCP server.
 */

import { MAX_LOCAL_WIDGET_BATCH_SIZE, VALID_WIDGET_KINDS } from "../widgets.js";

export const MAX_VAULT_PAGE_LIMIT = 500;
export const VALID_GRANULARITIES = ["daily", "weekly", "summary"];

export class LocalMcpToolError extends Error {
  constructor(message, { code = "tool_execution_error", suggestion = null } = {}) {
    super(message);
    this.name = "LocalMcpToolError";
    this.code = code;
    this.suggestion = suggestion;
  }

  toPayload() {
    const payload = {
      error: this.message,
      message: this.message,
      code: this.code,
      error_code: this.code,
    };
    if (this.suggestion) payload.suggestion = this.suggestion;
    return payload;
  }
}

export const LOCAL_WIDGET_BATCH_ONLY_KEYS = new Set([
  "items",
  "defaults",
  "layout",
  "on_error",
  "include_items",
]);

const WIDGET_KINDS_ENUM = [...VALID_WIDGET_KINDS].sort();

const WIDGET_SINGLE_PROPERTIES = {
  kind: { type: "string", enum: WIDGET_KINDS_ENUM },
  username: { type: "string" },
  card_type: { type: "string" },
  owner: { type: "string" },
  repo: { type: "string" },
  metric: { type: "string", enum: ["views", "clones", "stars"] },
  package_name: { type: "string" },
  skills_path: { type: "string" },
  slug: { type: "string" },
  label: { type: "string" },
  message: { type: "string" },
  value: { type: "string" },
  theme: { type: "string" },
  dark_theme: { type: "string" },
  light_theme: { type: "string" },
  variant: { type: "string" },
  shape: { type: "string" },
  style: { type: "string", enum: ["icon", "icon_label", "icon_label_value"] },
  color: { type: "string" },
  label_color: { type: "string" },
  value_color: { type: "string" },
  hide_border: { type: "boolean" },
  alt_text: { type: "string" },
  href: { type: "string" },
  format: { type: "string", enum: ["all", "markdown", "html", "picture", "url"] },
};

export const LOCAL_WIDGET_SINGLE_ONLY_KEYS = new Set(
  Object.keys(WIDGET_SINGLE_PROPERTIES).filter((k) => k !== "format"),
);

export const LOCAL_TOOLSETS = {
  vault: [
    "local_vault_summary",
    "local_query_csv_vault",
    "local_fetch_traffic",
    "local_sync_archive",
    "local_star_history",
  ],
  git: [
    "local_repo_analyze",
    "local_gate_check",
    "local_release_check",
    "local_repo_audit",
  ],
  widgets: ["local_widget_embed"],
};

export const VALID_LOCAL_TOOLSET_NAMES = new Set(["all", ...Object.keys(LOCAL_TOOLSETS)]);

// Silent backward-compatible legacy aliases hidden from tools/list.
export const LOCAL_LEGACY_TOOL_ALIASES = {
  analyze_local_repo: "local_repo_analyze",
  local_analyze_repo: "local_repo_analyze",
  local_build_widget_embed: "local_widget_embed",
  local_build_widget_batch: "local_widget_embed",
};

export function resolveLocalToolName(name) {
  return LOCAL_LEGACY_TOOL_ALIASES[name] || name;
}

const META_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string" },
    window_days: { type: "integer" },
    truncated: { type: "boolean" },
    lockdown: { type: "boolean" },
  },
  additionalProperties: true,
};

export const LOCAL_TOOL_DEFINITIONS = [
  {
    name: "local_vault_summary",
    title: "Summarize Local CSV Traffic Vault",
    description:
      "Return a compact per-repository overview, date coverage, and file inventory for traffic_*.csv archives offline.",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "integer", minimum: 1, maximum: 3650, default: 90 },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        data_dir: { type: "string" },
        files_scanned: { type: "integer" },
        row_count: { type: "integer" },
        granularity: { type: "string" },
        repositories: { type: "array", items: { type: "string" } },
        summary: { type: "object", additionalProperties: true },
        by_repo: { type: "array", items: { type: "object" } },
        files: { type: "array", items: { type: "object" } },
        meta: META_OUTPUT_SCHEMA,
      },
      additionalProperties: true,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "local_query_csv_vault",
    title: "Query Local CSV Traffic Vault",
    description:
      "Read and summarize local Gitlytics traffic_*.csv archive files offline with daily/weekly/summary granularity and cursor pagination.",
    inputSchema: {
      type: "object",
      properties: {
        repo_name: { type: "string", description: "Optional owner/repo filter." },
        days: { type: "integer", minimum: 1, maximum: 3650, default: 90 },
        sub_dir: { type: "string", description: "Optional relative subdirectory inside data-dir." },
        granularity: { type: "string", enum: VALID_GRANULARITIES, default: "daily" },
        limit: { type: "integer", minimum: 1, maximum: MAX_VAULT_PAGE_LIMIT },
        cursor: { type: "string", description: "Opaque cursor returned by previous next_cursor." },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        data_dir: { type: "string" },
        files_scanned: { type: "integer" },
        row_count: { type: "integer" },
        granularity: { type: "string" },
        repositories: { type: "array", items: { type: "string" } },
        summary: { type: "object", additionalProperties: true },
        by_repo: { type: "array", items: { type: "object" } },
        rows: { type: "array", items: { type: "object" } },
        weekly: { type: "array", items: { type: "object" } },
        next_cursor: { type: ["string", "null"] },
        meta: META_OUTPUT_SCHEMA,
      },
      additionalProperties: true,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "local_fetch_traffic",
    title: "Fetch Live 14-Day Traffic",
    description: "Fetch live 14-day GitHub traffic using GITLYTICS_TOKEN or GITHUB_TOKEN from env.",
    inputSchema: {
      type: "object",
      properties: {
        repo_name: { type: "string", description: "Comma-separated owner/repo list (optional)." },
        return_format: { type: "string", enum: ["timeseries", "summary"], default: "summary" },
        include_private: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        repositories: { type: "array", items: { type: "object" } },
        records: { type: "array", items: { type: "object" } },
        meta: META_OUTPUT_SCHEMA,
      },
      additionalProperties: true,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: "local_sync_archive",
    title: "Sync Traffic Snapshot into Local CSV Vault",
    description: "Fetch GitHub traffic via env token and merge into local monthly/yearly CSV vault.",
    inputSchema: {
      type: "object",
      properties: {
        repo_name: { type: "string", description: "Optional owner/repo or comma-separated list." },
        output_mode: { type: "string", enum: ["monthly", "yearly"], default: "monthly" },
        public_only: { type: "boolean", default: true },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        synced_records: { type: "integer" },
        files: { type: "array", items: { type: "string" } },
        totalRows: { type: "integer" },
        meta: META_OUTPUT_SCHEMA,
      },
      additionalProperties: true,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: "local_star_history",
    title: "Fetch Star History",
    description: "Fetch cumulative GitHub star history for a repository.",
    inputSchema: {
      type: "object",
      properties: {
        owner: { type: "string" },
        repo: { type: "string" },
      },
      required: ["owner", "repo"],
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        points_count: { type: "integer" },
        latest_stars: { type: "integer" },
        points: { type: "array", items: { type: "object" } },
        meta: META_OUTPUT_SCHEMA,
      },
      additionalProperties: true,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: "local_repo_analyze",
    title: "Analyze Local Git Repository Offline",
    description:
      "Run pure-Git local analysis (commit velocity, contributors, bus factor, churn hotspots, temporal coupling, and agent prompt) offline.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", default: ".", description: "Local Git repository path." },
        days: { type: "integer", minimum: 1, maximum: 3650, default: 90 },
        files: { type: "array", items: { type: "string" } },
        staged: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        repo_name: { type: "string" },
        branch: { type: "string" },
        days: { type: "integer" },
        total_commits: { type: "integer" },
        active_authors: { type: "integer" },
        bus_factor: { type: "integer" },
        commits_per_week: { type: "number" },
        top_authors: { type: "array", items: { type: "object" } },
        hotspots: { type: "array", items: { type: "object" } },
        temporal_coupling: { type: "array", items: { type: "object" } },
        weekly_commits: { type: "array", items: { type: "object" } },
        agent_prompt: { type: "string" },
        meta: META_OUTPUT_SCHEMA,
      },
      additionalProperties: true,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "local_gate_check",
    title: "Run Local Pure-Git Change Risk Gate",
    description:
      "Evaluate pure-Git behavioral risk, .gitlytics.yml rules, CODEOWNERS reviewers, and co-change partners offline.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", default: "." },
        base_ref: { type: "string" },
        head_ref: { type: "string" },
        files: { type: "array", items: { type: "string" } },
        staged: { type: "boolean", default: false },
        mode: { type: "string", enum: ["advisory", "blocking"] },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        repo_name: { type: "string" },
        mode: { type: "string", enum: ["advisory", "blocking"] },
        would_block: { type: "boolean" },
        exit_code: { type: "integer" },
        risk_level: { type: "string", enum: ["low", "medium", "high"] },
        target_files: { type: "array", items: { type: "string" } },
        matched_rules: { type: "array", items: { type: "object" } },
        missing_cochange_files: { type: "array", items: { type: "object" } },
        suggested_reviewers: { type: "array", items: { type: "object" } },
        guardrail_checks: { type: "array", items: { type: "string" } },
        meta: META_OUTPUT_SCHEMA,
      },
      required: ["repo_name", "mode", "would_block", "risk_level"],
      additionalProperties: true,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "local_release_check",
    title: "Run Local Pure-Git Release Readiness Check",
    description:
      "Evaluate tag-to-HEAD pure-Git release readiness, commit count, changed files, and touched hotspots offline.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", default: "." },
        since_tag: { type: "string" },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        score: { type: "integer" },
        verdict: { type: "string", enum: ["ready", "caution", "hold"] },
        summary: { type: "string" },
        since_tag: { type: ["string", "null"] },
        commit_count: { type: "integer" },
        changed_files_count: { type: "integer" },
        touched_hotspots: { type: "array", items: { type: "object" } },
        checks: { type: "array", items: { type: "object" } },
        release_notes_markdown: { type: "string" },
        meta: META_OUTPUT_SCHEMA,
      },
      required: ["score", "verdict"],
      additionalProperties: true,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "local_repo_audit",
    title: "Run Local Pure-Git Repository Audit",
    description:
      "Combine agent readiness, CODEOWNERS drift, hotspots, temporal coupling, and manifest overview offline.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", default: "." },
        days: { type: "integer", minimum: 1, maximum: 3650, default: 90 },
        include_mermaid: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        repo_name: { type: "string" },
        summary: { type: "object", additionalProperties: true },
        agent_readiness: { type: "object", additionalProperties: true },
        codeowners_drift: { type: "object", additionalProperties: true },
        manifest_overview: { type: "object", additionalProperties: true },
        hotspots: { type: "array", items: { type: "object" } },
        temporal_coupling: { type: "array", items: { type: "object" } },
        meta: META_OUTPUT_SCHEMA,
      },
      required: ["repo_name", "summary", "agent_readiness"],
      additionalProperties: true,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "local_widget_embed",
    title: "Build Gitlytics Widget Embed(s)",
    description:
      "Build hosted api.gitlytics.dev SVG URL, Markdown, and HTML snippets (single widget or batch items[] up to 30).",
    inputSchema: {
      type: "object",
      properties: {
        ...WIDGET_SINGLE_PROPERTIES,
        defaults: { type: "object", additionalProperties: true },
        items: {
          type: "array",
          minItems: 1,
          maxItems: MAX_LOCAL_WIDGET_BATCH_SIZE,
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              kind: { type: "string", enum: WIDGET_KINDS_ENUM },
            },
            required: ["kind"],
            additionalProperties: true,
          },
        },
        layout: { type: "string", enum: ["none", "inline_markdown", "centered_html"], default: "none" },
        on_error: { type: "string", enum: ["partial", "fail_fast"], default: "partial" },
        include_items: { type: "boolean", default: true },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        kind: { type: "string" },
        url: { type: "string" },
        markdown: { type: "string" },
        html: { type: "string" },
        dual_theme_picture_html: { type: ["string", "null"] },
        requested: { type: "integer" },
        succeeded: { type: "integer" },
        failed: { type: "integer" },
        items: { type: "array", items: { type: "object" } },
        errors: { type: "array", items: { type: "object" } },
        combined_snippet: { type: "string" },
      },
      additionalProperties: true,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

export const LOCAL_TOOL_BY_NAME = new Map(LOCAL_TOOL_DEFINITIONS.map((t) => [t.name, t]));
export const LOCAL_TOOL_ALLOWED_ARGS = new Map(
  LOCAL_TOOL_DEFINITIONS.map((t) => [t.name, new Set(Object.keys(t.inputSchema.properties || {}))]),
);

export const LOCAL_RESOURCE_DEFINITIONS = [
  {
    uri: "gitlytics://local/vault-summary",
    name: "Local CSV Vault Summary",
    description: "Offline summary of tracked repositories, date coverage, and 90-day traffic totals in data_dir.",
    mimeType: "application/json",
  },
  {
    uri: "gitlytics://local/files",
    name: "Local CSV Archive Files",
    description: "List of traffic_*.csv archive files inside data_dir with byte sizes.",
    mimeType: "application/json",
  },
  {
    uri: "gitlytics://local/policy",
    name: "Local Repository Policy (.gitlytics.yml)",
    description: "Parsed .gitlytics.yml risk-gate rules, forbidden imports, and code_guard settings for the workspace repo.",
    mimeType: "application/json",
  },
  {
    uri: "gitlytics://local/agent-readiness",
    name: "Local Agent Readiness Checklist",
    description: "Deterministic 0-100 AI-agent readiness score, grade, and instruction-file checklist for the workspace repo.",
    mimeType: "application/json",
  },
  {
    uri: "gitlytics://local/codeowners",
    name: "Local CODEOWNERS Rules",
    description: "Parsed CODEOWNERS path ownership rules for the workspace repository.",
    mimeType: "application/json",
  },
];

export const LOCAL_PROMPT_DEFINITIONS = [
  {
    name: "audit_local_vault",
    title: "Audit Local CSV Traffic Vault",
    description: "Inspect archived local CSV traffic trends, repo rankings, and coverage gaps without network access.",
    arguments: [{ name: "days", description: "Lookback window in days (default 90).", required: false }],
  },
  {
    name: "create_badge_row",
    title: "Create README Badge Row",
    description: "Generate a cohesive row of Gitlytics badges in a single local_widget_embed call.",
    arguments: [
      { name: "owner", description: "GitHub repository owner.", required: true },
      { name: "repo", description: "GitHub repository name.", required: true },
      { name: "theme", description: "Gitlytics theme ID (default 'gitlytics-dark').", required: false },
    ],
  },
  {
    name: "pre_commit_guard",
    title: "Pre-Commit Behavioral Risk Guard",
    description: "Run local_gate_check and review repository policy and CODEOWNERS before committing staged changes.",
    arguments: [
      { name: "path", description: "Local repository path inside the workspace (default '.').", required: false },
      { name: "staged", description: "Inspect staged changes when 'true' (default 'true').", required: false },
    ],
  },
  {
    name: "release_readiness_audit",
    title: "Pre-Release Readiness Audit",
    description:
      "Run local_release_check and local_repo_audit to verify release readiness and architecture health before tagging.",
    arguments: [
      { name: "path", description: "Local repository path inside the workspace (default '.').", required: false },
      { name: "since_tag", description: "Optional base tag or ref to diff against HEAD.", required: false },
    ],
  },
];
