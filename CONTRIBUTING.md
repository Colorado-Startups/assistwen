# Contributing to Assistwen

Thank you for contributing to `Colorado-Startups/assistwen`. Every pull request follows the path below under our [Code of Conduct](CODE_OF_CONDUCT.md) and Apache-2.0 license.

```mermaid
flowchart LR
  Issue["Issue or Board Card"] --> Branch["Feature Branch"]
  Branch --> Verify["typecheck + npm test + check-dashes.ts"]
  Verify --> Sign["git commit -s (DCO)"]
  Sign --> PR["Pull Request (disclose AI assistance)"]
  PR --> CI["ci / ci-ok + pr-reviewer"]
  CI --> Merge["Squash Merge at Head SHA"]
```

| Rule | Detail |
|---|---|
| **DCO sign-off** | Sign off every commit with `git commit -s` under the [Developer Certificate of Origin](https://developercertificate.org/) |
| **No personal data** | Use `@example.com` / `@example.org` fixtures only; `test/privacy.test.ts` fails on real addresses or local paths |
| **Read/propose MCP** | Never register autonomous send, delete, unsubscribe, archive, or calendar mutation tools on MCP |
| **Zero em dashes** | `node tools/check-dashes.ts` must return 0 findings |
| **No store pricing in OSS** | Keep pricing, certificates, and store packaging out of this public repo |
