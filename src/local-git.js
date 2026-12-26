/**
 * Zero-dependency pure-Git offline repository analyzer (Node 18+).
 *
 * Security invariants:
 * - Executes `git` via execFileSync (never a shell) with strict argument arrays.
 * - Rejects null bytes and option-like paths starting with '-'.
 * - Supports optional `allowedRoot` containment for HTTP/MCP callers.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const COMMIT_MARKER = "---GITLYTICS-COMMIT---";
const GIT_TIMEOUT_MS = 20_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

function runGit(repoDir, args) {
  try {
    return execFileSync("git", ["-C", repoDir, ...args], {
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER_BYTES,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (err && err.code === "ENOENT") {
      throw new Error("git executable not found on PATH.");
    }
    const stderr = err && err.stderr ? String(err.stderr).trim() : "";
    throw new Error(stderr || (err instanceof Error ? err.message : "git command failed."));
  }
}

function isoWeekKey(isoString) {
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return null;
  const target = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()));
  const dayNum = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((target - yearStart) / 86_400_000 + 1) / 7);
  return `${target.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function computeBusFactor(rankedAuthors, totalCommits) {
  if (totalCommits <= 0 || rankedAuthors.length === 0) return 0;
  const threshold = totalCommits * 0.5;
  let acc = 0;
  for (let i = 0; i < rankedAuthors.length; i += 1) {
    acc += rankedAuthors[i][1];
    if (acc >= threshold) return i + 1;
  }
  return rankedAuthors.length;
}

function buildAgentPrompt({ repoName, days, totalCommits, busFactor, activeAuthors, hotspots }) {
  const lines = [
    `Audit local Git repository \`${repoName}\` (last ${days} days: ${totalCommits} commits, ${activeAuthors} contributor(s), bus factor ${busFactor}).`,
  ];
  if (hotspots.length > 0) {
    const topFiles = hotspots
      .slice(0, 3)
      .map((h) => `\`${h.file}\` (${h.touches} touches)`)
      .join(", ");
    lines.push(
      `1. Inspect the highest-churn hotspot files (${topFiles}) for tangled responsibilities, missing tests, or regression risks, and propose focused refactors.`,
    );
  }
  if (busFactor <= 1 && totalCommits >= 5) {
    lines.push(
      "2. Document key architecture entrypoints and add automated smoke tests around critical modules to reduce single-maintainer bus-factor risk.",
    );
  } else {
    lines.push(
      "2. Summarize recent engineering velocity and flag any modules showing repeated bug-fix churn.",
    );
  }
  return lines.join("\n");
}

const realpathCanonical = (p) => (fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p));

function isWithinRoot(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function resolveContainedRepoDir(repoPath = ".", allowedRoot = null) {
  const raw = String(repoPath || ".").trim();
  if (!raw || raw.includes("\0")) {
    throw new Error("Invalid repository path.");
  }
  if (raw.startsWith("-")) {
    throw new Error("Repository path must not start with '-'.");
  }

  let candidate;
  let realRoot = null;
  if (allowedRoot) {
    const rootResolved = path.resolve(allowedRoot);
    // realpathSync.native expands Windows 8.3 short paths so git toplevel comparisons match.
    realRoot = fs.existsSync(rootResolved) ? realpathCanonical(rootResolved) : rootResolved;
    candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(realRoot, raw);
    if (!isWithinRoot(candidate, rootResolved) && !isWithinRoot(candidate, realRoot)) {
      throw new Error("Requested path is outside the allowed local workspace directory.");
    }
  } else {
    candidate = path.resolve(raw);
  }

  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
    throw new Error(`Directory does not exist: ${candidate}`);
  }

  // Resolve symlinks on both root and candidate so links cannot escape the workspace.
  const realCandidate = realpathCanonical(candidate);
  if (realRoot && !isWithinRoot(realCandidate, realRoot)) {
    throw new Error("Requested path is outside the allowed local workspace directory.");
  }
  return { candidate: realCandidate, realRoot };
}

export function resolveContainedGitRoot(repoPath = ".", allowedRoot = null) {
  const { candidate, realRoot } = resolveContainedRepoDir(repoPath, allowedRoot);
  const toplevel = path.resolve(runGit(candidate, ["rev-parse", "--show-toplevel"]).trim());
  const realToplevel = realpathCanonical(toplevel);
  if (realRoot && !isWithinRoot(realToplevel, realRoot)) {
    throw new Error("Requested repository root is outside the allowed local workspace directory.");
  }
  return { toplevel: realToplevel, realRoot };
}

export { runGit, isWithinRoot, realpathCanonical };

function computeTemporalCoupling(commitFileSets, fileCounts, { minShared = 2, maxFilesPerCommit = 20, limit = 10 } = {}) {
  const pairCounts = new Map();
  for (const files of commitFileSets) {
    if (files.length < 2 || files.length > maxFilesPerCommit) continue;
    const sorted = [...files].sort();
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const key = `${sorted[i]}\0${sorted[j]}`;
        pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
      }
    }
  }

  const pairs = [];
  for (const [key, sharedCommits] of pairCounts.entries()) {
    if (sharedCommits < minShared) continue;
    const [fileA, fileB] = key.split("\0");
    const maxTouches = Math.max(fileCounts.get(fileA) || 0, fileCounts.get(fileB) || 0, 1);
    const couplingRatio = Number((sharedCommits / maxTouches).toFixed(2));
    if (couplingRatio >= 0.25) {
      pairs.push({
        file_a: fileA,
        file_b: fileB,
        shared_commits: sharedCommits,
        coupling_ratio: couplingRatio,
      });
    }
  }

  pairs.sort((a, b) => b.shared_commits - a.shared_commits || b.coupling_ratio - a.coupling_ratio);
  return pairs.slice(0, limit);
}

export function analyzeLocalRepo({
  repoPath = ".",
  days = 90,
  maxHotspots = 10,
  allowedRoot = null,
} = {}) {
  const safeDays = Math.max(1, Math.min(Number(days) || 90, 3650));
  const safeMaxHotspots = Math.max(1, Math.min(Number(maxHotspots) || 10, 50));

  const { toplevel } = resolveContainedGitRoot(repoPath, allowedRoot);
  const branch = runGit(toplevel, ["rev-parse", "--abbrev-ref", "HEAD"]).trim() || "HEAD";
  const logOutput = runGit(toplevel, [
    "log",
    `--since=${safeDays}.days.ago`,
    "--no-merges",
    `--format=${COMMIT_MARKER}%n%H%x09%aN%x09%aI`,
    "--name-only",
  ]);

  const authorCounts = new Map();
  const fileCounts = new Map();
  const weekCounts = new Map();
  const commitFileSets = [];
  let totalCommits = 0;

  const blocks = logOutput.split(COMMIT_MARKER);
  for (let i = 1; i < blocks.length; i += 1) {
    const lines = blocks[i]
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    const header = lines[0].split("\t");
    if (header.length < 3) continue;

    const authorName = header[1].trim() || "Unknown";
    const isoDate = header[2].trim();
    totalCommits += 1;
    authorCounts.set(authorName, (authorCounts.get(authorName) || 0) + 1);

    const wk = isoWeekKey(isoDate);
    if (wk) weekCounts.set(wk, (weekCounts.get(wk) || 0) + 1);

    const commitFiles = new Set();
    for (let j = 1; j < lines.length; j += 1) {
      const file = lines[j];
      if (file) {
        fileCounts.set(file, (fileCounts.get(file) || 0) + 1);
        commitFiles.add(file);
      }
    }
    if (commitFiles.size > 0) commitFileSets.push([...commitFiles]);
  }

  const rankedAuthors = [...authorCounts.entries()].sort((a, b) => b[1] - a[1]);
  const activeAuthors = rankedAuthors.length;
  const busFactor = computeBusFactor(rankedAuthors, totalCommits);
  const commitsPerWeek = Number(((totalCommits / safeDays) * 7).toFixed(2));

  const topAuthors = rankedAuthors.slice(0, 10).map(([author, commits]) => ({
    author,
    commits,
    share_pct: totalCommits > 0 ? Number(((commits / totalCommits) * 100).toFixed(1)) : 0,
  }));

  const hotspots = [...fileCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, safeMaxHotspots)
    .map(([file, touches]) => ({ file, touches }));

  const weeklyCommits = [...weekCounts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([week, commits]) => ({ week, commits }));

  const temporalCoupling = computeTemporalCoupling(commitFileSets, fileCounts);

  const repoName = path.basename(toplevel);
  return {
    path: toplevel,
    repo_name: repoName,
    branch,
    days: safeDays,
    total_commits: totalCommits,
    active_authors: activeAuthors,
    bus_factor: busFactor,
    commits_per_week: commitsPerWeek,
    top_authors: topAuthors,
    hotspots,
    temporal_coupling: temporalCoupling,
    weekly_commits: weeklyCommits,
    agent_prompt: buildAgentPrompt({
      repoName,
      days: safeDays,
      totalCommits,
      busFactor,
      activeAuthors,
      hotspots,
    }),
  };
}
