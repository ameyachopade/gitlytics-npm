<div align="center">

<img src="https://raw.githubusercontent.com/ameyachopade/gitlytics/main/assets/logo.png" alt="Gitlytics Logo" width="140" />

# `@gitlytics/cli`

### Zero-Dependency Git Intelligence CLI, JS/TS SDK, Dual-Mode MCP & Local Dashboard

The JavaScript/TypeScript companion to PyPI [`gitlytics`](https://pypi.org/project/gitlytics/) - 100% CSV-vault compatible, pure-Git offline analyzer, bundled Local Vault dashboard, and zero runtime dependencies. Version 0.16.0.

[![Node](https://api.gitlytics.dev/api/badge/tech.svg?slug=nodedotjs&style=icon_label_value&label=Node&value=18%2B&theme=gitlytics-dark&variant=clay)](https://nodejs.org/)
[![TypeScript](https://api.gitlytics.dev/api/badge/tech.svg?slug=typescript&style=icon_label_value&label=Types&value=Included&theme=gitlytics-dark&variant=clay)](https://www.typescriptlang.org/)

<br/>

<!-- GITLYTICS:ECOSYSTEM_BADGES:START -->
[![PyPI](https://api.gitlytics.dev/api/badge/pypi/gitlytics.svg?label=PyPI&color=E25A1C&theme=gitlytics-dark&variant=clay)](https://pypi.org/project/gitlytics/)
[![npm](https://api.gitlytics.dev/api/badge/npm/@gitlytics/cli.svg?label=npm&color=E25A1C&theme=gitlytics-dark&variant=clay)](https://www.npmjs.com/package/@gitlytics/cli)
[![License](https://api.gitlytics.dev/api/badge/static.svg?label=License&message=Apache+2.0+%2B+CC&color=334155&theme=gitlytics-dark&variant=clay)](LICENSE)
[![Agent Skills](https://api.gitlytics.dev/api/badge/skills/ameyachopade/gitlytics-plugin.svg?label=skills.sh&color=334155&theme=gitlytics-dark&variant=clay)](https://skills.sh/ameyachopade/gitlytics-plugin)
[![MCP](https://api.gitlytics.dev/api/badge/static.svg?label=MCP&message=OAuth+2.1&color=E25A1C&theme=gitlytics-dark&variant=clay)](https://docs.gitlytics.dev/mcp)

<br/>

[![Home](https://api.gitlytics.dev/api/badge/static.svg?label=Site&message=gitlytics.dev&color=334155&theme=gitlytics-dark&variant=clay)](https://gitlytics.dev)
[![Dashboard](https://api.gitlytics.dev/api/badge/static.svg?label=App&message=dashboard.gitlytics.dev&color=334155&theme=gitlytics-dark&variant=clay)](https://dashboard.gitlytics.dev)
[![Portfolio](https://api.gitlytics.dev/api/badge/static.svg?label=Portfolio&message=portfolio.gitlytics.dev&color=334155&theme=gitlytics-dark&variant=clay)](https://portfolio.gitlytics.dev)
[![Widgets](https://api.gitlytics.dev/api/badge/static.svg?label=Widgets&message=widgets.gitlytics.dev&color=334155&theme=gitlytics-dark&variant=clay)](https://widgets.gitlytics.dev)
[![Docs](https://api.gitlytics.dev/api/badge/static.svg?label=Docs&message=docs.gitlytics.dev&color=334155&theme=gitlytics-dark&variant=clay)](https://docs.gitlytics.dev)
[![Blog](https://api.gitlytics.dev/api/badge/static.svg?label=Blog&message=blog.gitlytics.dev&color=334155&theme=gitlytics-dark&variant=clay)](https://blog.gitlytics.dev)
<!-- GITLYTICS:ECOSYSTEM_BADGES:END -->

<br/>

**[Install](#-installation)** · **[CLI](#-cli-quick-reference)** · **[MCP](#-dual-mode-mcp-server)** · **[SDK](#-javascript--typescript-sdk)** · **[Ecosystem](#-the-gitlytics-ecosystem)**

</div>

---

## ⚡ Installation

```bash
npm install -g @gitlytics/cli   # Global CLI
npm install @gitlytics/cli      # Project SDK (ESM + TypeScript types)
```

Or run directly without installing via `npx @gitlytics/cli <command>`.

---

## 💻 CLI Quick Reference

| Command | Purpose | Example |
| :--- | :--- | :--- |
| `analyze` | Pure-Git offline repository audit (zero token required) | `npx @gitlytics/cli analyze . --days 90` |
| `fetch` | Pull live GitHub traffic as a formatted table or summary | `npx @gitlytics/cli fetch --repo-name owner/repo --print-table` |
| `sync` | Archive snapshots into monthly CSV vaults (Python-compatible) | `npx @gitlytics/cli sync --data-dir ./data --output-mode monthly` |
| `stars` | Fetch cumulative stargazer trajectory | `npx @gitlytics/cli stars owner/repo --json` |
| `dashboard` | Launch the local loopback dashboard | `npx @gitlytics/cli dashboard --data-dir ./data --port 8000` |
| `mcp` | Start the dual-mode MCP server (`cloud` or `local`) | `npx -y @gitlytics/cli mcp --mode local --data-dir ./data` |
| `setup` | Detect coding agents and configure Gitlytics MCP (alias `install-mcp`) | `npx @gitlytics/cli setup --dry-run` |

---

## 🔌 Dual-Mode MCP Server

```bash
# Cloud MCP bridge - 12 canonical tools + 5 composable toolsets + 1 unified MCP App via https://api.gitlytics.dev/mcp
npx -y @gitlytics/cli mcp --mode cloud

# Local offline CSV vault & pure-Git MCP server - 10 uniform local_* tools, env-var token only
npx -y @gitlytics/cli mcp --mode local --data-dir ./data
```

```mermaid
%%{init: {'theme': 'base', 'themeVariables': { 'darkMode': true, 'background': 'transparent', 'primaryColor': '#221f1c', 'primaryTextColor': '#f5f1ec', 'primaryBorderColor': '#4a4139', 'lineColor': '#a89f96', 'secondaryColor': '#191614', 'tertiaryColor': '#191614', 'clusterBkg': '#191614', 'clusterBorder': '#3b342d', 'titleColor': '#f5f1ec', 'edgeLabelBackground': '#191614', 'fontSize': '14px' }}}%%
flowchart LR
    AGENT["AI Agent / IDE<br/>Claude · Cursor · Antigravity"] --> CLI["@gitlytics/cli mcp"]
    CLI -- "--mode local" --> LOCAL[("Local CSV Vault<br/>10 local_* Tools")]
    CLI -- "--mode cloud" --> CLOUD["api.gitlytics.dev/mcp<br/>12 Tools · 5 Toolsets · 1 MCP App"]

    classDef nodeDark fill:#221f1c,stroke:#4a4139,color:#f5f1ec,stroke-width:1.2px
    classDef accent fill:#261f1a,stroke:#D94A1E,color:#f5f1ec,stroke-width:1.5px
    class AGENT,CLI nodeDark
    class LOCAL,CLOUD accent
```

---

## 📦 JavaScript / TypeScript SDK

```ts
import {
  analyzeLocalRepo,
  fetchTraffic,
  sync,
  fetchStarHistory,
  queryCsvVault,
  buildWidgetEmbed,
} from "@gitlytics/cli";

const localAudit = analyzeLocalRepo({ repoPath: ".", days: 90 });
const result = await sync({ dataDir: "./data", outputMode: "monthly" });
const vault = queryCsvVault({ dataDir: "./data", days: 90 });
const badge = buildWidgetEmbed({ kind: "tech_badge", slug: "typescript", style: "icon_label" });
```

---

## 🔗 The Gitlytics Ecosystem

| Project | Role | Link |
| :--- | :--- | :--- |
| **[gitlytics](https://github.com/ameyachopade/gitlytics)** | Core Python library, CLI 0.16.0 (26 commands including `init`, `vault`, `workspace`, `hook`, `test-impact`, `audit`, and `setup`), reusable `gitlytics-gate` Action & local dashboard | [PyPI](https://pypi.org/project/gitlytics/) |
| **[gitlytics-npm](https://github.com/ameyachopade/gitlytics-npm)** *(this package)* | Zero-dependency Node.js CLI, JS/TS SDK, dual-mode MCP & local dashboard | [npm (`@gitlytics/cli`)](https://www.npmjs.com/package/@gitlytics/cli) |
| **[gitlytics-plugin](https://github.com/ameyachopade/gitlytics-plugin)** | Official multi-host plugin (Antigravity, Claude Code, Grok Build, Codex, OpenCode), MCP configs, 7 Vercel Agent Skills & 3 delegate agents | [skills.sh](https://skills.sh/ameyachopade/gitlytics-plugin) |
| **[gitlytics-github-traffic-automation](https://github.com/ameyachopade/gitlytics-github-traffic-automation)** | Composite GitHub Action for automated CSV traffic backups | [GitHub Action](https://github.com/ameyachopade/gitlytics-github-traffic-automation) |
| **Gitlytics Portfolio** | Verified recruiter portfolio across GitHub, 12 coding & AI platforms & PDF export | [portfolio.gitlytics.dev](https://portfolio.gitlytics.dev) |
| **Gitlytics Cloud Workspace** | Code Guard, Security Deep Scan & Delta Scan, Triage Inbox, Cloud AST & Org Command Center | [dashboard.gitlytics.dev](https://dashboard.gitlytics.dev) |
| **Gitlytics API & MCP** | 50-card / 200-logo SVG engine, `used_by.svg` & `openssf.svg`, Streamable HTTP MCP (`/mcp-oauth`, `/mcp`) | [api.gitlytics.dev](https://api.gitlytics.dev) |
| **Web, Docs & Blog** | Official Homepage, Documentation Hub, Engineering Blog & Changelog | [gitlytics.dev](https://gitlytics.dev) · [docs](https://docs.gitlytics.dev) · [blog](https://blog.gitlytics.dev) · [changelog](https://gitlytics.dev/changelog) |

---

## 🤝 Contributing, Security & License

- **Contributing** - [`CONTRIBUTING.md`](CONTRIBUTING.md)
- **Security** - [`SECURITY.md`](SECURITY.md)
- **License** - **Apache License 2.0 + Commons Clause v1.0**. See [`LICENSE`](LICENSE) for details.

<div align="center">

<sub>If `@gitlytics/cli` is useful in your workflow, consider leaving a <b>⭐ Star on <a href="https://github.com/ameyachopade/gitlytics-npm">GitHub</a></b>.</sub>

</div>
