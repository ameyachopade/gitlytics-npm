/**
 * Vault file listing, weekly rollup, and filter-bound checksummed cursor pagination
 * for the local stdio MCP server.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { queryCsvVault } from "../csv-vault.js";
import { isWithinRoot, realpathCanonical } from "../local-git.js";
import { LocalMcpToolError, MAX_VAULT_PAGE_LIMIT, VALID_GRANULARITIES } from "./schemas.js";

const CSV_FILE_RE = /^traffic_(\d{4})(?:-(\d{2}))?\.csv$/i;
const MAX_CURSOR_LEN = 256;
const DEFAULT_PAGE_LIMIT = 100;

function normalizeSubDirScope(subDir) {
  return path.posix.normalize(String(subDir || "").trim().replace(/\\/g, "/")).replace(/^\.$/, "");
}

function cursorChecksum(granularity, offset, { repoFilter = "", days = 90, subDir = "" } = {}) {
  const scopeRepo = String(repoFilter || "").trim().toLowerCase();
  const scopeSubDir = normalizeSubDirScope(subDir);
  const raw = `v1:${granularity}:${offset}:${scopeRepo}:${days}:${scopeSubDir}`;
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 16);
}

export function encodeVaultCursor(offset, { granularity, repoFilter = "", days = 90, subDir = "" } = {}) {
  const payload = {
    v: 1,
    o: offset,
    g: granularity,
    c: cursorChecksum(granularity, offset, { repoFilter, days, subDir }),
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeVaultCursor(
  cursor,
  { expectedGranularity, totalItems, expectedRepoFilter = "", expectedDays = 90, expectedSubDir = "" } = {},
) {
  const suggestion =
    "Omit 'cursor' to start from the first page, or pass the exact 'next_cursor' returned by the previous response for the same query parameters.";
  if (typeof cursor !== "string" || !cursor.trim() || cursor.length > MAX_CURSOR_LEN) {
    throw new LocalMcpToolError("Invalid pagination cursor.", { code: "invalid_cursor", suggestion });
  }
  let parsed;
  try {
    const raw = Buffer.from(cursor.trim(), "base64url").toString("utf8");
    parsed = JSON.parse(raw);
  } catch {
    throw new LocalMcpToolError("Malformed pagination cursor.", { code: "invalid_cursor", suggestion });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new LocalMcpToolError("Malformed pagination cursor structure.", { code: "invalid_cursor", suggestion });
  }
  const keys = Object.keys(parsed).sort().join(",");
  if (keys !== "c,g,o,v") {
    throw new LocalMcpToolError("Malformed pagination cursor structure.", { code: "invalid_cursor", suggestion });
  }
  const { v, o, g, c } = parsed;
  if (v !== 1 || !Number.isInteger(o) || o < 0 || typeof g !== "string" || typeof c !== "string") {
    throw new LocalMcpToolError("Invalid pagination cursor fields.", { code: "invalid_cursor", suggestion });
  }
  if (g !== expectedGranularity) {
    throw new LocalMcpToolError(
      `Pagination cursor was issued for granularity '${g}', not '${expectedGranularity}'.`,
      { code: "invalid_cursor", suggestion },
    );
  }
  const expected = cursorChecksum(g, o, {
    repoFilter: expectedRepoFilter,
    days: expectedDays,
    subDir: expectedSubDir,
  });
  const a = Buffer.from(c, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new LocalMcpToolError(
      "Pagination cursor does not match the current query parameters or checksum.",
      { code: "invalid_cursor", suggestion },
    );
  }
  if (totalItems <= 0 || o >= totalItems) {
    throw new LocalMcpToolError(
      "Pagination cursor offset is out of range for the current query result.",
      { code: "invalid_cursor", suggestion },
    );
  }
  return o;
}

function isoWeekKey(dateStr) {
  const dt = new Date(`${String(dateStr).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return String(dateStr || "unknown");
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt - yearStart) / 86_400_000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export function aggregateWeeklyRows(rows) {
  const buckets = new Map();
  for (const row of rows) {
    const rawDate = String(row.date || "").slice(0, 10);
    const key = isoWeekKey(rawDate);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        week: key,
        start_date: rawDate,
        end_date: rawDate,
        days: 0,
        views: 0,
        unique_visitors: 0,
        clones: 0,
        unique_cloners: 0,
      };
      buckets.set(key, bucket);
    }
    if (rawDate < bucket.start_date) bucket.start_date = rawDate;
    if (rawDate > bucket.end_date) bucket.end_date = rawDate;
    bucket.days += 1;
    bucket.views += Number(row.views || 0);
    bucket.unique_visitors += Number(row.unique_visitors || 0);
    bucket.clones += Number(row.clones || 0);
    bucket.unique_cloners += Number(row.unique_cloners || 0);
  }
  return [...buckets.values()].sort((a, b) => a.week.localeCompare(b.week));
}

export function listVaultFiles(dataDir) {
  const resolved = path.resolve(dataDir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return [];
  const realRoot = realpathCanonical(resolved);
  const files = [];
  for (const entry of fs.readdirSync(realRoot).sort()) {
    if (!CSV_FILE_RE.test(entry)) continue;
    const full = path.join(realRoot, entry);
    try {
      const lst = fs.lstatSync(full);
      if (lst.isSymbolicLink() || !lst.isFile()) continue;
      if (!isWithinRoot(realpathCanonical(full), realRoot)) continue;
      files.push({ name: entry, size_bytes: lst.size });
    } catch {
      // Skip unreadable entry
    }
  }
  return files;
}

export function queryVaultWithPagination({
  dataDir,
  subDir = "",
  repoName = null,
  days = 90,
  granularity = "daily",
  limit = null,
  cursor = null,
} = {}) {
  const cleanGranularity = String(granularity || "daily").trim().toLowerCase();
  if (!VALID_GRANULARITIES.includes(cleanGranularity)) {
    throw new LocalMcpToolError(
      `granularity must be one of ${VALID_GRANULARITIES.join(", ")}.`,
      { code: "invalid_arguments" },
    );
  }
  if (limit !== null && limit !== undefined) {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_VAULT_PAGE_LIMIT) {
      throw new LocalMcpToolError(
        `limit must be an integer between 1 and ${MAX_VAULT_PAGE_LIMIT}.`,
        { code: "invalid_arguments" },
      );
    }
  }

  const safeDays = Math.max(1, Math.min(Number(days) || 90, 3650));
  const vault = queryCsvVault({ dataDir, repoName, days: safeDays });
  const rows = [...(vault.rows || [])].sort(
    (a, b) => String(a.date || "").localeCompare(String(b.date || "")) || String(a.repository || "").localeCompare(String(b.repository || "")),
  );

  const byRepoMap = new Map();
  for (const r of rows) {
    const repo = String(r.repository || "");
    if (!repo) continue;
    let bucket = byRepoMap.get(repo);
    if (!bucket) {
      bucket = { repo, days_with_data: 0, views: 0, unique_visitors: 0, clones: 0, unique_cloners: 0 };
      byRepoMap.set(repo, bucket);
    }
    bucket.days_with_data += 1;
    bucket.views += Number(r.views || 0);
    bucket.unique_visitors += Number(r.unique_visitors || 0);
    bucket.clones += Number(r.clones || 0);
    bucket.unique_cloners += Number(r.unique_cloners || 0);
  }
  const byRepo = [...byRepoMap.values()].sort((a, b) => b.views - a.views || a.repo.localeCompare(b.repo));

  const repoFilter = String(repoName || "").trim().toLowerCase();
  const subDirScope = normalizeSubDirScope(subDir);
  const paginating = (limit !== null && limit !== undefined) || (cursor !== null && cursor !== undefined);
  const pageSize = limit ?? DEFAULT_PAGE_LIMIT;

  let nextCursor = null;
  let truncated = false;
  let outRows;
  let outWeekly;

  if (cleanGranularity === "daily") {
    if (paginating) {
      const offset = cursor !== null && cursor !== undefined
        ? decodeVaultCursor(cursor, {
          expectedGranularity: "daily",
          totalItems: rows.length,
          expectedRepoFilter: repoFilter,
          expectedDays: safeDays,
          expectedSubDir: subDirScope,
        })
        : 0;
      outRows = rows.slice(offset, offset + pageSize);
      if (offset + pageSize < rows.length) {
        nextCursor = encodeVaultCursor(offset + pageSize, {
          granularity: "daily",
          repoFilter,
          days: safeDays,
          subDir: subDirScope,
        });
        truncated = true;
      }
    } else {
      truncated = rows.length > 365;
      outRows = rows.slice(-365);
    }
  } else if (cleanGranularity === "weekly") {
    const weeklyAll = aggregateWeeklyRows(rows);
    if (paginating) {
      const offset = cursor !== null && cursor !== undefined
        ? decodeVaultCursor(cursor, {
          expectedGranularity: "weekly",
          totalItems: weeklyAll.length,
          expectedRepoFilter: repoFilter,
          expectedDays: safeDays,
          expectedSubDir: subDirScope,
        })
        : 0;
      outWeekly = weeklyAll.slice(offset, offset + pageSize);
      if (offset + pageSize < weeklyAll.length) {
        nextCursor = encodeVaultCursor(offset + pageSize, {
          granularity: "weekly",
          repoFilter,
          days: safeDays,
          subDir: subDirScope,
        });
        truncated = true;
      }
    } else {
      outWeekly = weeklyAll;
    }
  } else if (cursor !== null && cursor !== undefined) {
    decodeVaultCursor(cursor, {
      expectedGranularity: "summary",
      totalItems: 0,
      expectedRepoFilter: repoFilter,
      expectedDays: safeDays,
      expectedSubDir: subDirScope,
    });
  }

  const out = {
    data_dir: vault.data_dir,
    files_scanned: vault.files_scanned,
    row_count: rows.length,
    granularity: cleanGranularity,
    repositories: vault.repositories,
    summary: {
      ...vault.summary,
      earliest_date: rows.length > 0 ? rows[0].date : null,
      latest_date: rows.length > 0 ? rows[rows.length - 1].date : null,
    },
    by_repo: byRepo,
    next_cursor: nextCursor,
    meta: {
      source: "local_csv_vault",
      window_days: safeDays,
      row_count: rows.length,
      truncated,
      has_more: nextCursor !== null,
    },
  };
  if (outRows !== undefined) out.rows = outRows;
  if (outWeekly !== undefined) out.weekly = outWeekly;
  return out;
}
