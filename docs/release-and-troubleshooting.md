# Release Handoff and Troubleshooting

## Reviewed Evidence (2026-12-16)

| Evidence | Proven scope | Not proven |
|---|---|---|
| [QA #43](https://github.com/Colorado-Startups/assistwen/issues/43), PRs #51, #53, #54 | Recorded startup JS `13,755 B`; Accessibility `100`, SEO `100`, Agentic Browsing `100`, Best Practices `96/100`; `113/113` core and `6/6` Worker tests | Current measurements or an across-the-board Lighthouse `100` |
| [Dogfood #33](https://github.com/Colorado-Startups/assistwen/issues/33) | Recorded live Worker/DO deployment checks, OAuth metadata, cron and zero local SQLite | Full mailbox, AI-client and complete-playtest acceptance |
| [Release #55](https://github.com/Colorado-Startups/assistwen/issues/55) | GitHub `v2.0.0` release exists; historical tarball measurement `62` files / `114.9 kB` | npm publication or official directory submissions |
| [Metadata defect #66](https://github.com/Colorado-Startups/assistwen/issues/66) | Tag `v2.0.0` and audited `main` contain package/registry version `1.1.0` (and `desktop-linux/src-tauri/Cargo.toml` is `1.1.0`); public npm lookup returned `E404` | A version-consistent published artifact |

## Canonical Next Work ([Board #14](https://github.com/orgs/Colorado-Startups/projects/14))

| Order | Mini-plan / Issue | Gate and completion evidence |
|---:|---|---|
| 1 | [Release metadata defect #66](https://github.com/Colorado-Startups/assistwen/issues/66) | Forward-only correction with regression and installed-tarball proof. Never rewrite the existing tag |
| 2 | [npm publication](https://github.com/orgs/Colorado-Startups/projects/14?pane=issue&itemId=344606732) | Version-correct artifact, explicit owner approval/authentication, public registry and clean-install proof |
| 3 | [Official directories](https://github.com/orgs/Colorado-Startups/projects/14?pane=issue&itemId=344606780) | Validated manifest, authorized submissions and per-directory submitted/review/live state |
| Independent | [Customer-session dogfood](https://github.com/orgs/Colorado-Startups/projects/14?pane=issue&itemId=344606832) | Authorized workspace, real pairing, full playtest and sanitized evidence; defects stay Issues |
| Independent | [Quality measurement](https://github.com/orgs/Colorado-Startups/projects/14?pane=issue&itemId=344606873) | Attributable current metrics and canonical follow-ups for every unmet historical obligation |

Open defects are ordered by severity in [GitHub Issues](https://github.com/Colorado-Startups/assistwen/issues).

## Implementation Evidence

| Surface | Historical evidence and retained constraints |
|---|---|
| Engine and CLI | Compiled `dist/` bins, TypeScript, privacy/dash tests; verify final tarball rather than only checkout commands |
| OAuth and MCP | PKCE S256, browser authorization redirect, read/propose-only tools and fail-closed owner guard. Generated configurations are not proof of every client pairing |
| Buyer Vault | `templates/buyer-vault/`, setup CLI and non-force-push lock-update PRs (PR `#122`); preserve customer edits, retained bump branches, and credential boundaries |
| HUD | Lazy Chrono, Contacts, Style and Scrolls arenas; keep startup under `15,360 B`, plain-text rendering and accessibility controls |
| Archive/dedupe | [PR #53](https://github.com/Colorado-Startups/assistwen/pull/53) records idempotent archive lifecycle and cross-account hand deduplication |
| Shared Character Kit | [PR #63](https://github.com/Colorado-Startups/assistwen/pull/63), [PR #64](https://github.com/Colorado-Startups/assistwen/pull/64): kit `v1.1.8` Worker/pack helpers and shared MCP protocol constants |
| P0 Bug Backlog (2026-12-25) | PRs `#100`-`#104` (`#89`, `#74`, `#94`, `#68`, `#82`) and PRs `#119`-`#122` (`#95`, `#107`, `#106`, `#76`) closed all P0 bugs (`0` open P0 issues on `main`); PR `#101` startup JS `13,706 B` (`<= 15,360 B`; historical QA `#43` recorded `13,755 B`); tracked root `.npmrc` (`ignore-scripts=true`, PR `#119`) requires running `npm run build` before `npm pack` or `npm publish` |
| P1 Security & Reliability (2026-12-25) | PR `#124` closing `#108`, `#109`, and `#110`: exact normalized JSON-array recipient matching, `clampFiniteInt` across all 6 MCP `limit`/`durationMinutes` sites plus finite-limit guard in `listEligibleHandRows`, `readJsonObject` on `/link/{sync,publish,decide}`, and approval payload validation (64-hex `digestSha256`) on `/link/publish` |
| Issue Backlog Audit (2026-12-25) | Audited `ec086a9` across engine, Worker, HUD, and Linux shell; `27` open bounded bugs remain after P0 and P1 security closeout (`12` P1, `10` P2, `5` P3), HUD Recall Undo stays consolidated in `#84`, and Board `#14` holds mini-plans |

## Troubleshooting

```mermaid
flowchart LR
  SYM["Symptom Detected"] --> GATE{"Gate Type"}
  GATE -->|"Privacy / Dash"| LOC["Run privacy.test.ts + check-dashes.ts"]
  GATE -->|"Workspace Auth"| OAUTH["PKCE S256 / App Password / MPN Check"]
  GATE -->|"Docs / Tracking"| DOC["Update docs/*.md via PR + Board #14 / Issues"]
```

| Symptom | Cause | Fix |
|---|---|---|
| `test/privacy.test.ts` fails on email regex | Tracked file holds an email outside `@*.example.{com,net,org}` | Replace with `@example.com` or `@example.org` fixture |
| `tools/check-dashes.ts` exits `1` | Em dash (`U+2014`) or spaced en dash (`U+2013`) in docs or code | Replace with commas, colons, or parentheses |
| Apple iCloud auth rejected | Using regular Apple ID password instead of 2FA App-Specific Password | Generate App-Specific Password at `appleid.apple.com` and store in OS Keyring |
| Google OAuth asks for CASA audit | Shared remote server requesting Gmail restricted scopes | Keep sync local-first on device or use BYO Google Workspace Internal client |
| Microsoft `AADSTS90094` admin consent | Multi-tenant Entra app missing MPN publisher verification | Complete Microsoft Partner Center MPN verification or grant tenant admin consent |

No publication, directory submission, or customer-data access is authorized by documentation consolidation. Preserve read/propose-only MCP, Wax Seal, 10-second Recall, and privacy boundaries.
