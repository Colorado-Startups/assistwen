# Security

## Reporting a Vulnerability

Open a GitHub Security Advisory on `Colorado-Startups/mailadriel` for any security issue in the codebase. Do not post secrets or exploit details in public issues.

## What Mailadriel Protects

| Control | Implementation |
|---|---|
| Credentials stay in macOS Keychain | Read-only lookup in `src/sync/keychain.ts`; users create Keychain items themselves |
| No SMTP and no direct sending | Apple Mail opens reply drafts behind the owner's click (`src/compose/applescript.ts`) |
| No destructive mail deletion | Append-only `actions` table; no `DELETE FROM messages` path in `src/store/` |
| Login identity protection | `assertSendable()` and `assertForwardTarget()` in `src/identity.ts` |
| Two-part unsubscribe gate | Authentication check plus organizational domain match in `src/classify/unsubscribe.ts` |
| Plain text only | `src/store/schema.sql` omits HTML bodies and raw attachment bytes |
