# Workspace Connectors

```mermaid
flowchart LR
  D["Mailadriel Engine / App"] -->|PKCE S256| G["Google Workspace<br/>Gmail REST · Calendar v3 · Drive"]
  D -->|PKCE S256| M["Microsoft 365<br/>Graph /delta · Cal · OneDrive"]
  D -->|App Password| A["Apple iCloud / Business<br/>IMAP · CalDAV · NSSharing/.eml"]
```

| Suite | Auth Method | Mail & Calendar | Attachments / Scrolls |
|---|---|---|---|
| **Google Workspace** | Portable PKCE `S256` (local-first / BYO Internal client avoids CASA fee) | Gmail REST + Calendar v3 `freeBusy` & events | Drive recent metadata compass + stream on Wax Seal |
| **Microsoft 365** | Portable PKCE `S256` (`Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, `Files.Read`) | Graph `/delta` incremental mail & calendar sync | `<= 3 MB` inline; `> 3 MB` uses `createUploadSession` |
| **Apple iCloud** | 2FA App-Specific Password in OS Keyring | IMAP (`imapflow`) + CalDAV (`caldav.icloud.com`) | OSS macOS `osascript` or Store `NSSharingService` / `.eml` |
