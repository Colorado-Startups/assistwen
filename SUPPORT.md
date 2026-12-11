# Support

```mermaid
flowchart LR
  Q["Question or Idea"] --> DISC["GitHub Discussions"]
  B["Reproducible Bug"] --> ISS["Issues (Zero Real Emails/Tokens)"]
  S["Security Leak"] --> ADV["Private GitHub Security Advisory"]
```

| Channel | Use it for | Link |
|---|---|---|
| **Discussions Q&A** | Setup help, workspace auth, AI client pairing | [Q&A Discussions](https://github.com/Colorado-Startups/assistwen/discussions/categories/q-a) |
| **Discussions Ideas** | Executive assistant mechanics, coach moves, new connectors | [Ideas Discussions](https://github.com/Colorado-Startups/assistwen/discussions/categories/ideas) |
| **Issue Tracker** | Reproducible bugs and quick fixes | [New Issue](https://github.com/Colorado-Startups/assistwen/issues/new/choose) |
| **Private Security** | Vulnerabilities or secret leaks (never file publicly) | [`SECURITY.md`](SECURITY.md) |

## Self-checks before opening an issue

```bash
npm run typecheck
npm test
python3 -I tools/check_dashes.py
```

Never paste real email addresses, IMAP/CalDAV passwords, OAuth tokens, or Keychain exports into any issue or discussion.
