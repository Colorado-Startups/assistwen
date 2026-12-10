---
name: mailadriel-triage
description: Work the 5-card Mirror Spire Intent Hand for fast Inbox Zero, important replies, and Wax Seal Digest proposals without autonomous send or delete.
---

# Mailadriel Inbox Zero Triage

```mermaid
flowchart LR
  H[5-Card Hand] --> P{Important Reply?}
  P -->|Yes| R[propose_reply -> Wax Seal]
  P -->|No| S[Archive / Cull Proposal]
  R --> U[10s Recall Undo]
  U --> Q[Quiet Spire Summary]
```

| Step | Tool | Guardrail |
|---|---|---|
| Read hand | `search_mail`, `thread_context` | Plain-text snippets only, zero raw HTML |
| Stage reply | `propose_reply` | Enters `approval_queue` as `pending`, zero auto-send |
| Newsletter storm | `propose_unsubscribe` | Verified List-Unsubscribe host alignment only |
| Check progress | `spire_status` | End with Quiet Spire report after 5 cards |
