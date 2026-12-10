---
name: mailadriel-calendar
description: Schedule open Chrono Calendar slots under the 70% daily load cap and attach ranked Drive Scrolls safely with external-domain leak warnings.
---

# Mailadriel Chrono Calendar and Drive Scrolls

```mermaid
flowchart LR
  W[Calendar Window] --> L{Load >= 70%?}
  L -->|Alert| B[Suggest Tomorrow Open Slots]
  L -->|Open| C[Pick 3 Slot Chips -> propose_calendar_event]
  D[suggest_scrolls] --> X{External @domain?}
  X -->|Warn| W2[Flag External Leak in Wax Seal]
```

| Workflow | Tool | Output |
|---|---|---|
| Free slots + invite | `propose_calendar_event` | 3 open UTC slots avoiding FocusBlocks and >= 70% cap |
| Attach Drive file | `suggest_scrolls` | Ranked Google Drive, OneDrive, iCloud, Local manifests + leak check |
| Final gate | `approval_queue` | Owner confirms SHA-256 plain-text Wax Seal before creation |
