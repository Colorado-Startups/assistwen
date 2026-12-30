# Assistwen Documentation (`Colorado-Startups/assistwen`)

Visual guide to **Assistwen** (`uh-SIST-wen`, `Assistant` + `Arwen`), the open-source (`Apache-2.0`, `$0` Linux and macOS OSS) AI-powered **Hero Agent** (executive assistant engine) for **Mirror Spire v2** Inbox Zero, Chrono Calendar scheduling, VIP contacts, and Drive + iWork Scroll triage on `$0` Cloudflare Edge.

> Assistwen is an open-source Hero Agent from Colorado Startups. It runs in your own AI tool and can make mistakes, so always verify email, calendar, contact, and Drive approvals before sending ([`Colorado-Startups/brand@v6.1.0`](https://github.com/Colorado-Startups/brand/releases/tag/v6.1.0), Decisions 147 and 151 to 154; [`61797e5`](https://github.com/Colorado-Startups/brand/commit/61797e565d68f7ef5d9a32f456411a9963139d07), Decisions 155 and 156; docs head [`f52e518`](https://github.com/Colorado-Startups/brand/commit/f52e51812b95cf82a4bac42d84e92ac3d1a900e5)).

```mermaid
flowchart LR
  AI["13+ AI Desktop Apps<br/>OAuth 2.1 + PKCE S256"] -->|"/mcp (read + propose)"| CF["Buyer's $0 Cloudflare Worker<br/>AssistwenSpire SQLite DO (15m Cron)"]
  VAULT["Private Buyer GitHub Vault<br/>product.lock + style.md + initiatives.md"] -->|"bump.yml"| CF
  CF <-->|"/link HMAC"| APP["Assistwen CLI (assistwen-setup / assistwen-sync)<br/>or Store App"]
  APP -->|"Wax Seal + 10s Recall"| WS["Google · Microsoft 365 · Apple iCloud + iWork"]
```

## Documentation Map

| Guide | Covers |
|---|---|
| [Architecture](architecture.md) | Engine boundaries, portable SQLite/FTS5 seam, Cloudflare Edge Worker + `/mcp`, Workspace connectors, and 13+ AI Desktop client setup |
| [Mirror Spire Game](mirror-spire.md) | 5-card intent hands, Balatro combos, 6 light ranks/charms, Wax Seal + 10s Recall, and accessibility controls |
| [Release and Troubleshooting](release-and-troubleshooting.md) | Attributed evidence, release `v2.0.0` metadata defect `#66`, Board #14 work queue, implementation record, and troubleshooting |

## Language and Packaging Status

| Metric | Current State |
|---|---|
| **Codebase Stack** | `100% TypeScript` (strict `ES2023`, Node 24+ native `.ts` + compiled `dist/` bins and `game/public/*.js`), HTML and CSS |
| **OSS Distribution** | GitHub release [`v2.0.0`](https://github.com/Colorado-Startups/assistwen/releases/tag/v2.0.0) exists (`Apache-2.0`, Linux and macOS CLIs: `assistwen-mcp`, `assistwen-setup`, `assistwen-sync`); manifests still report `1.1.0` pending [#66](https://github.com/Colorado-Startups/assistwen/issues/66) and npm returned `E404` on 2026-12-16 |
| **MCP Registry Identity** | Root `server.json` (`2025-12-11` schema, `mcpName: io.github.Colorado-Startups/assistwen`, `npm` + Streamable HTTP) |
| **AI Policy** | OpenAI (`ChatGPT`/`Codex`) and xAI (`Grok Build`) supported via TOML; China-hosted model/endpoint ban enforced |

## Implementation Highlights

| Surface | State | Verification |
|---|---|---|
| **Mirror Spire v2 HUD** | Implemented; historical startup JS `13,755 B` (`< 15,360 B`) | [QA #43](https://github.com/Colorado-Startups/assistwen/issues/43) records Accessibility `100`, SEO `100`, Agentic Browsing `100`, Best Practices `96/100`. Current measurements require rerun |
| **13+ AI Desktop Surfaces** | Implemented (`tools/connect-ai.ts`, `server.json`, `plugin/SKILL.md`) | OAuth 2.1 `/authorize` 302 + DCR + symmetric `assistwen:read` / `assistwen:propose` + fail-closed owner guard |
| **Edge-Native Sync & Storage** | Implemented (`worker/src/{do,index}.ts`, `15m` Cron) | Google + M365 sync, RAM-only Apple `--mode cloudflare-only` (`0 B` local SQLite DB), `16 KB` cap, `90d` compaction |
| **Buyer GitHub Vault** | Implemented (`templates/buyer-vault/`, `assistwen-setup`) | Automated upstream lock PRs (`bump.yml`), `STYLE.md` + `initiatives.md` persona config |
| **Character Kit Wave H** | Implemented (`#63` + `#64`, `d7afac8`, `^1.1.7` / kit `v1.1.8`) | Imports `@colorado-startups/character-kit/worker` + `/pack`; `1` shared MCP version set (`2026-07-28`), `1` cron |

## Governance & Quick Links

| Surface | Link |
|---|---|
| **Project Board** | [Board #14: Assistwen](https://github.com/orgs/Colorado-Startups/projects/14) |
| **Bounded Bug Issues** | [Issues](https://github.com/Colorado-Startups/assistwen/issues) |
| **Repository Root** | [`README.md`](../README.md) |
