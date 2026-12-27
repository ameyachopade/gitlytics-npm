export const version: string;

export class GitlyticsError extends Error {}
export class GitHubAPIError extends GitlyticsError {
  statusCode: number | null;
}
export class GitHubRateLimitError extends GitHubAPIError {
  resetAt: number | null;
}
export class TokenExpiredError extends GitHubAPIError {}
export class NoTrafficDataError extends GitlyticsError {}
export class StarHistoryFetchError extends GitHubAPIError {}
export class StargazersRestrictedError extends StarHistoryFetchError {}

export interface TrafficRecord {
  date: string;
  repository: string;
  views: number;
  unique_visitors: number;
  clones: number;
  unique_cloners: number;
  stars: number;
  forks: number;
  releases: number;
  language: string;
  topics: string;
  watchers_count: number;
  created_at: string;
  open_issues_count: number;
  top_referrer: string;
  top_referrer_views: number;
  top_referrer_uniques: number;
  _raw_referrers: string;
  top_path: string;
  top_path_views: number;
  top_path_uniques: number;
  _raw_paths: string;
}

export interface RepoTrafficSummary {
  repository: string;
  views: number;
  unique_visitors: number;
  clones: number;
  unique_cloners: number;
  stars: number;
  forks: number;
  days: number;
}

export interface FetchTrafficOptions {
  token?: string;
  repoName?: string | string[] | null;
  metrics?: string[] | null;
  returnFormat?: "timeseries" | "summary";
  publicOnly?: boolean;
  fetchImpl?: typeof fetch;
}

export interface SyncOptions {
  token?: string;
  repoName?: string | string[] | null;
  dataDir?: string;
  outputMode?: "monthly" | "yearly";
  metrics?: string[] | null;
  publicOnly?: boolean;
  exportJson?: string | null;
  exportPublicOnly?: boolean;
  fetchImpl?: typeof fetch;
}

export interface SyncResult {
  syncedRecords: number;
  files: string[];
  totalRows: number;
  exported: { path: string; rowCount: number } | null;
}

export interface StarPoint {
  date: string;
  stars: number;
}

export interface QueryCsvVaultOptions {
  dataDir?: string;
  repoName?: string | null;
  days?: number;
}

export interface CsvVaultResult {
  data_dir: string;
  files_scanned: number;
  row_count: number;
  repositories: string[];
  summary: {
    total_views: number;
    total_unique_visitors: number;
    total_clones: number;
    total_unique_cloners: number;
    clone_to_visitor_ratio: number;
  };
  rows: TrafficRecord[];
}

export interface WidgetEmbedOptions {
  kind:
    | "card"
    | "tech_badge"
    | "static_badge"
    | "live_badge"
    | "pypi_badge"
    | "npm_badge"
    | "skills_badge"
    | "logo"
    | "chart"
    | "star_history";
  username?: string;
  cardType?: string;
  card_type?: string;
  owner?: string;
  repo?: string;
  metric?: "views" | "clones" | "stars";
  packageName?: string;
  package_name?: string;
  skillsPath?: string;
  skills_path?: string;
  slug?: string;
  label?: string;
  message?: string;
  value?: string;
  theme?: string;
  darkTheme?: string;
  dark_theme?: string;
  lightTheme?: string;
  light_theme?: string;
  variant?: string;
  shape?: string;
  style?: "icon" | "icon_label" | "icon_label_value";
  color?: string;
  labelColor?: string;
  label_color?: string;
  valueColor?: string;
  value_color?: string;
  hideBorder?: boolean;
  hide_border?: boolean;
  alt?: string;
  alt_text?: string;
  href?: string;
  format?: "all" | "markdown" | "html" | "picture" | "url";
}

export interface WidgetEmbedResult {
  kind: string;
  url: string;
  markdown?: string;
  html?: string;
  dual_theme_picture_html?: string | null;
  href?: string;
}

export interface WidgetEmbedBatchOptions {
  items: Array<WidgetEmbedOptions & { id?: string }>;
  defaults?: Partial<WidgetEmbedOptions>;
  format?: "all" | "markdown" | "html" | "picture" | "url";
  layout?: "none" | "inline_markdown" | "centered_html";
  on_error?: "partial" | "fail_fast";
  include_items?: boolean;
}

export interface WidgetEmbedBatchResult {
  requested: number;
  succeeded: number;
  failed: number;
  format: string;
  layout: string;
  errors: Array<{ index: number; id?: string; error: string }>;
  items?: Array<WidgetEmbedResult & { index: number; id?: string }>;
  combined_snippet?: string;
}

export interface TemporalCouplingPair {
  file_a: string;
  file_b: string;
  shared_commits: number;
  coupling_ratio: number;
}

export interface DashboardOptions {
  dataDir?: string;
  host?: string;
  port?: number;
  publicBind?: boolean;
}

export interface AnalyzeLocalRepoOptions {
  repoPath?: string;
  days?: number;
  maxHotspots?: number;
  allowedRoot?: string | null;
}

export interface LocalRepoAnalysisReport {
  path: string;
  repo_name: string;
  branch: string;
  days: number;
  total_commits: number;
  active_authors: number;
  bus_factor: number;
  commits_per_week: number;
  top_authors: Array<{ author: string; commits: number; share_pct: number }>;
  hotspots: Array<{ file: string; touches: number }>;
  temporal_coupling: TemporalCouplingPair[];
  weekly_commits: Array<{ week: string; commits: number }>;
  agent_prompt: string;
}

export function analyzeLocalRepo(options?: AnalyzeLocalRepoOptions): LocalRepoAnalysisReport;

export function fetchTraffic(
  options?: FetchTrafficOptions,
): Promise<{ records?: TrafficRecord[]; repositories?: RepoTrafficSummary[]; privateRepos: Set<string> }>;

export function sync(options?: SyncOptions): Promise<SyncResult>;

export function fetchStarHistory(
  owner: string,
  repo: string,
  options?: { token?: string; maxPages?: number; fetchImpl?: typeof fetch },
): Promise<StarPoint[]>;

export function queryCsvVault(options?: QueryCsvVaultOptions): CsvVaultResult;

export function exportVaultToJson(options: {
  dataDir?: string;
  outputPath: string;
  exportPublicOnly?: boolean;
  privateRepos?: Set<string>;
}): { path: string; rowCount: number };

export function buildWidgetEmbed(options: WidgetEmbedOptions): WidgetEmbedResult;

export function buildWidgetBatch(options: WidgetEmbedBatchOptions): WidgetEmbedBatchResult;

export function serveDashboard(
  options?: DashboardOptions,
): Promise<{ server: import("node:http").Server; host: string; port: number }>;

export interface AgentSetupIo {
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  isTty?: boolean;
  home?: string;
  cwd?: string;
}

export function runAgentSetup(argv?: string[], io?: AgentSetupIo): Promise<number>;
