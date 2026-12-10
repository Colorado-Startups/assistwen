# Architecture

```mermaid
flowchart LR
  subgraph OSS["Colorado-Startups/mailadriel (Apache-2.0)"]
    S["src/store/ (Portable Sql + FTS5)"]
    P["src/providers/ (Google · M365 · Apple)"]
    C["src/calendar/ & src/attachments/"]
    G["src/game/ (Mirror Spire v2)"]
    W["worker/ ($0 DO + /mcp)"]
    H["game/public/ (Sunlit HUD <15 KB)"]
  end
  subgraph PRO["Colorado-Startups/mailadriel-pro ($99 Stores)"]
    T["Tauri 2 Mac + Windows App"]
    Q["5-Quest Setup + Wax Seal Window"]
  end
  OSS --> PRO
```

| Layer | Design Rule | Verified By |
|---|---|---|
| **Portable SQL** | Single `Sql` seam runs on `node:sqlite` locally and Durable Object SQLite on edge | `test/store.test.ts` |
| **Plain-Text Only** | SQLite omits HTML bodies and raw attachment bytes (`attachment_names` manifests only) | `test/privacy.test.ts` |
| **No Silent Deletes** | Append-only `actions` audit log; zero `DELETE FROM messages` paths | `test/privacy.test.ts` |
| **Zero Direct Send** | MCP registers read-and-propose tools only; every send waits for owner click + 10s Recall | `test/privacy.test.ts` |
