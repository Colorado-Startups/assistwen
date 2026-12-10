# Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `test/privacy.test.ts` fails on email regex | Tracked file holds an email outside `@*.example.{com,net,org}` | Replace with `@example.com` or `@example.org` fixture |
| `check_dashes.py` exits `1` | Em dash (`U+2014`) or spaced en dash (`U+2013`) in docs or code | Replace with commas, colons, or parentheses |
| Apple iCloud auth rejected | Using regular Apple ID password instead of 2FA App-Specific Password | Generate App-Specific Password at `appleid.apple.com` and store in OS Keyring |
| Google OAuth asks for CASA audit | Shared remote server requesting Gmail restricted scopes | Keep sync local-first on device or use BYO Google Workspace Internal client |
| Microsoft `AADSTS90094` admin consent | Multi-tenant Entra app missing MPN publisher verification | Complete Microsoft Partner Center MPN verification or grant tenant admin consent |
| Wiki git remote returns 404 | GitHub requires clicking **Create the first page** once in Repo Wiki UI | Initialize once in GitHub UI, then push `docs/wiki/*.md` to `*.wiki.git` |
