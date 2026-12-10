---
name: mailadriel-calendar
description: Schedule open Chrono Calendar slots under the 70% daily load cap and attach ranked Drive Scrolls safely with external-domain leak warnings.
---

# Mailadriel Chrono Calendar and Drive Scrolls

```mermaid
flowchart LR
  W[Calendar Window] --> P[propose_calendar_slots]
  P --> L{Load >= 70%?}
  L -->|Alert| B[Suggest Tomorrow Open Slots]
  L -->|Open| C[Pick 3 Slot Chips -> approval_queue]
  D[suggest_scrolls] --> X{External @domain?}
  X -->|Warn| W2[Flag External Leak in Wax Seal]
```

| Workflow | Registered `/mcp` Tool | Output |
|---|---|---|
| Free slots + invite | `propose_calendar_slots` | 3 open UTC slots avoiding FocusBlocks and >= 70% cap |
| Attach Drive file | `suggest_scrolls` | Ranked Google Drive, OneDrive, iCloud, Local manifests + leak check |
| Final gate | `list_approvals` | Owner confirms SHA-256 plain-text Wax Seal before creation |
