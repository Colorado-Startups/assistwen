# Release Handoff and Troubleshooting

## Reviewed Evidence (2026-12-16)

| Evidence | Proven scope | Not proven |
|---|---|---|
| [QA #43](https://github.com/Colorado-Startups/assistwen/issues/43), PRs #51, #53, #54 | Recorded startup JS `13,755 B`; Accessibility `100`, SEO `100`, Agentic Browsing `100`, Best Practices `96/100`; `113/113` core and `6/6` Worker tests | Current measurements or an across-the-board Lighthouse `100` |
| [Dogfood #33](https://github.com/Colorado-Startups/assistwen/issues/33) | Recorded live Worker/DO deployment checks, OAuth metadata, cron and zero local SQLite | Full mailbox, AI-client and complete-playtest acceptance |
| [Release #55](https://github.com/Colorado-Startups/assistwen/issues/55) | GitHub `v2.0.0` release exists; historical tarball measurement `62` files / `114.9 kB` | npm publication or official directory submissions |
| [Metadata defect #66](https://github.com/Colorado-Startups/assistwen/issues/66) | Tag `v2.0.0` and audited `main` originally contained package/registry and `desktop-linux/src-tauri/Cargo.toml` `1.1.0`; `#66` and `#75` were closed forward at `2.0.1` in [PR #136](https://github.com/Colorado-Startups/assistwen/pull/136) (`7b453bd`, `v2.0.0` tag untouched, root `src/` included in npm tarball); public npm lookup returned `E404` on 2026-12-16 | Public npm publication and clean registry install proof |

## Canonical Next Work ([Board #14](https://github.com/orgs/Colorado-Startups/projects/14))

| Order | Mini-plan / Issue | Status / Gate and completion evidence |
|---:|---|---|
| 1 | Character Kit `^1.9.0` runtime and Worker upgrade ([PR #127](https://github.com/Colorado-Startups/assistwen/pull/127), [PR #131](https://github.com/Colorado-Startups/assistwen/pull/131)) | `Done` (`4f8b12e`). Adopts `createAuthGate`, `escapeHtml`, and `jsonResponse` from `@colorado-startups/character-kit` `^1.9.0` |
| 2 | Hosted Mirror Spire HUD owner-session auth ([PR #134](https://github.com/Colorado-Startups/assistwen/pull/134), closing `#86`) | `Done` (`2446066`). DO-backed `HttpOnly; SameSite=Strict; Secure` cookie session + `x-assistwen-csrf`, fail-closed HUD, Chrome DevTools `1280x800` and `390x844` verified |
| 3 | Publish a version-consistent Assistwen npm artifact ([Board #14 Order 3](https://github.com/orgs/Colorado-Startups/projects/14?pane=issue&itemId=344606732)) | `Next` (owner-gated). `#66` and `#75` closed forward at `2.0.1` (`7b453bd`); awaits explicit owner npm authentication, approval, and clean-install proof |
| 4 | Verify live Assistwen Worker sync, OAuth scopes, provider adapters, and Buyer Vault ([Board #14 Order 4](https://github.com/orgs/Colorado-Startups/projects/14?pane=issue&itemId=344606832)) | `Next`. `0` open P1 defects on `main`; requires authorized workspace, live pairing, and sanitized evidence (remaining P2 defects `#77`, `#79`) |
| 5 | Verify real AI desktop client MCP pairing | `Next`. Real pairing across Antigravity, Gemini, OpenCode, and Claude (`#87` Goose YAML comment erasure) |
| 6 | Timed Mirror Spire HUD playtest and accessibility acceptance | `Next`. Unblocked by Order 2 (`#86` closed) and `#84` Recall Undo (PR `#135`) |
| 7 | Migrate `desktop-linux` shell onto `tauri-plugin-character-kit` | `Next`. Replace `1,839L` Rust shell boilerplate after Order 1 (`Done`) |
| 8 | Modularize `worker/src/do.ts` | `Next`. Split `1,616L` Durable Object into cohesive edge modules |
| 9 | Submit verified Assistwen MCP manifests to official directories ([Board #14 Order 9](https://github.com/orgs/Colorado-Startups/projects/14?pane=issue&itemId=344606780)) | `Next`. Validated manifest, authorized submissions, and per-directory submitted/review/live state |
| 10 | Measure Assistwen Quality baseline ([Board #14 Order 10](https://github.com/orgs/Colorado-Startups/projects/14?pane=issue&itemId=344606873)) | `Next`. Attributable current metrics and canonical follow-ups for every unmet historical obligation |

Open defects are ordered by severity in [GitHub Issues](https://github.com/Colorado-Startups/assistwen/issues).

## Implementation Evidence

| Surface | Historical evidence and retained constraints |
|---|---|
| Engine and CLI | Compiled `dist/` bins, TypeScript, privacy/dash tests; verify final tarball rather than only checkout commands |
| OAuth and MCP | PKCE S256, browser authorization redirect, read/propose-only tools and fail-closed owner guard. Generated configurations are not proof of every client pairing |
| Buyer Vault | `templates/buyer-vault/`, setup CLI and non-force-push lock-update PRs (PR `#122`); preserve customer edits, retained bump branches, and credential boundaries |
| HUD | Lazy Chrono, Contacts, Style and Scrolls arenas; keep startup under `15,360 B`, plain-text rendering and accessibility controls |
| Archive/dedupe | [PR #53](https://github.com/Colorado-Startups/assistwen/pull/53) records idempotent archive lifecycle and cross-account hand deduplication |
| Shared Character Kit | [PR #63](https://github.com/Colorado-Startups/assistwen/pull/63), [PR #64](https://github.com/Colorado-Startups/assistwen/pull/64), [PR #127](https://github.com/Colorado-Startups/assistwen/pull/127), [PR #131](https://github.com/Colorado-Startups/assistwen/pull/131): upgraded to `@colorado-startups/character-kit` `^1.9.0`, adopting `createAuthGate`, `escapeHtml`, and `jsonResponse` in the Worker alongside `/pack` and shared MCP protocol constants |
| P0 Bug Backlog (2026-12-25) | PRs `#100`-`#104` (`#89`, `#74`, `#94`, `#68`, `#82`) and PRs `#119`-`#122` (`#95`, `#107`, `#106`, `#76`) closed all P0 bugs (`0` open P0 issues on `main`); PR `#101` startup JS `13,706 B` (`<= 15,360 B`; historical QA `#43` recorded `13,755 B`); tracked root `.npmrc` (`ignore-scripts=true`, PR `#119`) requires running `npm run build` before `npm pack` or `npm publish` |
| P1 Security & Reliability (2026-12-25) | PR `#124` closing `#108`, `#109`, and `#110`: exact normalized JSON-array recipient matching, `clampFiniteInt` across all 6 MCP `limit`/`durationMinutes` sites plus finite-limit guard in `listEligibleHandRows`, `readJsonObject` on `/link/{sync,publish,decide}`, and approval payload validation (64-hex `digestSha256`) on `/link/publish` |
| P1 Burn-Down & Board #14 Orders 1-2 (2026-12-30) | PRs `#130`-`#136` closed all `12/12` remaining P1 defects (`#66`, `#69`, `#75`, `#78`, `#80`, `#81`, `#83`, `#84`, `#86`, `#111`, `#112`, `#113`) and completed Board `#14` Orders 1 (`^1.9.0` Worker helpers, PR `#131`) and 2 (`/api/session` HttpOnly/CSRF auth + fail-closed HUD, PR `#134`, `13,790 B` startup JS `<= 13,800 B` v2 target). Forward release version aligned to `2.0.1` (`7b453bd`, PR `#136`, `v2.0.0` tag untouched). `15` open bounded bugs remain (`0` P0, `0` P1, `10` P2, `5` P3) |
| Issue Backlog Audit (2026-12-25) | Historical audit of `ec086a9` recorded `27` open bounded bugs (`12` P1, `10` P2, `5` P3); superseded on `2026-12-30` by `15` open (`0` P0, `0` P1, `10` P2, `5` P3) after PRs `#130`-`#136` |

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
| Live GitHub Wiki lags behind `docs/*.md` | Wiki remote updates are pushed separately from `main` PRs | Sync `docs/*.md` updates to `https://github.com/Colorado-Startups/assistwen.wiki.git` after merging docs PRs (live `hasWikiEnabled: true`) |

No publication, directory submission, or customer-data access is authorized by documentation consolidation. Preserve read/propose-only MCP, Wax Seal, 10-second Recall, and privacy boundaries.
