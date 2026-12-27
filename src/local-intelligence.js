/**
 * Lightweight pure-Git local intelligence helpers (zero external dependencies).
 *
 * Security invariants:
 * - Every directory and file read is symlink-checked and contained within `allowedRoot`.
 * - Every Git ref is validated against option injection, control chars, and traversal.
 * - Zero Cloud SAST, AST taint, or network operations.
 */

import fs from "node:fs";
import path from "node:path";
import { analyzeLocalRepo, isWithinRoot, realpathCanonical, resolveContainedGitRoot, resolveContainedRepoDir, runGit } from "./local-git.js";

const MAX_RESOURCE_BYTES = 64 * 1024;
const POLICY_CANDIDATES = [".gitlytics.yml", ".gitlytics.yaml"];
const CODEOWNERS_CANDIDATES = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"];
const AGENT_READINESS_CANDIDATES = [
  "AGENTS.md",
  ".github/copilot-instructions.md",
  "CLAUDE.md",
  ".claude/CLAUDE.md",
  ".github/workflows/copilot-setup-steps.yml",
  ".github/workflows/copilot-setup-steps.yaml",
  ".gitlytics.yml",
  ".gitlytics.yaml",
  "llms.txt",
  "docs/llms.txt",
  "public/llms.txt",
];
const MANIFEST_CANDIDATES = [
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "Makefile",
  "Dockerfile",
];
const GIT_REF_RE = /^[A-Za-z0-9._/~^@-]{1,200}$/;
const VALID_RULE_SEVERITIES = new Set(["low", "medium", "high", "critical"]);

function validateGitRef(raw) {
  const cleaned = String(raw ?? "").trim();
  if (!cleaned) return null;
  if (cleaned.startsWith("-") || cleaned.includes("..") || !GIT_REF_RE.test(cleaned)) {
    throw new Error(`Invalid Git ref: ${JSON.stringify(raw)}`);
  }
  return cleaned;
}

function readContainedFile(baseDir, relPath, realRoot) {
  const normalized = String(relPath || "").replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").includes("..")) {
    return null;
  }
  const target = path.join(baseDir, normalized);
  try {
    if (!fs.existsSync(target)) return null;
    const lst = fs.lstatSync(target);
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size > MAX_RESOURCE_BYTES) return null;
    const resolved = realpathCanonical(target);
    if (realRoot && !isWithinRoot(resolved, realRoot)) return null;
    if (!isWithinRoot(resolved, baseDir)) return null;
    return fs.readFileSync(resolved, "utf8");
  } catch {
    return null;
  }
}

function unquoteYamlValue(val) {
  const trimmed = String(val ?? "").trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function globToRegExp(pattern) {
  const cleaned = String(pattern || "").trim().replace(/^\/+/, "");
  let rx = "^";
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === "*") {
      if (cleaned[i + 1] === "*") {
        rx += ".*";
        i += 1;
      } else {
        rx += "[^/]*";
      }
    } else if (ch === "?") {
      rx += "[^/]";
    } else if (".+^${}()|[]\\".includes(ch)) {
      rx += `\\${ch}`;
    } else {
      rx += ch;
    }
  }
  rx += "$";
  return new RegExp(rx);
}

function matchesPolicyPattern(filePath, pattern) {
  const normFile = String(filePath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const normPat = String(pattern || "").trim().replace(/\\/g, "/");
  if (!normPat) return false;
  if (normPat.endsWith("/")) {
    return normFile.startsWith(normPat.replace(/^\/+/, ""));
  }
  if (!normPat.includes("/") && normPat.includes("*")) {
    return globToRegExp(normPat).test(path.posix.basename(normFile));
  }
  return globToRegExp(normPat).test(normFile);
}

export function parseRepoPolicyText(rawText) {
  const repoRules = [];
  const forbiddenImports = [];
  const codeGuard = {};
  let denyNewCycles = false;
  let gateMode = "advisory";

  const lines = String(rawText || "").split(/\r?\n/);
  let section = "";
  let inRules = false;
  let inForbidden = false;
  let currentRule = null;

  const flushRule = () => {
    if (currentRule && (currentRule.pattern || currentRule.id)) {
      const normalizedSeverity = String(currentRule.severity || "").trim().toLowerCase();
      repoRules.push({
        id: currentRule.id || `rule-${repoRules.length + 1}`,
        pattern: currentRule.pattern || "",
        severity: VALID_RULE_SEVERITIES.has(normalizedSeverity) ? normalizedSeverity : "medium",
        reason: currentRule.reason || "Matched repository policy rule.",
      });
    }
    currentRule = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = rawLine.search(/\S/);

    if (indent === 0 && trimmed.endsWith(":")) {
      flushRule();
      section = trimmed.slice(0, -1).trim();
      inRules = false;
      inForbidden = false;
      continue;
    }

    if (indent === 0 && trimmed.startsWith("deny_new_cycles:")) {
      denyNewCycles = unquoteYamlValue(trimmed.split(":").slice(1).join(":")).toLowerCase() === "true";
      continue;
    }

    if (section === "risk_gate" || section === "gate") {
      if (trimmed.startsWith("mode:")) {
        const m = unquoteYamlValue(trimmed.split(":").slice(1).join(":")).toLowerCase();
        if (m === "blocking" || m === "advisory") gateMode = m;
        continue;
      }
      if (trimmed.startsWith("deny_new_cycles:")) {
        denyNewCycles = unquoteYamlValue(trimmed.split(":").slice(1).join(":")).toLowerCase() === "true";
        continue;
      }
      if (trimmed === "rules:") {
        flushRule();
        inRules = true;
        inForbidden = false;
        continue;
      }
      if (trimmed === "forbidden_imports:") {
        flushRule();
        inRules = false;
        inForbidden = true;
        continue;
      }
      if (inRules) {
        if (trimmed.startsWith("- ")) {
          flushRule();
          currentRule = {};
          const kv = trimmed.slice(2).trim();
          const colon = kv.indexOf(":");
          if (colon > 0) {
            currentRule[kv.slice(0, colon).trim()] = unquoteYamlValue(kv.slice(colon + 1));
          }
          continue;
        }
        if (currentRule) {
          const colon = trimmed.indexOf(":");
          if (colon > 0) {
            currentRule[trimmed.slice(0, colon).trim()] = unquoteYamlValue(trimmed.slice(colon + 1));
          }
          continue;
        }
      }
      if (inForbidden && trimmed.startsWith("- ")) {
        forbiddenImports.push({ id: unquoteYamlValue(trimmed.slice(2)) });
      }
    } else if (section === "code_guard") {
      const colon = trimmed.indexOf(":");
      if (colon > 0) {
        const k = trimmed.slice(0, colon).trim();
        const v = unquoteYamlValue(trimmed.slice(colon + 1));
        codeGuard[k] = v === "true" ? true : v === "false" ? false : v;
      }
    }
  }
  flushRule();

  return {
    mode: gateMode,
    repo_rules: repoRules,
    deny_new_cycles: denyNewCycles,
    forbidden_imports: forbiddenImports,
    code_guard: codeGuard,
  };
}

export function parseCodeownersText(rawText) {
  const rules = [];
  const warnings = [];
  const lines = String(rawText || "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 2) {
      warnings.push(`Line ${i + 1}: missing owner handle for pattern '${parts[0]}'.`);
      continue;
    }
    const [pattern, ...owners] = parts;
    rules.push({ pattern, owners });
  }
  return { rules, warnings };
}

function evaluateAgentReadinessFromFiles(repoFiles) {
  const checks = [
    {
      id: "agents_md",
      label: "AGENTS.md instruction file",
      weight: 25,
      passed: "AGENTS.md" in repoFiles,
    },
    {
      id: "copilot_instructions",
      label: "Copilot repository instructions",
      weight: 20,
      passed: ".github/copilot-instructions.md" in repoFiles,
    },
    {
      id: "claude_md",
      label: "CLAUDE.md instruction file",
      weight: 15,
      passed: "CLAUDE.md" in repoFiles || ".claude/CLAUDE.md" in repoFiles,
    },
    {
      id: "gitlytics_policy",
      label: ".gitlytics.yml policy config",
      weight: 15,
      passed: ".gitlytics.yml" in repoFiles || ".gitlytics.yaml" in repoFiles,
    },
    {
      id: "scoped_instructions",
      label: "Scoped .github/instructions/*.instructions.md",
      weight: 10,
      passed: Object.keys(repoFiles).some((f) => f.startsWith(".github/instructions/")),
    },
    {
      id: "copilot_setup_workflow",
      label: "Copilot setup steps workflow",
      weight: 10,
      passed:
        ".github/workflows/copilot-setup-steps.yml" in repoFiles ||
        ".github/workflows/copilot-setup-steps.yaml" in repoFiles,
    },
    {
      id: "llms_txt",
      label: "llms.txt machine-readable index",
      weight: 5,
      passed: "llms.txt" in repoFiles || "docs/llms.txt" in repoFiles || "public/llms.txt" in repoFiles,
    },
  ];

  const score = checks.reduce((acc, c) => acc + (c.passed ? c.weight : 0), 0);
  const grade = score >= 85 ? "A" : score >= 70 ? "B" : score >= 50 ? "C" : score >= 25 ? "D" : "F";
  return {
    score,
    grade,
    checks,
  };
}

export function readLocalPolicyResource(repoPath = ".", allowedRoot = null) {
  const { candidate, realRoot } = resolveContainedRepoDir(repoPath, allowedRoot);
  let foundFile = null;
  let rawText = "";
  for (const rel of POLICY_CANDIDATES) {
    const content = readContainedFile(candidate, rel, realRoot);
    if (content !== null) {
      foundFile = rel;
      rawText = content;
      break;
    }
  }
  const parsed = parseRepoPolicyText(rawText);
  return {
    path: candidate,
    found: foundFile !== null,
    policy_file: foundFile,
    repo_rules: parsed.repo_rules,
    deny_new_cycles: parsed.deny_new_cycles,
    forbidden_imports: parsed.forbidden_imports,
    code_guard: parsed.code_guard,
    meta: { source: "local_policy", truncated: false },
  };
}

export function readLocalAgentReadinessResource(repoPath = ".", allowedRoot = null) {
  const { candidate, realRoot } = resolveContainedRepoDir(repoPath, allowedRoot);
  const repoFiles = {};
  for (const rel of AGENT_READINESS_CANDIDATES) {
    const content = readContainedFile(candidate, rel, realRoot);
    if (content !== null) repoFiles[rel] = content;
  }
  const scopedDir = path.join(candidate, ".github", "instructions");
  try {
    if (fs.existsSync(scopedDir) && !fs.lstatSync(scopedDir).isSymbolicLink() && fs.statSync(scopedDir).isDirectory()) {
      const realScoped = realpathCanonical(scopedDir);
      if (!realRoot || isWithinRoot(realScoped, realRoot)) {
        for (const entry of fs.readdirSync(realScoped).sort()) {
          if (entry.toLowerCase().endsWith(".instructions.md")) {
            const rel = `.github/instructions/${entry}`;
            const content = readContainedFile(candidate, rel, realRoot);
            if (content !== null) repoFiles[rel] = content;
          }
        }
      }
    }
  } catch {
    // Ignore unreadable optional instructions directory
  }
  const readiness = evaluateAgentReadinessFromFiles(repoFiles);
  return {
    path: candidate,
    files_detected: Object.keys(repoFiles).sort(),
    ...readiness,
    meta: { source: "local_agent_readiness", truncated: false },
  };
}

export function readLocalCodeownersResource(repoPath = ".", allowedRoot = null) {
  const { candidate, realRoot } = resolveContainedRepoDir(repoPath, allowedRoot);
  let foundFile = null;
  let rawText = "";
  for (const rel of CODEOWNERS_CANDIDATES) {
    const content = readContainedFile(candidate, rel, realRoot);
    if (content !== null) {
      foundFile = rel;
      rawText = content;
      break;
    }
  }
  const { rules, warnings } = parseCodeownersText(rawText);
  return {
    path: candidate,
    found: foundFile !== null,
    codeowners_file: foundFile,
    rule_count: rules.length,
    rules,
    warnings,
    meta: { source: "local_codeowners", truncated: false },
  };
}

function getStagedFiles(toplevel) {
  const out = runGit(toplevel, ["diff", "--cached", "--name-only"]);
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

function getDiffFiles(toplevel, baseRef, headRef) {
  const args = headRef
    ? ["diff", "--name-only", `${baseRef}...${headRef}`]
    : ["diff", "--name-only", baseRef];
  const out = runGit(toplevel, args);
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

export function runLocalGateCheck({
  repoPath = ".",
  baseRef = null,
  headRef = null,
  files = null,
  staged = false,
  mode = null,
  allowedRoot = null,
} = {}) {
  const { toplevel } = resolveContainedGitRoot(repoPath, allowedRoot);
  const cleanBase = baseRef ? validateGitRef(baseRef) : null;
  const cleanHead = headRef ? validateGitRef(headRef) : null;
  if (staged && cleanHead) {
    throw new Error("Cannot combine staged=true with head_ref.");
  }

  const targetSet = new Set();
  if (Array.isArray(files)) {
    for (const f of files) {
      const cleaned = String(f || "").trim().replace(/\\/g, "/");
      if (cleaned) targetSet.add(cleaned);
    }
  }
  if (staged) {
    for (const f of getStagedFiles(toplevel)) targetSet.add(f);
  }
  if (cleanBase) {
    for (const f of getDiffFiles(toplevel, cleanBase, cleanHead)) targetSet.add(f);
  }
  const targetFiles = [...targetSet];

  const policy = readLocalPolicyResource(toplevel, allowedRoot || toplevel);
  const codeowners = readLocalCodeownersResource(toplevel, allowedRoot || toplevel);
  const report = analyzeLocalRepo({ repoPath: toplevel, days: 90, allowedRoot: allowedRoot || toplevel });

  const effectiveMode = mode || (policy.found && policy.code_guard.mode === "blocking" ? "blocking" : "advisory");
  const matchedRules = [];
  for (const file of targetFiles) {
    for (const rule of policy.repo_rules || []) {
      if (rule.pattern && matchesPolicyPattern(file, rule.pattern)) {
        matchedRules.push({
          id: rule.id,
          file,
          pattern: rule.pattern,
          severity: rule.severity,
          reason: rule.reason,
        });
      }
    }
  }

  const missingCochangeFiles = [];
  for (const pair of report.temporal_coupling || []) {
    const hasA = targetSet.has(pair.file_a);
    const hasB = targetSet.has(pair.file_b);
    if (hasA && !hasB) {
      missingCochangeFiles.push({
        changed_file: pair.file_a,
        missing_file: pair.file_b,
        shared_commits: pair.shared_commits,
        coupling_ratio: pair.coupling_ratio,
      });
    } else if (hasB && !hasA) {
      missingCochangeFiles.push({
        changed_file: pair.file_b,
        missing_file: pair.file_a,
        shared_commits: pair.shared_commits,
        coupling_ratio: pair.coupling_ratio,
      });
    }
  }

  const reviewerSet = new Set();
  for (const file of targetFiles) {
    for (const rule of codeowners.rules || []) {
      if (matchesPolicyPattern(file, rule.pattern)) {
        for (const owner of rule.owners || []) reviewerSet.add(owner);
      }
    }
  }
  const suggestedReviewers = [...reviewerSet].map((owner) => ({ owner }));

  let riskLevel = "low";
  if (matchedRules.some((r) => String(r.severity).toLowerCase() === "high")) {
    riskLevel = "high";
  } else if (matchedRules.length > 0 || missingCochangeFiles.length > 0) {
    riskLevel = "medium";
  }

  const guardrailChecks = [];
  if (matchedRules.length > 0) {
    guardrailChecks.push(`Matched ${matchedRules.length} repository policy rule(s).`);
  }
  if (missingCochangeFiles.length > 0) {
    guardrailChecks.push(`Detected ${missingCochangeFiles.length} missing co-change partner(s).`);
  }
  if (guardrailChecks.length === 0) {
    guardrailChecks.push("No policy rules or missing co-change partners triggered.");
  }

  const wouldBlock = effectiveMode === "blocking" && riskLevel === "high";
  const confidence = report.total_commits >= 10 ? 0.85 : report.total_commits >= 3 ? 0.65 : 0.45;

  return {
    repo_name: report.repo_name,
    branch: report.branch,
    mode: effectiveMode,
    would_block: wouldBlock,
    exit_code: wouldBlock ? 1 : 0,
    risk_level: riskLevel,
    target_files: targetFiles,
    matched_rules: matchedRules,
    missing_cochange_files: missingCochangeFiles,
    suggested_reviewers: suggestedReviewers,
    guardrail_checks: guardrailChecks,
    new_cycles: [],
    confidence,
    meta: { source: "local_gate", truncated: false },
  };
}

export function runLocalReleaseCheck({
  repoPath = ".",
  sinceTag = null,
  allowedRoot = null,
} = {}) {
  const { toplevel } = resolveContainedGitRoot(repoPath, allowedRoot);
  const headSha = runGit(toplevel, ["rev-parse", "HEAD"]).trim();

  let baseTag = sinceTag ? validateGitRef(sinceTag) : null;
  if (!baseTag) {
    try {
      baseTag = runGit(toplevel, ["describe", "--tags", "--abbrev=0"]).trim() || null;
    } catch {
      baseTag = null;
    }
  }

  let baseSha = null;
  let commitCount = 0;
  let changedFiles = [];
  if (baseTag) {
    baseSha = runGit(toplevel, ["rev-parse", baseTag]).trim();
    const logOut = runGit(toplevel, ["log", "--oneline", `${baseTag}..HEAD`]);
    commitCount = logOut.split(/\r?\n/).filter(Boolean).length;
    const diffOut = runGit(toplevel, ["diff", "--name-only", `${baseTag}..HEAD`]);
    changedFiles = diffOut.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } else {
    const logOut = runGit(toplevel, ["log", "--oneline", "-n", "100"]);
    commitCount = logOut.split(/\r?\n/).filter(Boolean).length;
  }

  const report = analyzeLocalRepo({ repoPath: toplevel, days: 90, allowedRoot: allowedRoot || toplevel });
  const changedSet = new Set(changedFiles);
  const touchedHotspots = (report.hotspots || []).filter((h) => changedSet.has(h.file));

  let score = 100;
  const checks = [];
  checks.push({
    id: "base_tag",
    status: baseTag ? "pass" : "warn",
    detail: baseTag ? `Comparing ${baseTag}..HEAD.` : "No base tag found; summarized recent history.",
  });
  if (!baseTag) score -= 10;

  if (touchedHotspots.length > 0) {
    score -= Math.min(20, touchedHotspots.length * 5);
    checks.push({
      id: "hotspots_touched",
      status: "warn",
      detail: `${touchedHotspots.length} high-churn hotspot file(s) modified since ${baseTag || "start"}.`,
    });
  } else {
    checks.push({
      id: "hotspots_touched",
      status: "pass",
      detail: "No top churn hotspots modified.",
    });
  }

  score = Math.max(0, Math.min(100, score));
  const verdict = score >= 80 ? "ready" : score >= 60 ? "caution" : "hold";
  const summary = baseTag
    ? `${commitCount} commit(s) and ${changedFiles.length} changed file(s) since ${baseTag}. Verdict: ${verdict}.`
    : `${commitCount} recent commit(s) inspected (no tag baseline). Verdict: ${verdict}.`;

  const releaseNotes = [
    `## Release Summary (${baseTag ? `${baseTag} -> HEAD` : "HEAD"})`,
    `- Commits: ${commitCount}`,
    `- Changed files: ${changedFiles.length}`,
    `- Hotspots touched: ${touchedHotspots.length}`,
  ].join("\n");

  return {
    score,
    verdict,
    summary,
    since_tag: baseTag,
    base_sha: baseSha,
    head_sha: headSha,
    breaking_symbol_count: 0,
    breaking_symbols: [],
    commit_count: commitCount,
    changed_files_count: changedFiles.length,
    touched_hotspots: touchedHotspots,
    checks,
    release_notes_markdown: releaseNotes,
    meta: { source: "local_release_check", truncated: false },
  };
}

export function runLocalRepoAudit({
  repoPath = ".",
  days = 90,
  includeMermaid = false,
  allowedRoot = null,
} = {}) {
  const { toplevel } = resolveContainedGitRoot(repoPath, allowedRoot);
  const safeDays = Math.max(1, Math.min(Number(days) || 90, 3650));
  const report = analyzeLocalRepo({ repoPath: toplevel, days: safeDays, allowedRoot: allowedRoot || toplevel });
  const readiness = readLocalAgentReadinessResource(toplevel, allowedRoot || toplevel);
  const codeowners = readLocalCodeownersResource(toplevel, allowedRoot || toplevel);

  const manifests = [];
  for (const fname of MANIFEST_CANDIDATES) {
    const target = path.join(toplevel, fname);
    try {
      if (fs.existsSync(target) && !fs.lstatSync(target).isSymbolicLink() && fs.statSync(target).isFile()) {
        manifests.push(fname);
      }
    } catch {
      // Skip unreadable entry
    }
  }

  const declaredOwners = [...new Set((codeowners.rules || []).flatMap((r) => r.owners || []))];
  const uncoveredHotspots = (report.hotspots || []).filter(
    (h) => !(codeowners.rules || []).some((r) => matchesPolicyPattern(h.file, r.pattern)),
  );

  const out = {
    repo_name: report.repo_name,
    path: toplevel,
    branch: report.branch,
    days: safeDays,
    summary: {
      total_commits: report.total_commits,
      active_authors: report.active_authors,
      bus_factor: report.bus_factor,
      commits_per_week: report.commits_per_week,
      agent_readiness_score: readiness.score,
      agent_readiness_grade: readiness.grade,
      manifest_count: manifests.length,
    },
    agent_readiness: {
      score: readiness.score,
      grade: readiness.grade,
      files_detected: readiness.files_detected,
      checks: readiness.checks,
    },
    codeowners_drift: {
      found: codeowners.found,
      rule_count: codeowners.rule_count,
      declared_owners: declaredOwners,
      uncovered_hotspots: uncoveredHotspots.map((h) => h.file),
      warnings: codeowners.warnings,
    },
    manifest_overview: {
      manifests,
      count: manifests.length,
    },
    hotspots: report.hotspots,
    temporal_coupling: report.temporal_coupling,
    god_modules: [],
    import_cycles: [],
    meta: { source: "local_repo_audit", window_days: safeDays, truncated: false },
  };

  if (includeMermaid) {
    const edges = (report.temporal_coupling || [])
      .slice(0, 10)
      .map((p, idx) => `  A${idx}["${p.file_a.replace(/"/g, "")}"] --- B${idx}["${p.file_b.replace(/"/g, "")}"]`);
    out.mermaid = edges.length > 0 ? `graph LR\n${edges.join("\n")}` : "graph LR\n  EMPTY[\"No coupled files\"]";
  }
  return out;
}
