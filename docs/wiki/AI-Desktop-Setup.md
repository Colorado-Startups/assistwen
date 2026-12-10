# AI Desktop Setup (8 Allowed Clients)

```mermaid
flowchart LR
  U["Owner"] --> OSS["OSS CLI: tools/connect-ai.mjs<br/>Atomic 0600 + .bak + Symlink Refusal"]
  U --> PRO["Store App: NSSavePanel ZIP<br/>+ Remote /mcp URL + goose://"]
  OSS --> CLIENTS["8 Allowed AI Desktop Apps"]
  PRO --> CLIENTS
```

| Client ID | App Name | OSS Local Config Target | Store App Mode |
|---|---|---|---|
| `antigravity` | **Antigravity** | `~/.gemini/config/mcp_config.json` | Remote `/mcp` URL + ZIP |
| `gemini` | **Gemini Desktop / Enterprise** | `~/.gemini/settings.json` | Remote `/mcp` URL + ZIP |
| `opencode` | **OpenCode Desktop** | `~/.config/opencode/opencode.json` | Remote `/mcp` URL + ZIP |
| `devin` | **Devin Desktop** | `~/.config/devin/mcp_config.json` | Remote `/mcp` URL + ZIP |
| `goose` | **Goose Desktop** | `~/.config/goose/config.yaml` | `goose://` link + ZIP |
| `zed` | **Zed Desktop** | `~/.config/zed/settings.json` | JSONC ZIP |
| `claude` | **Claude Desktop** | `claude_desktop_config.json` | Custom connector + ZIP |
| `copilot` | **Copilot & M365 Copilot** | `.vscode/mcp.json` / `~/.copilot/mcp-config.json` | ZIP + federated tenant guide |

- Policy rejects `openai`, `chatgpt`, `grok`, `xai`, and `.cn` endpoints in tests and CLI validation.
