# AI Desktop Setup (13+ Supported Surfaces)

```mermaid
flowchart LR
  U["Owner"] --> OSS["OSS CLI: tools/connect-ai.ts<br/>Atomic 0600 + .bak + Symlink Refusal"]
  U --> PRO["Store App: NSSavePanel ZIP<br/>+ Remote /mcp URL + goose://"]
  OSS --> CLIENTS["13+ AI Desktop Apps"]
  PRO --> CLIENTS
```

| Client ID | App Name | OSS Local Config Target | Store App Mode |
|---|---|---|---|
| `antigravity` | **Antigravity** | `~/.gemini/config/mcp_config.json` | Remote `/mcp` URL + ZIP |
| `gemini` | **Gemini Desktop / Enterprise** | `~/.gemini/settings.json` | Remote `/mcp` URL + ZIP |
| `claude` | **Claude Desktop** | `claude_desktop_config.json` | Custom connector + ZIP |
| `chatgpt` | **ChatGPT / Codex Host** | `~/.codex/config.toml` | Hosted Developer Mode `/mcp` URL + OAuth 2.1 |
| `codex` | **Codex CLI / Desktop** | `~/.codex/config.toml` | Remote `/mcp` URL + TOML |
| `copilot` | **Copilot & M365 Copilot** | `.vscode/mcp.json` / `~/.copilot/mcp-config.json` | ZIP + federated tenant guide |
| `grok` | **Grok Build / Desktop** | `~/.grok/config.toml` | Remote `/mcp` URL + TOML |
| `devin` | **Devin Desktop** | `~/.config/devin/mcp.json` | Remote `/mcp` URL + ZIP |
| `opencode` | **OpenCode Desktop** | `~/.config/opencode/opencode.json` | Remote `/mcp` URL + ZIP |
| `goose` | **Goose Desktop** | `~/.config/goose/config.yaml` | `goose://` link + ZIP |
| `zed` | **Zed Desktop** | `~/.config/zed/settings.json` | JSONC ZIP |
| `lmstudio` | **LM Studio** | `~/.lmstudio/mcp.json` | Remote `/mcp` URL + ZIP |
| `anythingllm` | **AnythingLLM Desktop** | `anythingllm_mcp_servers.json` | Streamable HTTP `/mcp` + ZIP |

- Hosted ChatGPT uses Developer Mode Connectors (paste your Remote `/mcp` URL and complete OAuth 2.1 DCR in browser); local OpenAI Codex and `chatgpt` CLI target `~/.codex/config.toml`, and `grok` targets `~/.grok/config.toml`.
- Endpoint validation requires `https://` and blocks `.cn` sovereignty endpoints, embedded credentials, and private/loopback SSRF hosts.
- Registry manifest lives at `server.json` (`io.github.Colorado-Startups/assistwen`) alongside unified `plugin/SKILL.md`.
