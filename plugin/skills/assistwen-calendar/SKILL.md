---
name: assistwen-calendar
description: Schedule open Chrono Calendar slots under the 70% daily load cap and attach ranked Drive Scrolls safely with external-domain leak warnings.
---

# Assistwen Chrono Calendar and Drive Scrolls

```mermaid
flowchart LR
  W[Calendar Window] --> S[suggest_calendar_slots]
  S --> L{Load >= 70%?}
  L -->|Alert| B[Review Tomorrow Open Slots]
  B --> U{Owner Choice?}
  L -->|Open| U
  U -->|Selected Slot| P[propose_calendar_slots]
  P --> A[list_approvals]
  D[suggest_scrolls] --> X{External @domain?}
  X -->|Warn| W2[Flag External Leak in Wax Seal]
```

| Workflow | Registered `/mcp` Tool | Output |
|---|---|---|
| Discover slots + load check | `suggest_calendar_slots` | Read-only 3 open UTC slots and >= 70% daily load assessment (zero approval rows) |
| Stage selected invite | `propose_calendar_slots` | Stages only the explicitly selected slot (`selectedSlotStart` or `selectedSlotId`, plus `allowOverCap: true` only on explicit override) into `approval_queue` |
| Attach Drive file | `suggest_scrolls` | Ranked Google Drive, OneDrive, iCloud, Local manifests + leak check |
| Final gate | `list_approvals` | Owner confirms SHA-256 plain-text Wax Seal before creation |
