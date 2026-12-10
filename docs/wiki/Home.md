# Mailadriel Wiki (`Colorado-Startups/mailadriel`)

Visual guide to **Mailadriel** (`may-LAD-ree-ul`), the open-source gamified Inbox Zero, Calendar Harmony, and Sealed Scroll engine for Google Workspace, Microsoft 365, and Apple iCloud on `$0` Cloudflare Edge.

```mermaid
flowchart LR
  AI["8 Allowed AI Desktop Apps"] -->|"/mcp (OAuth 2.1)"| CF["Buyer's $0 Cloudflare Worker + SQLite DO"]
  CF <-->|"/link HMAC WS"| APP["Mailadriel Engine / Store App"]
  APP -->|"Wax Seal + 10s Recall"| WS["Google · Microsoft 365 · Apple iCloud"]
```

## Wiki Map

| Page | Covers |
|---|---|
| [Architecture](Architecture.md) | Tripartite OSS/Pro/Personal split, SQLite DO seam, read+propose MCP invariants |
| [Mirror Spire Game](Mirror-Spire-Game.md) | 5-Card Intent Hands, Balatro combos, 3-Chip Chrono-Grid, Drive Compass, 6 Ranks |
| [Workspace Connectors](Workspace-Connectors.md) | Google Workspace PKCE, Microsoft 365 Graph delta/`createUploadSession`, Apple iCloud CalDAV |
| [Cloudflare and MCP](Cloudflare-and-MCP.md) | `$0` Free Workers + 1 SQLite Durable Object, WebSocket Hibernation, Streamable HTTP `/mcp` |
| [AI Desktop Setup](AI-Desktop-Setup.md) | Canonical 8 allowed AI Desktop Apps (`connect-ai.mjs` + sandboxed ZIP) |
| [Troubleshooting](Troubleshooting.md) | Dash checks, privacy gate, CASA exemption, sandbox compose, and board/issue flow |
