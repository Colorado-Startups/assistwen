# Assistwen Plugin

Portable skill bundle for any of the 13+ AI Desktop Apps connected over Assistwen Streamable HTTP `/mcp` (`OAuth 2.1 DCR + PKCE S256`).

```mermaid
flowchart LR
  AI["13+ AI Desktop Apps"] -->|"OAuth 2.1 /mcp"| MCP["Assistwen Read + Propose Tools"]
  MCP --> S0["Unified SKILL.md (agentskills.io)"]
  MCP --> S1["assistwen-triage SKILL"]
  MCP --> S2["assistwen-calendar SKILL"]
  S1 & S2 -->|"Owner Click Required"| WS["Wax Seal + 10s Recall"]
```

| File | Purpose |
|---|---|
| `plugin.json` | Plugin manifest and read+propose `/mcp` contract |
| `SKILL.md` | Unified `agentskills.io` skill covering all 12 `/mcp` tools, `annotations`, and Wax Seal safety |
| `skills/assistwen-triage/SKILL.md` | 5-card Intent Hand Inbox Zero, contact priority, and `propose_reply` Wax Seal workflow |
| `skills/assistwen-calendar/SKILL.md` | Read-only slot/load discovery (`suggest_calendar_slots`), selected-slot staging (`propose_calendar_slots`), and Drive Scroll (`suggest_scrolls`) leak checks |
