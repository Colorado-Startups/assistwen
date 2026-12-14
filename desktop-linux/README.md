# Assistwen Linux Desktop (`desktop-linux/`)

Free, open-source (Apache-2.0) Tauri 2 desktop shell for [Assistwen](../README.md) on Linux (`x86_64` and `arm64`).

## Security & Architecture

- **Application ID**: `org.coloradostartups.assistwen` (open-source Linux identity, separate from store builds per [TRADEMARKS.md](../TRADEMARKS.md)).
- **Shared native core**: Delegates PKCE loopback OAuth, Cloudflare Workers/D1 APIs, GitHub Device Flow and private vault seeding, keyring `AllowlistStore`, traversal-safe `files::validate_save_name` + `write_atomic` (`0600`), bounded `StateStore`, and `ApprovalGate` to [`character-kit-core`](https://github.com/Colorado-Startups/character-kit) (`v1.1.1`).
- **Capability isolation**: `capabilities/default.json` grants setup and native operations strictly to the `main` window, while `capabilities/approve.json` restricts `approve-*` confirmation windows to `approve_ready` and `approve_answer` digest verification.
- **No secret leakage**: Secrets remain in Linux Secret Service (`keyring`) and native Rust memory. No `secret_get` command is exposed to the webview.

## Local Checks (macOS or Linux)

```bash
cargo +1.94.0 test --locked --manifest-path desktop-linux/src-tauri/Cargo.toml
```

## Linux Packaging (`.deb` and `.AppImage`)

Requires Linux Tauri 2 system libraries (`libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `libssl-dev`, `libgtk-3-dev`, `patchelf`):

```bash
cd desktop-linux
npx --yes @tauri-apps/cli@2.13.0 build --bundles deb,appimage -- --locked
```

CI builds `.deb` and `.AppImage` packages for `x64` and `arm64` via [`.github/workflows/linux-release.yml`](../.github/workflows/linux-release.yml) using `Colorado-Startups/character-kit/.github/workflows/linux-build.yml`.
