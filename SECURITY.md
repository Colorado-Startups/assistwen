# Security

```mermaid
flowchart LR
  KEY["OS Keychain<br/>(Read-Only Lookup)"] --> ENG["Assistwen Engine<br/>Plain-Text Index · Zero Delete"]
  ENG --> SEAL["Wax Seal Click + 10s Recall"]
  SEAL --> MAIL["Apple Mail Drafts / Provider REST"]
```

## Reporting a Vulnerability

Open a GitHub Security Advisory on `Colorado-Startups/assistwen` for any security issue in the codebase. Do not post secrets or exploit details in public issues.

## What Assistwen Protects

| Control | Implementation |
|---|---|
| Credentials stay in macOS Keychain | Read-only lookup in `src/sync/keychain.ts`; users create Keychain items themselves |
| Edge secret-field deny gate | `SECRET_CONFIG_KEYS` in `worker/src/do.ts` rejects secret keys in `/link/configure` so tokens stay in Worker Env bindings only |
| No SMTP and no direct sending | Apple Mail opens reply drafts behind the owner's click (`src/compose/applescript.ts`) |
| No destructive mail deletion | Append-only `actions` table; no `DELETE FROM messages` path in `src/store/` |
| Login identity protection | `assertSendable()` and `assertForwardTarget()` in `src/identity.ts` |
| Two-part unsubscribe gate | Authentication check plus organizational domain match in `src/classify/unsubscribe.ts` |
| Plain text only | `src/store/schema.sql` omits HTML bodies and raw attachment bytes |
