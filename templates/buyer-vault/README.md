# Assistwen Buyer Vault

Private, zero-mail-content configuration repository for your personal Assistwen instance.

```mermaid
flowchart LR
  VAULT["Your Private GitHub Vault<br/>product.lock + rules.json + style.md"] -->|"Config + Voice Rules"| CF["Your $0 Cloudflare Edge<br/>1 Worker + 1 SQLite Durable Object"]
  AI["AI Desktop App<br/>(Antigravity, Gemini, OpenCode, Devin, Goose, Zed, Claude, Copilot)"] -->|"/mcp (OAuth 2.1 PKCE)"| CF
  CF <-->|"/link HMAC WS"| CLI["Local Assistwen CLI / Sync<br/>Wax Seal Approval Required"]
```

## Files in This Vault

| File | Purpose | Zero-Secret Rule |
|---|---|---|
| `product.lock` | Pins upstream `Colorado-Startups/assistwen` SHA and version | Safe to commit |
| `.github/workflows/bump.yml` | Weekly check opening a PR when `product.lock` updates | Uses `GITHUB_TOKEN` only |
| `initiatives.md` | Active goals, VIP expectations, and reply boundaries | No mail bodies or tokens |
| `style.md` | Voice constraints (`<= 3` sentences, zero em dashes, direct closes) | No mail bodies or tokens |
| `rules.json` | Structured `own_addresses`, `vip_domains`, `standing_replies`, `focus_hours` | Replace `@example.*` locally |
| `.gitignore` | Blocks `*.db`, `local/`, `.env*`, and `tokens/` from git | Keeps secrets out of git |

## Safety Rails

- **Zero mail in git:** Mailbox text, attachments, and tokens never enter this repository.
- **Wax Seal gate:** AI clients over `/mcp` can read and propose drafts only; sends wait for your explicit approval.
