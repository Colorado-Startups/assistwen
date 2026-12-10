# Cloudflare Edge & Remote MCP

```mermaid
flowchart LR
  AI["AI Desktop Apps"] -->|"POST /mcp (OAuth 2.1 PKCE)"| W["Mailadriel Worker (<= 5ms CPU)"]
  W --- DO[("MailadrielSpire SQLite DO<br/>1 GB Free · FTS5 · Hibernating WS")]
  APP["Desktop App / CLI"] <-->|"WS /link (HMAC)"| DO
```

| Component | Free Tier Choice | Why |
|---|---|---|
| **Worker + SQLite DO** | 1 Worker + `new_sqlite_classes: ["MailadrielSpire"]` | `$0` no-card, native FTS5, compatible with `workers-scripts.admin` PKCE alone |
| **WebSocket Hibernation** | `ctx.acceptWebSocket` + auto `ping`/`pong` | Zero compute duration charge while waiting for Wax Seal approvals |
| **Remote `/mcp`** | Streamable HTTP JSON-RPC 2.0 + OAuth 2.1 | Exposes read + propose tools only; write execution waits for `/link` digest match |
| **No R2 / No D1 Needed** | Stored inside Durable Object SQLite | Avoids paid R2 activation and D1 401 permission barriers for buyers |
