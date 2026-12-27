import { API_BASE } from "./version.js";
import { validateOwnerRepo } from "./validation.js";

export const VALID_WIDGET_KINDS = new Set([
  "card",
  "tech_badge",
  "static_badge",
  "live_badge",
  "pypi_badge",
  "npm_badge",
  "skills_badge",
  "logo",
  "chart",
  "star_history",
]);

export const VALID_LIVE_METRICS = new Set(["views", "clones", "stars"]);
export const VALID_OUTPUT_FORMATS = new Set(["all", "markdown", "html", "picture", "url"]);
export const VALID_BATCH_LAYOUTS = new Set(["none", "inline_markdown", "centered_html"]);
export const VALID_BATCH_ERROR_MODES = new Set(["partial", "fail_fast"]);
export const MAX_LOCAL_WIDGET_BATCH_SIZE = 30;

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const GITHUB_USER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const PYPI_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9])?$/;
const NPM_RE = /^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,127}$/;
const SKILLS_PATH_RE = /^[A-Za-z0-9._/-]{1,64}$/;
const HEX_COLOR_RE = /^#?[0-9a-fA-F]{3,8}$/;
const NAMED_COLOR_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,23}$/;
const UNSAFE_HREF_RE = /[<>"'`]|javascript:|data:/i;

const BATCH_DEFAULT_KEYS = new Set([
  "username",
  "owner",
  "repo",
  "theme",
  "dark_theme",
  "darkTheme",
  "light_theme",
  "lightTheme",
  "variant",
  "shape",
  "style",
  "color",
  "label_color",
  "labelColor",
  "value_color",
  "valueColor",
  "hide_border",
  "hideBorder",
]);

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/'/g, "&#39;");
}

function escapeMarkdownAlt(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/[\r\n]+/g, " ")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

function validateSlug(field, value) {
  const cleaned = String(value ?? "").trim().toLowerCase();
  if (!cleaned || !SLUG_RE.test(cleaned)) {
    throw new Error(`Invalid ${field} ${JSON.stringify(value)}: expected lowercase slug [a-z0-9_-].`);
  }
  return cleaned;
}

function validateColor(field, value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const cleaned = String(value).trim();
  if (HEX_COLOR_RE.test(cleaned)) return cleaned.replace(/^#/, "");
  if (NAMED_COLOR_RE.test(cleaned)) return cleaned.toLowerCase();
  throw new Error(`Invalid ${field} ${JSON.stringify(value)}.`);
}

function validateHref(value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const cleaned = String(value).trim();
  if (cleaned.length > 512) throw new Error("href must be at most 512 characters.");
  if (/\s/.test(cleaned) || /[\x00-\x1f\x7f]/.test(cleaned)) {
    throw new Error("href must not contain whitespace or control characters.");
  }
  if (UNSAFE_HREF_RE.test(cleaned)) {
    throw new Error("href contains disallowed characters.");
  }
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error("href must be a valid http:// or https:// URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("href must be a valid http:// or https:// URL.");
  }
  return cleaned;
}

function validateSafeText(field, value, maxLen = 64) {
  if (value === undefined || value === null) return "";
  const cleaned = String(value).trim();
  if (!cleaned) return "";
  if (cleaned.length > maxLen) {
    throw new Error(`${field} must be at most ${maxLen} characters.`);
  }
  if (/[\x00-\x1f\x7f]/.test(cleaned)) {
    throw new Error(`${field} must not contain control characters.`);
  }
  return cleaned;
}

/**
 * Build hosted Gitlytics SVG URLs, Markdown, and HTML snippets for READMEs.
 */
export function buildWidgetEmbed(options = {}) {
  const {
    kind = "card",
    username = "",
    cardType,
    card_type,
    owner = "",
    repo = "",
    metric = "views",
    packageName,
    package_name,
    skillsPath,
    skills_path,
    slug = "",
    label = "",
    message = "",
    value = "",
    theme = "",
    darkTheme,
    dark_theme,
    lightTheme,
    light_theme,
    variant = "",
    shape = "",
    style = "",
    color = "",
    labelColor,
    label_color,
    valueColor,
    value_color,
    hideBorder,
    hide_border,
    alt = "",
    alt_text = "",
    href = "",
    format = "all",
  } = options;

  const cleanKind = String(kind ?? "").trim().toLowerCase();
  if (!VALID_WIDGET_KINDS.has(cleanKind)) {
    throw new Error(`Unsupported widget kind: ${kind}`);
  }

  const cleanFormat = String(format || "all").trim().toLowerCase();
  if (!VALID_OUTPUT_FORMATS.has(cleanFormat)) {
    throw new Error(`Invalid format: ${format}`);
  }

  const resolvedCardType = cardType ?? card_type ?? "profile-details";
  const resolvedPkgName = packageName ?? package_name ?? "";
  const resolvedSkillsPath = skillsPath ?? skills_path ?? "";
  const resolvedDarkTheme = darkTheme ?? dark_theme ?? "";
  const resolvedLightTheme = lightTheme ?? light_theme ?? "";
  const resolvedLabelColor = labelColor ?? label_color ?? "";
  const resolvedValueColor = valueColor ?? value_color ?? "";
  const resolvedHideBorder = Boolean(hideBorder ?? hide_border ?? false);
  const resolvedAlt = alt || alt_text || "";
  const safeHref = validateHref(href);

  const qs = new URLSearchParams();
  if (theme) qs.set("theme", validateSlug("theme", theme));
  if (variant) qs.set("variant", validateSlug("variant", variant));
  if (shape) qs.set("shape", validateSlug("shape", shape));
  if (resolvedHideBorder) qs.set("hide_border", "true");

  const cVal = validateColor("color", color);
  const lcVal = validateColor("label_color", resolvedLabelColor);
  const vcVal = validateColor("value_color", resolvedValueColor);
  if (cVal) qs.set("color", cVal);
  if (lcVal) qs.set("label_color", lcVal);
  if (vcVal) qs.set("value_color", vcVal);

  let urlPath = "";
  let defaultAlt = "Gitlytics Widget";

  if (cleanKind === "card") {
    const cleanUser = String(username || "").trim();
    if (!cleanUser || !GITHUB_USER_RE.test(cleanUser)) {
      throw new Error("Valid username is required for kind='card'");
    }
    const cleanCardType = validateSlug("cardType", resolvedCardType);
    urlPath = `/api/cards/${encodeURIComponent(cleanCardType)}/${encodeURIComponent(cleanUser)}.svg`;
    defaultAlt = `${cleanUser} ${cleanCardType}`;
  } else if (cleanKind === "tech_badge") {
    if (!slug) throw new Error("slug is required for kind='tech_badge'");
    const cleanSlug = validateSlug("slug", slug);
    qs.set("slug", cleanSlug);
    if (style) qs.set("style", validateSafeText("style", style, 32));
    if (label) qs.set("label", validateSafeText("label", label, 64));
    if (value) qs.set("value", validateSafeText("value", value, 64));
    urlPath = "/api/badge/tech.svg";
    defaultAlt = label || cleanSlug;
  } else if (cleanKind === "static_badge") {
    const cleanLabel = validateSafeText("label", label, 64);
    const cleanMessage = validateSafeText("message", message || value, 64);
    if (!cleanLabel || !cleanMessage) {
      throw new Error("label and message are required for kind='static_badge'");
    }
    qs.set("label", cleanLabel);
    qs.set("message", cleanMessage);
    if (slug) qs.set("logo", validateSlug("slug", slug));
    urlPath = "/api/badge/static.svg";
    defaultAlt = `${cleanLabel}: ${cleanMessage}`;
  } else if (cleanKind === "live_badge" || cleanKind === "chart") {
    const [cleanOwner, cleanRepo] = validateOwnerRepo(owner, repo);
    const cleanMetric = String(metric || "views").trim().toLowerCase();
    if (!VALID_LIVE_METRICS.has(cleanMetric)) {
      throw new Error(`Invalid metric '${metric}': expected views, clones, or stars.`);
    }
    if (label && cleanKind === "live_badge") {
      qs.set("label", validateSafeText("label", label, 64));
    }
    const prefix = cleanKind === "live_badge" ? "/api/badge" : "/api/chart";
    urlPath = `${prefix}/${cleanOwner}/${cleanRepo}/${cleanMetric}.svg`;
    defaultAlt = cleanKind === "chart" ? `${cleanOwner}/${cleanRepo} ${cleanMetric} chart` : `${cleanOwner}/${cleanRepo} ${cleanMetric}`;
  } else if (cleanKind === "pypi_badge") {
    const pkg = String(resolvedPkgName || "").trim();
    if (!pkg || !PYPI_RE.test(pkg)) throw new Error("Valid packageName is required for kind='pypi_badge'");
    if (label) qs.set("label", validateSafeText("label", label, 64));
    urlPath = `/api/badge/pypi/${encodeURIComponent(pkg)}.svg`;
    defaultAlt = `PyPI ${pkg}`;
  } else if (cleanKind === "npm_badge") {
    const pkg = String(resolvedPkgName || "").trim();
    if (!pkg || pkg.includes("..") || !NPM_RE.test(pkg)) {
      throw new Error("Valid packageName is required for kind='npm_badge'");
    }
    if (label) qs.set("label", validateSafeText("label", label, 64));
    urlPath = `/api/badge/npm/${pkg}.svg`;
    defaultAlt = `npm ${pkg}`;
  } else if (cleanKind === "skills_badge") {
    const [cleanOwner, cleanRepo] = validateOwnerRepo(owner, repo);
    if (resolvedSkillsPath) {
      let cleanedSp = String(resolvedSkillsPath).trim();
      let start = 0;
      let end = cleanedSp.length;
      while (start < end && cleanedSp.charCodeAt(start) === 47) start += 1;
      while (end > start && cleanedSp.charCodeAt(end - 1) === 47) end -= 1;
      cleanedSp = cleanedSp.slice(start, end);
      if (!cleanedSp || cleanedSp.includes("..") || !SKILLS_PATH_RE.test(cleanedSp)) {
        throw new Error("Invalid skills_path.");
      }
      qs.set("path", cleanedSp);
    }
    if (label) qs.set("label", validateSafeText("label", label, 64));
    urlPath = `/api/badge/skills/${cleanOwner}/${cleanRepo}.svg`;
    defaultAlt = `${cleanOwner}/${cleanRepo} skills`;
  } else if (cleanKind === "logo") {
    const cleanSlug = validateSlug("slug", slug);
    if (qs.has("color")) {
      qs.set("icon_color", qs.get("color"));
      qs.delete("color");
    }
    if (qs.has("label_color")) {
      qs.set("bg_color", qs.get("label_color"));
      qs.delete("label_color");
    }
    urlPath = `/api/logos/${cleanSlug}.svg`;
    defaultAlt = cleanSlug;
  } else if (cleanKind === "star_history") {
    const [cleanOwner, cleanRepo] = validateOwnerRepo(owner, repo);
    qs.set("owner", cleanOwner);
    qs.set("repo", cleanRepo);
    urlPath = "/api/star-history-image";
    defaultAlt = `${cleanOwner}/${cleanRepo} star history`;
  }

  const query = qs.toString();
  const url = `${API_BASE}${urlPath}${query ? `?${query}` : ""}`;
  const rawAlt = resolvedAlt ? String(resolvedAlt).slice(0, 160) : defaultAlt;
  const mdAlt = escapeMarkdownAlt(rawAlt);
  const htmlAlt = escapeHtml(rawAlt);
  const htmlUrl = escapeHtml(url);

  let markdown = `![${mdAlt}](${url})`;
  let html = `<img src="${htmlUrl}" alt="${htmlAlt}" />`;
  if (safeHref) {
    const mdHref = safeHref.replace(/\(/g, "%28").replace(/\)/g, "%29");
    markdown = `[${markdown}](${mdHref})`;
    html = `<a href="${escapeHtml(safeHref)}">${html}</a>`;
  }

  let dualThemePictureHtml = null;
  if (resolvedDarkTheme || resolvedLightTheme || cleanFormat === "picture") {
    const dTheme = resolvedDarkTheme ? validateSlug("dark_theme", resolvedDarkTheme) : qs.get("theme") || "gitlytics-dark";
    const lTheme = resolvedLightTheme ? validateSlug("light_theme", resolvedLightTheme) : "gitlytics-light";
    const darkQs = new URLSearchParams(qs);
    darkQs.set("theme", dTheme);
    const lightQs = new URLSearchParams(qs);
    lightQs.set("theme", lTheme);
    const darkUrl = escapeHtml(`${API_BASE}${urlPath}?${darkQs.toString()}`);
    const lightUrl = escapeHtml(`${API_BASE}${urlPath}?${lightQs.toString()}`);
    const picture = [
      "<picture>",
      `  <source media="(prefers-color-scheme: dark)" srcset="${darkUrl}" />`,
      `  <source media="(prefers-color-scheme: light)" srcset="${lightUrl}" />`,
      `  <img alt="${htmlAlt}" src="${darkUrl}" />`,
      "</picture>",
    ].join("\n");
    dualThemePictureHtml = safeHref ? `<a href="${escapeHtml(safeHref)}">\n${picture}\n</a>` : picture;
  }

  let out;
  if (cleanFormat === "url") {
    out = { kind: cleanKind, url };
  } else if (cleanFormat === "markdown") {
    out = { kind: cleanKind, url, markdown };
  } else if (cleanFormat === "html") {
    out = { kind: cleanKind, url, html };
  } else if (cleanFormat === "picture") {
    out = { kind: cleanKind, url, dual_theme_picture_html: dualThemePictureHtml };
  } else {
    out = { kind: cleanKind, url, markdown, html, dual_theme_picture_html: dualThemePictureHtml };
  }
  if (safeHref) out.href = safeHref;
  return out;
}

export function buildWidgetBatch({
  items,
  defaults = null,
  format = "markdown",
  layout = "none",
  on_error = "partial",
  include_items = true,
} = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("items must be a non-empty array of widget specifications.");
  }
  if (items.length > MAX_LOCAL_WIDGET_BATCH_SIZE) {
    throw new Error(`Batch may contain at most ${MAX_LOCAL_WIDGET_BATCH_SIZE} items.`);
  }
  const cleanFormat = String(format || "markdown").trim().toLowerCase();
  if (!VALID_OUTPUT_FORMATS.has(cleanFormat)) throw new Error(`Invalid format: ${format}`);
  const cleanLayout = String(layout || "none").trim().toLowerCase();
  if (!VALID_BATCH_LAYOUTS.has(cleanLayout)) throw new Error(`Invalid layout: ${layout}`);
  const cleanOnError = String(on_error || "partial").trim().toLowerCase();
  if (!VALID_BATCH_ERROR_MODES.has(cleanOnError)) throw new Error(`Invalid on_error: ${on_error}`);

  const cleanDefaults = {};
  if (defaults !== null && defaults !== undefined) {
    if (typeof defaults !== "object" || Array.isArray(defaults)) {
      throw new Error("defaults must be a JSON object.");
    }
    for (const [k, v] of Object.entries(defaults)) {
      if (!BATCH_DEFAULT_KEYS.has(k)) {
        throw new Error(`Unsupported defaults key: ${k}`);
      }
      if (v !== undefined && v !== null) cleanDefaults[k] = v;
    }
  }

  const results = [];
  const errors = [];
  const layoutParts = [];

  for (let idx = 0; idx < items.length; idx += 1) {
    const rawItem = items[idx];
    let itemId = null;
    try {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
        throw new Error("Each batch item must be a JSON object.");
      }
      const merged = { ...cleanDefaults, ...rawItem };
      if ("id" in merged && merged.id !== undefined && merged.id !== null) {
        itemId = validateSafeText("id", String(merged.id), 64);
        delete merged.id;
      }
      const itemFormat = String(merged.format || cleanFormat).trim().toLowerCase();
      const full = buildWidgetEmbed({ ...merged, format: "all" });

      if (cleanLayout === "inline_markdown") {
        layoutParts.push(full.markdown);
      } else if (cleanLayout === "centered_html") {
        layoutParts.push(full.dual_theme_picture_html || full.html);
      }

      let projected;
      if (itemFormat === "url") {
        projected = { kind: full.kind, url: full.url };
      } else if (itemFormat === "markdown") {
        projected = { kind: full.kind, url: full.url, markdown: full.markdown };
      } else if (itemFormat === "html") {
        projected = { kind: full.kind, url: full.url, html: full.html };
      } else if (itemFormat === "picture") {
        const pic = full.dual_theme_picture_html || buildWidgetEmbed({ ...merged, format: "picture" }).dual_theme_picture_html;
        projected = { kind: full.kind, url: full.url, dual_theme_picture_html: pic };
      } else {
        projected = full;
      }
      if (full.href && !projected.href) projected.href = full.href;
      const entry = { index: idx, ...projected };
      if (itemId !== null) entry.id = itemId;
      results.push(entry);
    } catch (err) {
      if (cleanOnError === "fail_fast") {
        throw new Error(`Batch item ${idx} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      const errEntry = { index: idx, error: err instanceof Error ? err.message : String(err) };
      if (itemId !== null) errEntry.id = itemId;
      errors.push(errEntry);
    }
  }

  let combinedSnippet = null;
  if (cleanLayout === "inline_markdown" && layoutParts.length > 0) {
    combinedSnippet = layoutParts.join(" ");
  } else if (cleanLayout === "centered_html" && layoutParts.length > 0) {
    combinedSnippet = `<p align="center">\n${layoutParts.map((p) => `  ${p}`).join("\n")}\n</p>`;
  }

  const out = {
    requested: items.length,
    succeeded: results.length,
    failed: errors.length,
    format: cleanFormat,
    layout: cleanLayout,
    errors,
  };
  if (include_items || cleanLayout === "none") out.items = results;
  if (combinedSnippet !== null) out.combined_snippet = combinedSnippet;
  return out;
}
