# Assistwen Wiki (`Colorado-Startups/assistwen`)

Visual guide to **Assistwen** (`uh-SIST-wen`, `Assistant` + `Arwen`), the open-source (`Apache-2.0`, `$0` Linux & macOS OSS) AI-powered **Hero Agent** (executive assistant engine) for **Mirror Spire v2** Inbox Zero, Chrono Calendar scheduling, VIP contacts, and Drive + iWork Scroll triage on `$0` Cloudflare Edge.

> Assistwen is an open-source Hero Agent from Colorado Startups. It runs in your own AI tool and can make mistakes, so always verify email, calendar, contact, and Drive approvals before sending ([`Colorado-Startups/brand@v5.10.0`](https://github.com/Colorado-Startups/brand/releases/tag/v5.10.0), Decision 147).

```mermaid
flowchart LR
  AI["13+ AI Desktop Apps<br/>(OAuth 2.1 + PKCE S256)"] -->|"/mcp (read + propose)"| CF["Buyer's $0 Cloudflare Worker<br/>AssistwenSpire SQLite DO (15m Cron)"]
  VAULT["Private Buyer GitHub Vault<br/>product.lock + style.md + initiatives.md"] -->|"bump.yml"| CF
  CF <-->|"/link HMAC"| APP["Assistwen CLI (`assistwen-setup` / `assistwen-sync`)<br/>or Store App"]
  APP -->|"Wax Seal + 10s Recall"| WS["Google · Microsoft 365 · Apple iCloud + iWork"]
```

## Shipped Highlights (`v2.0.0`)

| Surface | State | Verification |
|---|---|---|
| **Mirror Spire v2 HUD** | Implemented; historical startup JS `13,755 B` (`< 15,360 B`) | [QA #43](https://github.com/Colorado-Startups/assistwen/issues/43) records Accessibility `100`, SEO `100`, Agentic Browsing `100`, Best Practices `96/100`. Current measurements require rerun |
| **13+ AI Desktop Surfaces** | Implemented (`tools/connect-ai.ts`, `server.json`, `plugin/SKILL.md`) | OAuth 2.1 `/authorize` 302 + DCR + symmetric `assistwen:read` / `assistwen:propose` + fail-closed owner guard |
| **Edge-Native Sync & Storage** | Implemented (`worker/src/{do,index}.ts`, `15m` Cron) | Google + M365 sync, RAM-only Apple `--mode cloudflare-only` (`0 B` local SQLite DB), `16 KB` cap, `90d` compaction |
| **Buyer GitHub Vault** | Implemented (`templates/buyer-vault/`, `assistwen-setup`) | Automated upstream lock PRs (`bump.yml`), `STYLE.md` + `initiatives.md` persona config |
| **Character Kit Wave H** | Implemented (`#63` + `#64`, `d7afac8`, `^1.1.7` / kit `v1.1.8`) | Imports `@colorado-startups/character-kit/worker` + `/pack`; `1` shared MCP version set (`2026-07-28`), `1` cron |

## Priority Pickup ([Board #14](https://github.com/orgs/Colorado-Startups/projects/14))

| Order | Tracker | Status | Scope |
|---:|---|---|---|
| `1` | [Metadata defect #66](https://github.com/Colorado-Startups/assistwen/issues/66) | Open | Forward-only version correction; existing `v2.0.0` tag contains `1.1.0` manifests |
| `2` | [npm publication](https://github.com/orgs/Colorado-Startups/projects/14?pane=issue&itemId=344606732) | Blocked | Depends on #66, exact-artifact verification and owner auth/approval; public registry returned `E404` on 2026-12-16 |
| `3` | [Official directory submissions](https://github.com/orgs/Colorado-Startups/projects/14?pane=issue&itemId=344606780) | Blocked | Depends on verified artifact and per-directory portal approval |
| Independent | [Dogfood evidence](https://github.com/orgs/Colorado-Startups/projects/14?pane=issue&itemId=344606832) | Needs verification | Full workspace/client/playtest acceptance not proven by #33 deployment checks |
| Independent | [Quality measurement](https://github.com/orgs/Colorado-Startups/projects/14?pane=issue&itemId=344606873) | Needs verification | Current metrics and remaining historical obligations |

## Wiki Map

| Page | Covers |
|---|---|
| [Architecture](Architecture.md) | OSS/Store/Personal Vault boundaries, SQLite DO seam, read+propose & owner-only invariants |
| [Mirror Spire Game](Mirror-Spire-Game.md) | 5-Card Intent Hands, Balatro combos, 3 Jokers, lazy Chrono-Grid, VIP Contacts, Style & Prune Quest, Scrolls |
| [Workspace Connectors](Workspace-Connectors.md) | Google Workspace PKCE, M365 Graph delta, Apple iCloud CalDAV/CardDAV & iWork `.pages/.numbers/.key` |
| [Cloudflare and MCP](Cloudflare-and-MCP.md) | `$0` Free Workers + 1 SQLite Durable Object, 15m Cron, Streamable HTTP `/mcp` & `server.json` |
| [AI Desktop Setup](AI-Desktop-Setup.md) | All 13+ AI Desktop Apps (`connect-ai.ts` + OpenAI Codex / Grok Build TOML + M365) |
| [Ecosystem Alignment](Ecosystem-Alignment.md) | 100% TypeScript consolidation, `v2.0.0` Free Linux OSS release, [Board #14](https://github.com/orgs/Colorado-Startups/projects/14) |
| [Next-Session Build & Dogfood](Next-Session-Build-and-Dogfood.md) | Attributed historical evidence, version defect, separate publication/directory plans and unproven dogfood acceptance |
| [Troubleshooting](Troubleshooting.md) | Dash checks, privacy gate, CASA exemption, sandbox compose, and board/issue flow |
