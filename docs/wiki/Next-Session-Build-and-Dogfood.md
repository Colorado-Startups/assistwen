# Next-Session Build & Colorado Startups Dogfood Blueprint

> **Current Status (2026-12-10):** Foundation milestones `M1` to `M9` and the **`Assistwen`** (`uh-SIST-wen`, `v1.1.0`) rename are complete and live. Coding for the full playable gaming application is paused cleanly; pick up in strict priority order on [Board #14](https://github.com/orgs/Colorado-Startups/projects/14).

## Start Next Session Here (Ordered Backlog)

| Order | Issue | Step | Board Status |
|---|---|---|---|
| `1/4` | [`#31`](https://github.com/Colorado-Startups/assistwen/issues/31) | **G1**: Full Playable Mirror Spire v2 Gaming App, Rapid Reply, Chrono Calendar & Contacts Hub | `Next` (#1) |
| `2/4` | [`#32`](https://github.com/Colorado-Startups/assistwen/issues/32) | **G2**: Live Google/M365/Apple Sync Loops & `$0` Cloudflare Edge `AssistwenSpire` DO | `Next` (#2) |
| `3/4` | [`#33`](https://github.com/Colorado-Startups/assistwen/issues/33) | **G3**: Colorado Startups Pretend-Customer Dogfood Deployment & Playtest | `Next` (#3) |
| `4/4` | [`#35`](https://github.com/Colorado-Startups/assistwen/issues/35) | **Q1**: Repo Quality Read Token, Claudius Deny Settings, Code Map & Complexity Split | `Next` (#4) |

```mermaid
flowchart LR
  DONE["Shipped Baseline (v1.1.0)<br/>M1-M9 Engine · Worker · HUD · 8-Client CLI"] --> G1["1/4 G1 (#31): Full Mirror Spire v2<br/>Rapid Reply · Chrono Calendar · Contacts Hub"]
  G1 --> G2["2/4 G2 (#32): Live Sync Loops<br/>Google · M365 · Apple <-> $0 Edge DO"]
  G2 --> G3["3/4 G3 (#33): Colorado Startups<br/>Pretend-Customer Dogfood Run"]
  G3 --> Q1["4/4 Q1 (#35): Repo Quality & Code Hygiene"]
  G3 -. "Pairs With" .-> STORE["assistwen-pro (#22 to #24)<br/>Tauri 2 Store App & Store Launch"]
```

## Shipped Baseline vs Next-Session Expansion

| Layer | Shipped at `v1.1.0` | Next Session Expands | Reference |
|---|---|---|---|
| **Game Model & HUD** | `src/game/assistwen-model.ts` + `game/public/` static sunlit demo (`<15 KB` JS) | Full playable turn loop, live card resolution, coach-assisted rapid replies, subtle WCAG-safe audio/motion | [`#31`](https://github.com/Colorado-Startups/assistwen/issues/31) |
| **Contacts Hub** | Sender priority scoring in `src/classify/sender.ts` | Dedicated `contacts` schema + interactive VIP relationship cards + People/Graph/CardDAV sync | [`#31`](https://github.com/Colorado-Startups/assistwen/issues/31) |
| **Chrono Calendar** | `src/calendar/chrono.ts` + 3-chip planner preview | Drag/click spatial time-blocking under 70% cap + automatic 15m focus buffers | [`#31`](https://github.com/Colorado-Startups/assistwen/issues/31) |
| **Drive Scrolls** | `src/attachments/scrolls.ts` leak guard + upload chunk planner | Interactive Drive/OneDrive/iCloud attachment drawer + external-recipient confirmation banner | [`#31`](https://github.com/Colorado-Startups/assistwen/issues/31) |
| **Sync & `$0` Edge DO** | Portable `Sql` seam + unit-tested adapters & Worker `/mcp` | Continuous delta sync daemon pushing plain-text headers/events/contacts into `AssistwenSpire` DO via `/link` | [`#32`](https://github.com/Colorado-Startups/assistwen/issues/32) |
| **Dogfood Validation** | Unit tests using `@example.com` fixtures only | Colorado Startups pretend-customer `$0` Cloudflare deployment + 8-client `/mcp` walkthrough | [`#33`](https://github.com/Colorado-Startups/assistwen/issues/33) |

## Milestone Goals (`G1` to `G3`)

### G1: Full Playable Mirror Spire v2 & Contacts Hub (`#31`)

1. Convert `game/public/app.js` and `src/game/assistwen-model.ts` from a read-only HUD showcase into a full playable executive assistant game where card plays trigger real local actions behind the **Wax Seal** + 10s Recall gate.
2. Add one-click rapid reply presets powered by [`coaches/email-responder.md`](../../coaches/email-responder.md) and [`coaches/legal-strategist.md`](../../coaches/legal-strategist.md).
3. Upgrade **Chrono-Grid** (`game/public/chrono.js`) with drag/click focus charter scheduling, 15-minute buffer insertion, and live 70% daily load protection.
4. Build the **Contacts Hub** view (plain-text VIP directory, response SLA hints, recent thread count, and organization/domain grouping) synced from Google People, Microsoft Graph Contacts, and Apple CardDAV.
5. Keep startup JS (`game/public/app.js` + `chrono.js`) strictly below `15,360 B`, enforce `#FFFFFF` sunlit light mode with `#001970` primary navy ink, and preserve always-visible `Pause motion` + `Hide Game HUD` controls.

### G2: Live Workspace Sync & `$0` Cloudflare Edge Loop (`#32`)

1. Connect `bin/assistwen-sync.ts` and `src/providers/` to live incremental sync timers for Google Workspace (PKCE `S256`), Microsoft 365 (Graph `/delta`), and Apple iCloud (IMAP + CalDAV + CardDAV).
2. Stream compact plain-text state updates over `/link` Hibernating WebSocket into the user's `$0` `AssistwenSpire` Durable Object with zero monthly Cloudflare billing.
3. Verify end-to-end OAuth 2.1 DCR + Streamable HTTP `/mcp` calls from the allowed AI desktop apps (`Antigravity`, `Gemini`, `OpenCode`, `Devin`, `Goose`, `Zed`, `Claude`, `Copilot/M365`) with read-and-propose safety intact.

### G3: Colorado Startups Pretend-Customer Dogfood Blueprint (`#33`)

```mermaid
sequenceDiagram
  actor Owner as Colorado Startups Dogfood User
  participant CLI as Local Assistwen Engine + Keychain
  participant Edge as Buyer $0 Cloudflare AssistwenSpire DO
  participant AI as Allowed AI Desktop Apps (/mcp)
  participant WS as Google / M365 / iCloud

  Owner->>Edge: 1. Deploy 1 Worker + 1 SQLite DO ($0 Free Tier)
  Owner->>CLI: 2. Configure ~/.assistwen/config.json locally (never in git)
  CLI->>WS: 3. Sync inbox, calendar, contacts, recent Drive manifests
  CLI->>Edge: 4. Stream plain-text index over /link HMAC WebSocket
  Owner->>AI: 5. Connect via tools/connect-ai.mjs + OAuth 2.1 PKCE
  AI-->>Owner: 6. Propose replies, 3-chip slots, and Scroll attachments
  Owner->>WS: 7. Clear hand behind Wax Seal + 10s Recall & log UX fixes
```

| Dogfood Guardrail | Rule | Enforced By |
|---|---|---|
| Zero personal data in git | Keep real customer addresses (`@*.example.{com,net,org}` fixtures only in repo), tokens, and Keychain data in local `~/.assistwen/` only | `test/privacy.test.ts` |
| Zero autonomous writes | Every send, calendar invite, and unsubscribe waits for owner Wax Seal click + 10s Recall | `test/privacy.test.ts` + `worker/test/worker.test.mjs` |
| `$0` Free Tier cap | Single Worker + single SQLite Durable Object with WebSocket Hibernation (`<= 5ms` CPU per request) | `worker/wrangler.example.jsonc` |
| Companion desktop dogfooding | Mirror every workflow in [`Colorado-Startups/assistwen-pro`](https://github.com/Colorado-Startups/assistwen-pro) (`#23`) | [Board #14](https://github.com/orgs/Colorado-Startups/projects/14) & [Board #15](https://github.com/orgs/Colorado-Startups/projects/15) |

## Verification Matrix for Next Build Session

| Check | Command | Threshold |
|---|---|---|
| TypeScript check | `npm run typecheck` | `0` errors |
| Engine + Privacy + HUD tests | `npm test` | `100%` pass (`test/privacy.test.ts`, `test/hud.test.ts` `< 15,360 B`) |
| Worker Edge + `/mcp` tests | `node --test worker/test/worker.test.mjs` | `100%` pass |
| Dash hygiene | `python3 -I tools/check_dashes.py` | `0` em dashes or spaced en dashes |
