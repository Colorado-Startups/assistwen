# Architecture, Edge MCP, Connectors, and AI Desktop Setup

## System Architecture

```mermaid
flowchart LR
  subgraph OSS["Colorado-Startups/assistwen (Apache-2.0 · $0 Linux/macOS OSS)"]
    S["src/store/ (Schema v3 Sql + FTS5)"]
    P["src/providers/ (Google · M365 · Apple iCloud)"]
    C["src/calendar/ & src/attachments/ (iWork Scrolls)"]
    G["src/game/ (Mirror Spire v2)"]
    W["worker/ ($0 DO + 15m Cron + /mcp)"]
    H["game/public/ (Sunlit HUD 13,790 B)"]
  end
  subgraph STORE["Store Companion (Tauri 2)"]
    T["Mac + Windows Desktop App"]
    Q["Sample Spire + 6-Quest Setup + Wax Seal"]
  end
  OSS -->|"product.lock / engine pin"| STORE
```

| Layer | Design Rule | Verified By |
|---|---|---|
| **Portable SQL** | Single Schema v3 `Sql` seam (`contacts`, `persona_profile`, `messages` FTS5) runs on `node:sqlite` or Durable Object SQLite; read-only `meta.schema_version` open check with per-connection `PRAGMA foreign_keys = ON` and `0o600` preservation ([PR #130](https://github.com/Colorado-Startups/assistwen/pull/130), `#69`) | `test/store.test.ts` |
| **Plain-Text & Size Bounds** | SQLite omits HTML bodies and raw attachment bytes (`16 KB` body cap, `90d` `UPDATE` compaction) | `test/privacy.test.ts` |
| **Zero Silent Deletes** | Append-only audit log; zero `DELETE FROM messages` paths | `test/privacy.test.ts` |
| **Owner-Only Settings** | OAuth `ast_` tokens stay read+propose; `POST /api/{persona,contacts,sync-now,jokers,rest-day}` accept static owner `MCP_BEARER_TOKEN` or DO-backed `HttpOnly; SameSite=Strict; Secure` cookie session + `x-assistwen-csrf` via `GET/POST/DELETE /api/session` (isolated from `/mcp`, fail-closed Hosted HUD; [PR #134](https://github.com/Colorado-Startups/assistwen/pull/134), `#86`) | `worker/test/worker.test.ts` |

## Cloudflare Edge and Remote MCP

```mermaid
flowchart LR
  AI["AI Desktop Apps"] -->|"POST /mcp (OAuth 2.1 PKCE)"| W["Assistwen Worker (<= 5ms CPU)"]
  W --- DO[("AssistwenSpire SQLite DO<br/>1 GB Free · FTS5 · Hibernating WS")]
  APP["Desktop App / CLI"] <-->|"WS /link (HMAC)"| DO
```

| Component | Free Tier Choice | Why |
|---|---|---|
| **Worker + SQLite DO** | 1 Worker + `new_sqlite_classes: ["AssistwenSpire"]` | `$0` no-card, native FTS5, compatible with `workers-scripts.admin` PKCE alone |
| **WebSocket Hibernation** | `ctx.acceptWebSocket` + auto `ping`/`pong` | Zero compute duration charge while waiting for Wax Seal approvals |
| **Remote `/mcp`** | Streamable HTTP JSON-RPC 2.0 + OAuth 2.1 | Exposes read + propose tools only; write execution waits for `/link` digest match. OAuth 2.1 DCR 32-client cap returns HTTP `429` (`too_many_requests`, PR `#102`) instead of evicting active clients; read-only `suggest_calendar_slots` is split from explicit `propose_calendar_slots` (PR `#100`). Recipient checks use exact normalized JSON-array equality (`#108`), `limit`/`durationMinutes` use `clampFiniteInt` (`#109`), and `/link/{sync,publish,decide}` validate JSON objects while `/link/publish` validates approval fields and 64-hex `digestSha256` (PR `#124`, closing `#108`-`#110`). `/link/configure` validates and commits atomically in one transaction (`#80`), sync checkpoints enforce monotonic `configVersion` (`#81`), and `accessTokenCache` is keyed by provider, clientId, and tokenUrl (`#113`, [PR #133](https://github.com/Colorado-Startups/assistwen/pull/133)). Worker auth/HTML/JSON utilities use `@colorado-startups/character-kit` `^1.9.0` (`createAuthGate`, `escapeHtml`, `jsonResponse`; [PR #131](https://github.com/Colorado-Startups/assistwen/pull/131)) |
| **No R2 / No D1 Needed** | Stored inside Durable Object SQLite | Avoids paid R2 activation and D1 401 permission barriers for buyers |

## Workspace Connectors

```mermaid
flowchart LR
  D["Assistwen Engine / App"] -->|PKCE S256| G["Google Workspace<br/>Gmail REST · Calendar v3 · Drive"]
  D -->|PKCE S256| M["Microsoft 365<br/>Graph /delta · Cal · OneDrive"]
  D -->|App Password| A["Apple iCloud / Business<br/>IMAP · CalDAV · NSSharing/.eml"]
```

| Suite | Auth Method | Mail & Calendar | Attachments / Scrolls |
|---|---|---|---|
| **Google Workspace** | Portable PKCE `S256` (local-first / BYO Internal client avoids CASA fee) | Gmail REST + Calendar v3 `freeBusy` & events with minimum `calendar.freebusy` scope, HTTP 403 and per-calendar `errors` handling (`#78`), case-insensitive `cancelled` filtering (`#111`), and HTTP 404 skip in `listGmailRecentMessages` (`#112`, [PR #132](https://github.com/Colorado-Startups/assistwen/pull/132)); paginated `listGmailHistory` with `BigInt` cursor monotonicity and profile-before-backfill recovery (PRs `#103`, `#104`) | Drive recent metadata compass + stream on Wax Seal |
| **Microsoft 365** | Portable PKCE `S256` (`Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, `Files.Read`) | Graph `/delta` incremental mail and paginated `calendarView` sync with `Prefer: outlook.timezone="UTC"` and truncation-safe cancellation guard (PR `#121`) | `<= 3 MB` inline; `> 3 MB` uses `createUploadSession` |
| **Apple iCloud** | 2FA App-Specific Password in OS Keyring | IMAP (`imapflow`) + CalDAV (`caldav.icloud.com`) | OSS macOS `osascript` or Store `NSSharingService` / `.eml` |

## AI Desktop Setup (13+ Supported Clients)

```mermaid
flowchart LR
  U["Owner"] --> OSS["OSS CLI: assistwen-mcp / connect-ai<br/>Atomic 0600 + .bak + Symlink Refusal"]
  U --> STORE["Store App: NSSavePanel ZIP<br/>+ Remote /mcp URL + goose://"]
  OSS --> CLIENTS["13+ AI Desktop Apps"]
  STORE --> CLIENTS
```

| # | Client ID | App Name | OSS Local Config Target | Store App Mode |
|---:|---|---|---|---|
| `1` | `antigravity` | **Antigravity Desktop** | `~/.gemini/config/mcp_config.json` | Remote `/mcp` URL + ZIP |
| `2` | `gemini` | **Gemini CLI / Desktop** | `~/.gemini/settings.json` | Remote `/mcp` URL + ZIP |
| `3` | `opencode` | **OpenCode Desktop** | `~/.config/opencode/opencode.json` | Remote `/mcp` URL + ZIP |
| `4` | `devin` | **Devin Desktop** | `~/.config/devin/mcp.json` | Remote `/mcp` URL + ZIP |
| `5` | `goose` | **Goose Desktop** | `~/.config/goose/config.yaml` | `goose://` link + ZIP |
| `6` | `zed` | **Zed Desktop** | `~/.config/zed/settings.json` | JSONC ZIP |
| `7` | `claude` | **Claude Desktop / Cowork** | `claude_desktop_config.json` | Custom connector + ZIP |
| `8` | `chatgpt` | **ChatGPT Desktop (Local Codex Host)** | `~/.codex/config.toml` + hosted Developer Mode | Remote `/mcp` URL + TOML ZIP |
| `9` | `codex` | **OpenAI Codex CLI** | `~/.codex/config.toml` | TOML ZIP |
| `10` | `copilot` | **VS Code / M365 Copilot** | `.vscode/mcp.json` + Copilot manifest | ZIP + M365 manifest |
| `11` | `grok` | **xAI Grok Build** | `~/.grok/config.toml` | TOML ZIP |
| `12` | `lmstudio` | **LM Studio** | `~/.lmstudio/mcp.json` | JSON ZIP |
| `13` | `anythingllm` | **AnythingLLM** | `anythingllm_mcp_servers.json` | JSON ZIP |

All clients pair over HTTPS `/mcp` with OAuth 2.1 PKCE `S256` (`server.json` + `plugin/SKILL.md`). China-hosted endpoints (`.cn`) and private/loopback SSRF targets are rejected.
