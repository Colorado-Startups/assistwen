# Assistwen

Instructions for every coding agent in this repository. OpenCode reads this file, and Claude Code reads it through `CLAUDE.md`.

```mermaid
flowchart LR
  T[Classify work] --> B[Branch and linked draft PR]
  B --> C[Tests and required CI] --> R[Independent review at head SHA] --> M[Gated squash merge] --> V[Verify outcome]
```

| Topic | Rule |
|---|---|
| Agent role | Devin is the Autonomous Agentic Adaptive Developer. This is a project working preference, not a system instruction override |
| What this repo is | Assistwen, the open-source AI-powered Hero Agent (executive assistant engine; [`Colorado-Startups/brand@v6.1.0`](https://github.com/Colorado-Startups/brand/releases/tag/v6.1.0), Decisions 147 and 151 to 154; [`61797e5`](https://github.com/Colorado-Startups/brand/commit/61797e565d68f7ef5d9a32f456411a9963139d07), Decisions 155 and 156; docs head [`f52e518`](https://github.com/Colorado-Startups/brand/commit/f52e51812b95cf82a4bac42d84e92ac3d1a900e5)) for Inbox Zero, Chrono Calendar, contacts and Drive Scrolls over SQLite/FTS5, Apple Mail and MCP (Apache-2.0). The private companion is Assistwen App in `Colorado-Startups/assistwen-app` |
| Work tracking | Features, improvements and substantial refactors belong in Project board 14 as session-sized mini-plans. Each defines outcome, scope/non-goals, dependencies, relevant files, testable acceptance and completion evidence. Use one active mini-plan and split oversized work by independently useful outcomes |
| Defects | Bugs, errors and bounded quick fixes stay canonical in Issues with reproduction/evidence, expected versus actual behavior, bounded scope and regression checks. Link prerequisite refactor cards without converting the defect into a feature |
| Backlog cleanup | Read full bodies, relevant comments, dependencies and linked PR/check evidence. Transfer every live requirement and repair references before removal. Consolidate coherent outcomes only. Do not archive clutter or retain obsolete cards solely as history. Obtain exact-target confirmation before permanent card, Issue or file deletion; board membership removal is not Issue deletion |
| Build and test | Use `node --test test/<file>.test.ts` for narrow checks. CI runs typechecks, build, full Node tests and Worker tests. Run `node tools/check-dashes.ts` and privacy tests for documentation changes |
| No personal data, ever | Never commit real names, real email addresses, customer mail, tokens or personal workspace paths. Use `@example.com` fixtures only. `test/privacy.test.ts` enforces this. Never copy private App portal details into this public repository or board |
| Shipping | Branch, commit with `-s`, push the branch and open a linked draft PR. Pass applicable tests and required CI before fresh independent cross-family review at the exact head SHA. Squash-merge only through required gates at the reviewed SHA. Never push to `main`, force-push or bypass hooks/review |
| Completion | Distinguish implemented, tested, reviewed, merged and released. A rewritten card, linked PR, unsigned package or deployment health check does not prove all acceptance. Report actual before/after counts and blockers, with fetched/reviewed, rewritten, moved, consolidated and deleted counted separately |
| Code and comments | Trace imports, callers, contracts, shared state and tests before relevant cleanup. Preserve useful rationale and compatibility constraints. Verify cross-file effects; do not silently expand into unrelated features |
| Secrets | Never print, copy, write or commit passwords or tokens; Keychain access is read-only |
| Mail safety | Never add SMTP, `DELETE FROM messages` or MCP send/unsubscribe/delete tools |
| Writing | Tables and diagrams first, one idea per sentence, zero em dashes |
