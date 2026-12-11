---
name: assistwen-triage
description: Work the 5-card Mirror Spire Intent Hand for fast Inbox Zero, important replies, and Wax Seal Digest proposals without autonomous send or delete.
---

# Assistwen Inbox Zero & Executive Triage

```mermaid
flowchart LR
  H[list_hand / search_messages] --> T[get_thread + sender_history]
  T -->|Reply Needed| R[propose_reply -> Wax Seal Queue]
  T -->|Summary| S[spire_status / list_approvals]
  R --> U[10s Recall Undo]
```

| Step | Registered `/mcp` Tool | Guardrail |
|---|---|---|
| Read hand | `list_hand`, `search_messages`, `get_thread`, `sender_history` | Plain-text snippets only, zero raw HTML |
| Stage reply | `propose_reply` | Enters `approval_queue` as `pending`, zero auto-send |
| Check progress | `spire_status`, `list_approvals` | End with Quiet Spire report after 5 cards |
