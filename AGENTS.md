# Assistwen

Instructions for every coding agent in this repository. OpenCode reads this file, and Claude Code reads it through `CLAUDE.md`.

```mermaid
flowchart LR
  B[Branch] --> P[PR] --> C[CI] --> R[Review at head] --> M[Squash merge]
```

| Topic | Rule |
|---|---|
| What this repo is | Open-source, multi-user local executive assistant engine (Inbox Zero, Chrono Calendar, contacts, Drive Scrolls) over SQLite/FTS5, Apple Mail, and MCP (Apache-2.0) |
| Build and test | `node --test test/<file>.test.ts` for single files locally; CI runs full `tsc --noEmit` and `npm test` |
| No personal data, ever | Never commit real names, real email addresses, customer mail, tokens, or personal workspace paths. Use `@example.com` fixtures only. `test/privacy.test.ts` enforces this |
| Shipping | Branch, commit with `-s`, push the branch, and open a pull request. Never push to `main` |
| Secrets | Never print, copy, write, or commit passwords or tokens; Keychain access is read-only |
| Mail safety | Never add SMTP, `DELETE FROM messages`, or MCP send/unsubscribe/delete tools |
| Writing | Tables and diagrams first, one idea per sentence, zero em dashes |
