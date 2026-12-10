# Threat Model (`Mailadriel`)

```mermaid
flowchart LR
  IN["Untrusted Mail & Calendar Payloads"] --> PARSE["Plain-Text + Header Parser<br/>(Zero HTML · Zero Blobs)"]
  PARSE --> STORE["SQLite + FTS5 Store<br/>(chmod 0600 · No DELETE path)"]
  STORE --> MCP["Read + Propose MCP<br/>(Zero Send/Delete/Cal Write)"]
  MCP --> SEAL["Owner Click + 10s Recall<br/>(assertSendable + Leak Check)"]
  SEAL --> OUT["Apple Mail / Workspace REST"]
```

| Asset | Boundary | Threat | Mitigation |
|---|---|---|---|
| **SQLite Index** | `src/store/` | Stored XSS, database bloat, or silent deletion | Plain text + headers + filename manifests only; `0600` file mode; zero `DELETE FROM messages` (`test/privacy.test.ts`) |
| **AppleScript Bridge** | `src/compose/applescript.ts` | Subject/body shell or AppleScript injection | `asLiteral()` escapes backslashes, quotes, and newlines; `replyViaMail()` enforces `assertSendable()`; blocked in Store builds |
| **Identity Config** | `src/identity.ts` | Sending as protected login or lookalike address | `assertSendable()` and `assertForwardTarget()` block protected logins and blocked addresses |
| **Unsubscribe Gate** | `src/classify/unsubscribe.ts` | Phishing unsubscribe links or confirmation beacons | Requires pass/forwarded auth + organizational domain match + RFC 8058 POST or mailto (`neverUnsubscribe` / `spamFlagged` overrides) |
| **MCP Boundary** | `src/mcp/server.ts` | Prompt injection inside email forcing outbound send/delete | Only read and draft-save/propose tools exist; `test/privacy.test.ts` fails on mutation tool registrations |
| **Keychain Secrets** | `src/sync/keychain.ts` | Password leaks to config or logs | Read-only `security find-generic-password` lookup; zero secret storage in repo or SQLite |
