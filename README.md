# Mailhub

Open-source local cross-account email triage. Indexes IMAP mailboxes into one searchable SQLite store, connects your AI over MCP to research sender history and draft replies, and opens drafts in Apple Mail so you send with your own click. Apache-2.0.

```mermaid
flowchart LR
  M[Incoming Mail] --> S[SQLite + FTS5 Index]
  S --> MCP[Mailhub MCP Server]
  MCP --> AI[Your AI + Coach Prompts]
  AI --> D[Draft Saved]
  D --> AM[Apple Mail Reply]
  AM --> C{Your Click}
```

## Tripartite Architecture

| Repo | Visibility | Role | Holds |
|---|---|---|---|
| `Colorado-Startups/mailhub` (this repo) | Public (Apache-2.0) | Base open-source product | Config-driven sync, FTS5 store, classifier, unsubscribe gate, Apple Mail bridge, MCP server, default coaches |
| `Colorado-Startups/mailhub-pro` | Private | Paid macOS installer | Signed `Mailhub Pro.pkg` build, guided setup, terms, sales |
| Personal overlay repo (for example `Soul-Craft/mail`) | Private | Owner configuration & data | Personal address guards, private ledger docs, custom coach overrides |

## Design Principles

| Rule | Why |
|---|---|
| **Apple Mail sends, not SMTP** | `Mail.app` `reply` preserves `In-Reply-To` and `References`; Mailhub never stores sending credentials |
| **Headers + plain text only** | Keeps `data/mail.db` compact and omits HTML payloads and attachment bytes |
| **No destructive MCP tools** | MCP tools are read-or-prepare only; `send`, `unsubscribe`, `archive`, and `delete` never execute over MCP |
| **Aligned unsubscribe gate** | Tier A/B automation requires authentication pass (or forwarded missing header) plus organizational domain match |
| **Identity role separation** | `assertSendable()` and `assertForwardTarget()` block exposing a protected login address as `From` or forwarding target |

## Setup

1. Requires macOS and Node 22 or newer (`node:sqlite` built in, no native compilation step).
2. Copy `config.example.json` to `~/.mailhub/config.json` (or set `MAILHUB_CONFIG`) and add your own account addresses and mailboxes.
3. Store read-only IMAP app passwords directly in the macOS Keychain via Terminal (`security add-generic-password -a <login> -s <service> -w`). Mailhub reads Keychain items and never writes secrets.
4. Run `npm ci`, `npm run sync`, and `npm run mcp`.
