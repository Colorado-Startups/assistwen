// SPDX-License-Identifier: Apache-2.0
// Open-source Linux Tauri 2 shell delegating native security and provider flows to character-kit-core.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use character_kit_core::{
    approval::{ApprovalGate, ApprovalView},
    bundle::Bundle,
    cloudflare, files,
    github::{self, GitHubAuth, PollStatus, PublicDevicePrompt},
    net,
    oauth::{self, Flow, Provider, SignInSlot, Token},
    secrets::{AllowlistStore, SecretError, SecretStore},
    state::StateStore,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, RunEvent, Runtime, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

/// Public display name for the open-source Linux desktop shell.
pub const APP_NAME: &str = "Assistwen";
/// Keyring service and Linux desktop application identifier (strictly OSS).
pub const SERVICE_ID: &str = "org.coloradostartups.assistwen";
/// Relative asset path loaded by isolated `approve-*` confirmation windows.
pub const APPROVAL_PATH: &str = "approve.html";
/// Bounded local state filename inside `app_data_dir`.
pub const STATE_FILENAME: &str = "assistwen-state.json";
/// Secret slots exposed to the main window via write/has/delete commands only.
pub const WRITABLE_SECRETS: &[&str] = &[
    "link-hmac-secret",
    "cf-api-token",
    "oauth-client-secret",
    "imap-app-password",
];
/// Mapping from allowlisted keyring slots to Cloudflare Worker secret binding names.
/// `cf-api-token` is intentionally omitted because it is a local desktop credential.
pub const WORKER_SECRET_BINDINGS: &[(&str, &str)] = &[
    ("link-hmac-secret", "LINK_HMAC_SECRET"),
    ("oauth-client-secret", "OAUTH_CLIENT_SECRET"),
    ("imap-app-password", "IMAP_APP_PASSWORD"),
];
/// Allowed extensions for native save dialogs.
pub const ALLOWED_SAVE_EXTENSIONS: &[&str] = &["json", "zip"];

const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const OAUTH_WAIT_TIMEOUT: Duration = Duration::from_secs(300);
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(300);
const HEALTH_WAIT_TRIES: u32 = 30;
const HEALTH_WAIT_GAP: Duration = Duration::from_secs(4);
const WORKER_HEALTH_PATH: &str = "/health";
const CF_TOKEN_KEY: &str = "__character_kit_cf_token";
const GH_TOKEN_KEY: &str = "__character_kit_gh_token";
const CF_API_TOKEN_SECRET: &str = "cf-api-token";

/// OS credential manager backend powered by `keyring` (Secret Service on Linux).
#[derive(Debug, Default)]
pub struct KeyringStore;

impl SecretStore for KeyringStore {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
        let entry =
            keyring::Entry::new(service, key).map_err(|e| SecretError::Backend(e.to_string()))?;
        match entry.get_password() {
            Ok(val) => Ok(Some(val)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(SecretError::Backend(err.to_string())),
        }
    }

    fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
        self.get(service, key).map(|found| found.is_some())
    }

    fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
        let entry =
            keyring::Entry::new(service, key).map_err(|e| SecretError::Backend(e.to_string()))?;
        entry
            .set_password(value)
            .map_err(|e| SecretError::Backend(e.to_string()))
    }

    fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
        let entry =
            keyring::Entry::new(service, key).map_err(|e| SecretError::Backend(e.to_string()))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(SecretError::Backend(err.to_string())),
        }
    }
}

/// Shared trait-object adapter for `AllowlistStore` and internal provider session slots.
#[derive(Clone)]
pub struct SharedStore(pub Arc<dyn SecretStore>);

impl SecretStore for SharedStore {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
        self.0.get(service, key)
    }

    fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
        self.0.has(service, key)
    }

    fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
        self.0.set(service, key, value)
    }

    fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
        self.0.delete(service, key)
    }
}

#[derive(Serialize, Deserialize)]
struct StoredToken {
    secret: String,
    refresh_secret: Option<String>,
    expires_at_unix: u64,
    #[serde(default)]
    client_id: Option<String>,
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_secs()
}

/// Pending loopback OAuth flow tracked natively per external provider ID.
#[derive(Default)]
pub struct PendingOAuth {
    pub slot: SignInSlot,
    pub generation: u64,
    pub provider: Option<Provider>,
    pub flow: Option<Flow>,
    pub cancel_rx: Option<tokio::sync::oneshot::Receiver<()>>,
}

/// Native desktop state keeping OAuth tokens, GitHub device auth, keyring allowlist, and approvals outside JS.
pub struct DesktopState {
    pub secrets: AllowlistStore<SharedStore>,
    provider_store: SharedStore,
    pub cf_slot: SignInSlot,
    pub cf_token: Mutex<Option<Token>>,
    pub cf_client_id: Mutex<Option<String>>,
    pub gh_auth: GitHubAuth,
    gh_store_lock: Mutex<()>,
    pub oauth_pending: Mutex<HashMap<String, PendingOAuth>>,
    pub oauth_providers: Mutex<HashMap<String, Provider>>,
    pub oauth_tokens: Mutex<HashMap<String, Token>>,
    pub approval: ApprovalGate,
    pub http: reqwest::Client,
}

impl DesktopState {
    /// Creates desktop state backed by the OS keyring.
    pub fn new() -> Result<Self, String> {
        Self::with_shared_store(Arc::new(KeyringStore))
    }

    /// Creates desktop state backed by any `SecretStore` (e.g. `MemoryStore` in unit tests).
    pub fn with_shared_store(store: Arc<dyn SecretStore>) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;
        let shared = SharedStore(store);
        let secrets = AllowlistStore::new(shared.clone(), WRITABLE_SECRETS);
        let state = Self {
            secrets,
            provider_store: shared,
            cf_slot: SignInSlot::new(),
            cf_token: Mutex::new(None),
            cf_client_id: Mutex::new(None),
            gh_auth: GitHubAuth::new(),
            gh_store_lock: Mutex::new(()),
            oauth_pending: Mutex::new(HashMap::new()),
            oauth_providers: Mutex::new(HashMap::new()),
            oauth_tokens: Mutex::new(HashMap::new()),
            approval: ApprovalGate::new(),
            http,
        };
        if let Some((cf, client_id)) = state.load_persisted_token_record(CF_TOKEN_KEY) {
            *state.cf_token.lock().unwrap_or_else(|e| e.into_inner()) = Some(cf);
            *state.cf_client_id.lock().unwrap_or_else(|e| e.into_inner()) = client_id;
        }
        if let Some((gh, _)) = state.load_persisted_token_record(GH_TOKEN_KEY) {
            state.gh_auth.restore_token(gh);
        }
        Ok(state)
    }

    fn load_persisted_token_record(&self, key: &str) -> Option<(Token, Option<String>)> {
        let raw = self.provider_store.get(SERVICE_ID, key).ok().flatten()?;
        let Ok(stored) = serde_json::from_str::<StoredToken>(&raw) else {
            let _ = self.provider_store.delete(SERVICE_ID, key);
            return None;
        };
        let remaining = stored.expires_at_unix.saturating_sub(now_unix_secs());
        let has_refresh = stored
            .refresh_secret
            .as_deref()
            .is_some_and(|r| !r.trim().is_empty());
        if remaining == 0 && !(key == CF_TOKEN_KEY && has_refresh) {
            let _ = self.provider_store.delete(SERVICE_ID, key);
            return None;
        }
        let client_id = stored.client_id.filter(|id| !id.trim().is_empty());
        Some((
            Token::from_remaining(stored.secret, stored.refresh_secret, remaining),
            client_id,
        ))
    }

    fn persist_token_fields(
        &self,
        key: &str,
        secret: &str,
        refresh: Option<&str>,
        remaining_secs: u64,
        client_id: Option<&str>,
    ) {
        if remaining_secs == 0 {
            let _ = self.provider_store.delete(SERVICE_ID, key);
            return;
        }
        let entry = StoredToken {
            secret: secret.to_owned(),
            refresh_secret: refresh.map(ToOwned::to_owned),
            expires_at_unix: now_unix_secs().saturating_add(remaining_secs),
            client_id: client_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned),
        };
        if let Ok(json) = serde_json::to_string(&entry) {
            let _ = self.provider_store.set(SERVICE_ID, key, &json);
        }
    }

    /// Persists the active Cloudflare OAuth token and client ID in a reserved native slot.
    pub fn persist_cf_token(&self, token: &Token, client_id: Option<&str>) {
        let Some(bearer) = token.bearer() else {
            let _ = self.clear_cf_token();
            return;
        };
        self.persist_token_fields(
            CF_TOKEN_KEY,
            bearer,
            token.refresh_token(),
            token.remaining_secs(),
            client_id,
        );
    }

    /// Clears any persisted Cloudflare OAuth token.
    pub fn clear_cf_token(&self) -> Result<(), String> {
        self.provider_store
            .delete(SERVICE_ID, CF_TOKEN_KEY)
            .map_err(|e| e.to_string())
    }

    /// Persists the active GitHub App user token in a reserved native slot.
    pub fn persist_gh_token(&self) {
        let _guard = self.gh_store_lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((secret, refresh, remaining)) = self.gh_auth.export_token_snapshot() {
            self.persist_token_fields(GH_TOKEN_KEY, &secret, refresh.as_deref(), remaining, None);
        }
    }

    /// Clears the in-memory and persisted GitHub App session atomically.
    pub fn disconnect_gh(&self) -> Result<(), String> {
        let _guard = self.gh_store_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.gh_auth.disconnect();
        self.clear_gh_token()
    }

    /// Clears any persisted GitHub App token.
    pub fn clear_gh_token(&self) -> Result<(), String> {
        self.provider_store
            .delete(SERVICE_ID, GH_TOKEN_KEY)
            .map_err(|e| e.to_string())
    }

    /// Returns a Cloudflare bearer token from memory OAuth or the allowlisted `cf-api-token` slot.
    pub fn cf_bearer(&self) -> Result<String, String> {
        if let Some(bearer) = self
            .cf_token
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .and_then(Token::bearer)
            .map(ToOwned::to_owned)
        {
            return Ok(bearer);
        }
        if let Some(api_token) = self
            .secrets
            .get(SERVICE_ID, CF_API_TOKEN_SECRET)
            .map_err(|e| e.to_string())?
        {
            let clean = api_token.trim().to_owned();
            if !clean.is_empty() {
                return Ok(clean);
            }
        }
        Err(String::from(
            "Connect Cloudflare OAuth or save cf-api-token first",
        ))
    }

    /// Returns an active GitHub App bearer token from memory.
    pub fn gh_bearer(&self) -> Result<String, String> {
        self.gh_auth.bearer().map_err(|e| e.to_string())
    }

    /// Opens an isolated `approve-*` window displaying `payload` and waits for explicit approval.
    pub async fn request_approval<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        title: &str,
        payload: &Value,
    ) -> Result<(), String> {
        let pretty = serde_json::to_string_pretty(payload).map_err(|e| e.to_string())?;
        let ticket = self.approval.open(pretty);
        let label = ticket.label.clone();

        let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(APPROVAL_PATH.into()))
            .title(title)
            .inner_size(520.0, 440.0)
            .resizable(false)
            .build()
            .map_err(|e| {
                self.approval.cancel(&label);
                e.to_string()
            })?;
        let _ = win.set_focus();

        let wait_res = tokio::time::timeout(APPROVAL_TIMEOUT, ticket.receiver).await;
        let approved = matches!(wait_res, Ok(Ok(true)));
        if !approved {
            self.approval.cancel(&label);
            if let Some(open_win) = app.get_webview_window(&label) {
                let _ = open_win.close();
            }
            return Err(String::from("Operation approval cancelled or timed out"));
        }
        Ok(())
    }
}

/// Returns `true` only when `label` names a dedicated `approve-*` approval window.
pub fn is_approval_window_label(label: &str) -> bool {
    label.starts_with("approve-") && label.len() > "approve-".len()
}

fn require_approval_window<R: Runtime>(window: &WebviewWindow<R>) -> Result<String, String> {
    let label = window.label();
    if !is_approval_window_label(label) {
        return Err(format!("{label} is not an approval window"));
    }
    Ok(label.to_owned())
}

fn connect_err_msg(err: oauth::ConnectError) -> String {
    match err {
        oauth::ConnectError::Denied => String::from("Sign-in permission was declined"),
        oauth::ConnectError::Refused(msg)
        | oauth::ConnectError::Network(msg)
        | oauth::ConnectError::Local(msg) => msg,
        oauth::ConnectError::TimedOut => String::from("Sign-in timed out before answering"),
        oauth::ConnectError::Cancelled => String::from("Sign-in was cancelled"),
    }
}

fn validate_nonempty_id<'a>(raw: &'a str, label: &str) -> Result<&'a str, String> {
    let clean = raw.trim();
    if clean.is_empty() || clean.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!("Invalid {label}"));
    }
    Ok(clean)
}

/// Secret entry accepted in `CfDeployRequest::secret_keys`: either a vault slot / binding name
/// or an explicit `{ slot, envName }` mapping.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(untagged)]
pub enum SecretBindingInput {
    Key(String),
    Mapping(SecretBindingMapping),
}

/// Explicit mapping from an allowlisted keyring `slot` to a Cloudflare Worker secret binding name.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretBindingMapping {
    pub slot: String,
    #[serde(alias = "env_name", alias = "binding")]
    pub env_name: String,
}

fn resolve_secret_slot_and_binding(
    entry: &SecretBindingInput,
) -> Result<Option<(String, String)>, String> {
    let (slot, binding) = match entry {
        SecretBindingInput::Key(raw) => {
            let trimmed = raw.trim();
            if trimmed == CF_API_TOKEN_SECRET {
                return Ok(None);
            }
            if let Some(&(slot, env_name)) = WORKER_SECRET_BINDINGS
                .iter()
                .find(|&&(slot, env_name)| slot == trimmed || env_name == trimmed)
            {
                (slot.to_owned(), env_name.to_owned())
            } else {
                cloudflare::validate_secret_name(trimmed).map_err(|e| e.to_string())?;
                (trimmed.to_owned(), trimmed.to_owned())
            }
        }
        SecretBindingInput::Mapping(mapping) => {
            let slot = mapping.slot.trim();
            if slot == CF_API_TOKEN_SECRET {
                return Ok(None);
            }
            (slot.to_owned(), mapping.env_name.trim().to_owned())
        }
    };

    if !WRITABLE_SECRETS.contains(&slot.as_str()) {
        return Err(SecretError::UnknownKey(slot).to_string());
    }
    let clean_binding = cloudflare::validate_secret_name(&binding).map_err(|e| e.to_string())?;
    Ok(Some((slot, clean_binding.to_owned())))
}

/// Resolves Worker `(binding_name, secret_value)` pairs from `secret_keys`, excluding `cf-api-token`.
pub fn resolve_worker_secrets(
    store: &AllowlistStore<SharedStore>,
    secret_keys: &[SecretBindingInput],
) -> Result<Vec<(String, String)>, String> {
    let mut secret_pairs: Vec<(String, String)> = Vec::new();
    for entry in secret_keys {
        let Some((slot, binding)) = resolve_secret_slot_and_binding(entry)? else {
            continue;
        };
        let val = store
            .get(SERVICE_ID, &slot)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Secret {slot} is not set yet"))?;
        if !secret_pairs
            .iter()
            .any(|(existing, _)| existing == &binding)
        {
            secret_pairs.push((binding, val));
        }
    }
    Ok(secret_pairs)
}

async fn disconnect_cloudflare(
    state: &DesktopState,
    revoke_url_override: Option<&str>,
) -> Result<(), String> {
    state.cf_slot.cancel();
    let (token, client_id, clear_oauth_res, clear_api_res) = {
        let mut tok_guard = state.cf_token.lock().unwrap_or_else(|e| e.into_inner());
        let mut id_guard = state.cf_client_id.lock().unwrap_or_else(|e| e.into_inner());
        let taken_tok = tok_guard.take();
        let taken_id = id_guard.take();
        let oauth_res = state.clear_cf_token();
        let api_res = state
            .secrets
            .delete(SERVICE_ID, CF_API_TOKEN_SECRET)
            .map_err(|e| e.to_string());
        (taken_tok, taken_id, oauth_res, api_res)
    };

    let revoke_res = if let Some(tok) = token {
        if let Some(revoke_secret) = tok
            .refresh_token()
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .or_else(|| tok.bearer())
        {
            match client_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty())
            {
                Some(id) => {
                    let mut provider = Provider::cloudflare(id);
                    if let Some(url) = revoke_url_override {
                        provider.revoke_url = Some(url.to_owned());
                    }
                    oauth::revoke(&state.http, &provider, revoke_secret)
                        .await
                        .map_err(|e| format!("Provider revocation failed: {}", connect_err_msg(e)))
                }
                None => Err(String::from(
                    "Local session cleared, but missing Cloudflare OAuth client ID prevented grant revocation",
                )),
            }
        } else {
            Ok(())
        }
    } else {
        Ok(())
    };

    clear_oauth_res?;
    clear_api_res?;
    revoke_res
}

/// Request payload for `cf_deploy`. Worker code is verified via `Bundle::from_json`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CfDeployRequest {
    pub account_id: Option<String>,
    pub subdomain: Option<String>,
    pub script_name: String,
    pub bundle_json: String,
    #[serde(default)]
    pub d1_name: Option<String>,
    #[serde(default)]
    pub secret_keys: Vec<SecretBindingInput>,
    #[serde(default)]
    pub adding_crons: usize,
}

/// Result returned by `cf_deploy` after health check confirmation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CfDeployResult {
    pub account_id: String,
    pub script_name: String,
    pub worker_url: String,
    pub d1_id: Option<String>,
    pub applied_secrets: Vec<String>,
}

/// Request payload for `gh_create_repo`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhCreateRepoRequest {
    pub owner: Option<String>,
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub commit_message: Option<String>,
    #[serde(default)]
    pub files: Vec<github::SeedFile>,
    #[serde(default)]
    pub enable_actions_pr: bool,
}

/// Result returned by `gh_create_repo`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GhCreateRepoResult {
    pub repo: github::RepoInfo,
    pub commit_sha: Option<String>,
}

/// Public OAuth provider configuration passed from UI for loopback PKCE sign-in.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthProviderInput {
    pub name: String,
    pub authorize_url: String,
    pub token_url: String,
    #[serde(default)]
    pub revoke_url: Option<String>,
    pub client_id: String,
    pub scope: String,
    #[serde(default)]
    pub denied_codes: Vec<String>,
    #[serde(default)]
    pub default_expires_in: Option<u64>,
}

impl OAuthProviderInput {
    fn into_provider(self) -> Result<Provider, String> {
        let name = self.name.trim();
        if name.is_empty() {
            return Err(String::from("OAuth provider name cannot be empty"));
        }
        let client_id = validate_nonempty_id(&self.client_id, "OAuth client ID")?.to_owned();
        let auth =
            net::validate_public_https_url(&self.authorize_url).map_err(|e| e.to_string())?;
        let token = net::validate_public_https_url(&self.token_url).map_err(|e| e.to_string())?;
        let revoke = self
            .revoke_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|u| net::validate_public_https_url(u).map(|parsed| parsed.to_string()))
            .transpose()
            .map_err(|e| e.to_string())?;
        let denied_codes = if self.denied_codes.is_empty() {
            vec![String::from("access_denied")]
        } else {
            self.denied_codes
        };
        Ok(Provider {
            name: name.to_owned(),
            authorize_url: auth.to_string(),
            token_url: token.to_string(),
            revoke_url: revoke,
            client_id,
            scope: self.scope.trim().to_owned(),
            denied_codes,
            default_expires_in: self.default_expires_in.unwrap_or(3600),
        })
    }
}

pub mod commands {
    use super::*;

    #[tauri::command]
    pub async fn secret_has(key: String, state: State<'_, DesktopState>) -> Result<bool, String> {
        state
            .secrets
            .has(SERVICE_ID, &key)
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn secret_set(
        key: String,
        value: String,
        state: State<'_, DesktopState>,
    ) -> Result<(), String> {
        state
            .secrets
            .set(SERVICE_ID, &key, &value)
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn secret_delete(key: String, state: State<'_, DesktopState>) -> Result<(), String> {
        state
            .secrets
            .delete(SERVICE_ID, &key)
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn secret_clear_all(state: State<'_, DesktopState>) -> Result<(), String> {
        for key in WRITABLE_SECRETS {
            state
                .secrets
                .delete(SERVICE_ID, key)
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    #[tauri::command]
    pub fn approve_ready<R: Runtime>(
        window: WebviewWindow<R>,
        state: State<'_, DesktopState>,
    ) -> Result<ApprovalView, String> {
        let label = require_approval_window(&window)?;
        state
            .approval
            .view(&label)
            .ok_or_else(|| String::from("No pending approval payload for this window"))
    }

    #[tauri::command]
    pub fn approve_answer<R: Runtime>(
        window: WebviewWindow<R>,
        approved: bool,
        digest: String,
        state: State<'_, DesktopState>,
    ) -> Result<bool, String> {
        let label = require_approval_window(&window)?;
        let accepted = state.approval.answer_with_digest(&label, approved, &digest);
        if !accepted {
            return Err(String::from("Approval digest mismatch or expired prompt"));
        }
        let _ = window.close();
        Ok(true)
    }

    #[tauri::command]
    pub async fn cf_connect<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, DesktopState>,
        client_id: String,
    ) -> Result<bool, String> {
        let clean_id = validate_nonempty_id(&client_id, "Cloudflare OAuth client ID")?.to_owned();
        let provider = Provider::cloudflare(clean_id.as_str());
        let (generation, cancel_rx) = state.cf_slot.begin();
        let flow = Flow::begin(provider, APP_NAME).await.map_err(|e| {
            state.cf_slot.cancel();
            connect_err_msg(e)
        })?;
        if let Err(err) = app.opener().open_url(&flow.url, None::<&str>) {
            state.cf_slot.cancel();
            return Err(err.to_string());
        }
        let token = flow
            .finish(&state.http, OAUTH_WAIT_TIMEOUT, cancel_rx)
            .await
            .map_err(connect_err_msg)?;
        let mut guard = state.cf_token.lock().unwrap_or_else(|e| e.into_inner());
        if !state.cf_slot.is_current(generation) {
            return Err(String::from("Cloudflare sign-in was cancelled"));
        }
        state.persist_cf_token(&token, Some(&clean_id));
        *state.cf_client_id.lock().unwrap_or_else(|e| e.into_inner()) = Some(clean_id);
        *guard = Some(token);
        Ok(true)
    }

    #[tauri::command]
    pub async fn cf_disconnect(state: State<'_, DesktopState>) -> Result<(), String> {
        disconnect_cloudflare(&state, None).await
    }

    #[tauri::command]
    pub async fn cf_accounts(
        state: State<'_, DesktopState>,
    ) -> Result<Vec<cloudflare::Account>, String> {
        let bearer = state.cf_bearer()?;
        let api = cloudflare::Api::new(&state.http, &bearer);
        api.accounts().await.map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn cf_deploy<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, DesktopState>,
        req: CfDeployRequest,
    ) -> Result<CfDeployResult, String> {
        let bundle = Bundle::from_json(&req.bundle_json).map_err(|e| e.to_string())?;
        let clean_script =
            cloudflare::validate_script_name(&req.script_name).map_err(|e| e.to_string())?;

        let secret_pairs = resolve_worker_secrets(&state.secrets, &req.secret_keys)?;

        let bearer = state.cf_bearer()?;
        let api = cloudflare::Api::new(&state.http, &bearer);
        let acct = match req
            .account_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(id) => cloudflare::validate_account_id(id)
                .map_err(|e| e.to_string())?
                .to_owned(),
            None => api
                .account_for_subdomain(req.subdomain.as_deref())
                .await
                .map_err(|e| e.to_string())?,
        };
        let clean_d1_name = req
            .d1_name
            .as_deref()
            .map(cloudflare::validate_d1_name)
            .transpose()
            .map_err(|e| e.to_string())?;
        bundle
            .form_with_d1_binding(
                clean_d1_name
                    .as_ref()
                    .map(|_| "00000000-0000-4000-8000-000000000000"),
            )
            .map_err(|e| e.to_string())?;
        let exists = api
            .script_exists(&acct, &clean_script)
            .await
            .map_err(|e| e.to_string())?;
        let existing_d1 = match clean_d1_name.as_deref() {
            Some(name) => api.find_d1(&acct, name).await.map_err(|e| e.to_string())?,
            None => None,
        };
        let adding_d1 = clean_d1_name.is_some() && existing_d1.is_none();
        let limits = api
            .check_free_plan_limits(&acct, !exists, adding_d1, req.adding_crons)
            .await
            .map_err(|e| e.to_string())?;

        let secret_names: Vec<&str> = secret_pairs.iter().map(|(k, _)| k.as_str()).collect();
        let summary = json!({
            "action": "cf_deploy",
            "accountId": acct,
            "scriptName": clean_script,
            "manifestSha256": bundle.manifest_sha256,
            "replacesExistingWorker": exists,
            "d1DatabaseName": clean_d1_name,
            "d1BindingName": clean_d1_name.as_ref().map(|_| bundle.d1_binding_name()),
            "reusesExistingD1": existing_d1.is_some(),
            "migrationCount": bundle.migrations.len(),
            "secretNames": secret_names,
            "warnings": limits.warnings,
        });
        state
            .request_approval(&app, "Approve Cloudflare Deploy", &summary)
            .await?;

        let fresh_bearer = state.cf_bearer()?;
        let api = cloudflare::Api::new(&state.http, &fresh_bearer);

        let (d1_id, d1_plan) = match clean_d1_name.as_deref() {
            Some(name) => {
                let db = api
                    .ensure_d1_database(&acct, name)
                    .await
                    .map_err(|e| e.to_string())?;
                (Some(db.uuid), bundle.migration_plan())
            }
            None => (None, Vec::new()),
        };

        let (content_type, body) = bundle
            .form_with_d1_binding(d1_id.as_deref())
            .map_err(|e| e.to_string())?;
        if let Some(ref uuid) = d1_id
            && !d1_plan.is_empty()
        {
            api.apply_d1_migrations(&acct, uuid, &d1_plan)
                .await
                .map_err(|e| e.to_string())?;
        }
        api.upload_script(&acct, &clean_script, &content_type, body)
            .await
            .map_err(|e| e.to_string())?;

        let pair_refs: Vec<(&str, &str)> = secret_pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        let applied_secrets = if pair_refs.is_empty() {
            Vec::new()
        } else {
            api.set_secrets(&acct, &clean_script, &pair_refs)
                .await
                .map_err(|e| cloudflare::half_done("app-secret")(e).to_string())?
        };

        let worker_url = api
            .enable_subdomain(&acct, &clean_script)
            .await
            .map_err(|e| cloudflare::half_done("address")(e).to_string())?;

        cloudflare::wait_for_health(
            &state.http,
            &worker_url,
            WORKER_HEALTH_PATH,
            None,
            HEALTH_WAIT_TRIES,
            HEALTH_WAIT_GAP,
        )
        .await?;

        Ok(CfDeployResult {
            account_id: acct,
            script_name: clean_script,
            worker_url,
            d1_id,
            applied_secrets,
        })
    }

    #[tauri::command]
    pub async fn cf_remove<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, DesktopState>,
        account_id: String,
        script_name: String,
    ) -> Result<bool, String> {
        let acct = cloudflare::validate_account_id(&account_id)
            .map_err(|e| e.to_string())?
            .to_owned();
        let clean_script =
            cloudflare::validate_script_name(&script_name).map_err(|e| e.to_string())?;
        let summary = json!({
            "action": "cf_remove",
            "accountId": acct,
            "scriptName": clean_script,
        });
        state
            .request_approval(&app, "Approve Worker Removal", &summary)
            .await?;

        let bearer = state.cf_bearer()?;
        let api = cloudflare::Api::new(&state.http, &bearer);
        api.remove_script(&acct, &clean_script)
            .await
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn gh_device_start(
        state: State<'_, DesktopState>,
        client_id: String,
    ) -> Result<PublicDevicePrompt, String> {
        let clean_id = validate_nonempty_id(&client_id, "GitHub App client ID")?;
        state
            .gh_auth
            .start(&state.http, github::DEVICE_CODE_URL, clean_id)
            .await
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn gh_device_poll(
        state: State<'_, DesktopState>,
        client_id: String,
    ) -> Result<PollStatus, String> {
        let clean_id = validate_nonempty_id(&client_id, "GitHub App client ID")?;
        let status = state
            .gh_auth
            .poll(&state.http, github::ACCESS_TOKEN_URL, clean_id)
            .await
            .map_err(|e| e.to_string())?;
        if matches!(status, PollStatus::Authorized) {
            state.persist_gh_token();
        }
        Ok(status)
    }

    #[tauri::command]
    pub fn gh_disconnect(state: State<'_, DesktopState>) -> Result<(), String> {
        state.disconnect_gh()
    }

    #[tauri::command]
    pub async fn gh_orgs(state: State<'_, DesktopState>) -> Result<Vec<github::OrgEntry>, String> {
        let bearer = state.gh_bearer()?;
        let api = github::Api::new(&state.http, &bearer);
        api.list_orgs().await.map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn gh_create_repo<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, DesktopState>,
        req: GhCreateRepoRequest,
    ) -> Result<GhCreateRepoResult, String> {
        let clean_name = github::validate_repo_name(&req.name).map_err(|e| e.to_string())?;
        let clean_owner = req
            .owner
            .as_deref()
            .map(github::validate_org_name)
            .transpose()
            .map_err(|e| e.to_string())?;
        let clean_branch = req
            .branch
            .as_deref()
            .map(github::validate_branch_name)
            .transpose()
            .map_err(|e| e.to_string())?;
        for file in &req.files {
            github::validate_seed_path(&file.path).map_err(|e| e.to_string())?;
        }
        let file_paths: Vec<&str> = req.files.iter().map(|f| f.path.as_str()).collect();
        let summary = json!({
            "action": "gh_create_repo",
            "owner": clean_owner,
            "repoName": clean_name,
            "branch": clean_branch,
            "private": true,
            "fileCount": req.files.len(),
            "filePaths": file_paths,
            "enableActionsPr": req.enable_actions_pr,
        });
        state
            .request_approval(&app, "Approve Private Repository Setup", &summary)
            .await?;

        let bearer = state.gh_bearer()?;
        let api = github::Api::new(&state.http, &bearer);
        let repo = api
            .ensure_private_repo(clean_owner.as_deref(), &clean_name, &req.description)
            .await
            .map_err(|e| e.to_string())?;

        let (owner_login, repo_slug) =
            github::validate_full_name(&repo.full_name).map_err(|e| e.to_string())?;

        let commit_sha = if req.files.is_empty() {
            None
        } else {
            let branch = clean_branch.as_deref().unwrap_or(&repo.default_branch);
            api.ensure_branch(&owner_login, &repo_slug, &repo.default_branch, branch)
                .await
                .map_err(|e| e.to_string())?;
            let msg = req
                .commit_message
                .as_deref()
                .unwrap_or("Seed repository files");
            let sha = api
                .seed_files_single_commit(&owner_login, &repo_slug, branch, msg, &req.files)
                .await
                .map_err(|e| e.to_string())?;
            Some(sha)
        };

        if req.enable_actions_pr {
            api.enable_actions_pr_creation(&owner_login, &repo_slug)
                .await
                .map_err(|e| e.to_string())?;
        }

        Ok(GhCreateRepoResult { repo, commit_sha })
    }

    #[tauri::command]
    pub async fn oauth_loopback_start<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, DesktopState>,
        provider_id: String,
        config: OAuthProviderInput,
    ) -> Result<String, String> {
        let clean_provider_id = validate_nonempty_id(&provider_id, "OAuth provider ID")?.to_owned();
        let provider = config.into_provider()?;

        let slot = {
            let mut map = state
                .oauth_pending
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let entry = map.entry(clean_provider_id.clone()).or_default();
            let (generation, cancel_rx) = entry.slot.begin();
            entry.generation = generation;
            entry.provider = Some(provider.clone());
            entry.flow = None;
            entry.cancel_rx = Some(cancel_rx);
            generation
        };

        state
            .oauth_providers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(clean_provider_id.clone(), provider.clone());

        let flow = Flow::begin(provider, APP_NAME)
            .await
            .map_err(connect_err_msg)?;
        let auth_url = flow.url.clone();
        app.opener()
            .open_url(&auth_url, None::<&str>)
            .map_err(|e| e.to_string())?;

        let mut map = state
            .oauth_pending
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let Some(entry) = map.get_mut(&clean_provider_id) else {
            return Err(String::from("OAuth session missing"));
        };
        if !entry.slot.is_current(slot) {
            return Err(String::from("OAuth sign-in was superseded"));
        }
        entry.flow = Some(flow);
        Ok(auth_url)
    }

    #[tauri::command]
    pub async fn oauth_loopback_wait(
        state: State<'_, DesktopState>,
        provider_id: String,
    ) -> Result<bool, String> {
        let clean_provider_id = validate_nonempty_id(&provider_id, "OAuth provider ID")?.to_owned();
        let (generation, flow, cancel_rx) = {
            let mut map = state
                .oauth_pending
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let Some(entry) = map.get_mut(&clean_provider_id) else {
                return Err(format!(
                    "No pending sign-in for provider {clean_provider_id}"
                ));
            };
            let generation = entry.generation;
            let flow = entry.flow.take().ok_or_else(|| {
                format!("Call oauth_loopback_start first for {clean_provider_id}")
            })?;
            let cancel_rx = entry
                .cancel_rx
                .take()
                .ok_or_else(|| format!("Missing cancellation handle for {clean_provider_id}"))?;
            (generation, flow, cancel_rx)
        };

        let token = flow
            .finish(&state.http, OAUTH_WAIT_TIMEOUT, cancel_rx)
            .await
            .map_err(connect_err_msg)?;
        let mut tokens = state.oauth_tokens.lock().unwrap_or_else(|e| e.into_inner());
        let current = {
            let map = state
                .oauth_pending
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            map.get(&clean_provider_id)
                .is_some_and(|e| e.slot.is_current(generation))
        };
        if !current {
            return Err(String::from("OAuth sign-in was cancelled"));
        }
        tokens.insert(clean_provider_id, token);
        Ok(true)
    }

    #[tauri::command]
    pub async fn oauth_disconnect(
        state: State<'_, DesktopState>,
        provider_id: String,
    ) -> Result<(), String> {
        let clean_provider_id = validate_nonempty_id(&provider_id, "OAuth provider ID")?.to_owned();
        if let Some(entry) = state
            .oauth_pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&clean_provider_id)
        {
            entry.slot.cancel();
        }
        let token = state
            .oauth_tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&clean_provider_id);
        let provider = state
            .oauth_providers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&clean_provider_id)
            .cloned();
        if let (Some(tok), Some(prov)) = (token, provider)
            && let Some(bearer) = tok.bearer()
        {
            let _ = oauth::revoke(&state.http, &prov, bearer).await;
        }
        Ok(())
    }

    #[tauri::command]
    pub async fn save_download<R: Runtime>(
        app: AppHandle<R>,
        name: String,
        bytes: Vec<u8>,
    ) -> Result<String, String> {
        let safe_name =
            files::validate_save_name(&name, ALLOWED_SAVE_EXTENSIONS).map_err(|e| e.to_string())?;
        let ext = safe_name.rsplit('.').next().unwrap_or("json").to_owned();
        let app_clone = app.clone();

        let picked = tokio::task::spawn_blocking(move || {
            app_clone
                .dialog()
                .file()
                .set_file_name(&safe_name)
                .add_filter(APP_NAME, &[ext.as_str()])
                .blocking_save_file()
        })
        .await
        .map_err(|e| e.to_string())?;

        let Some(file_path) = picked else {
            return Err(String::from("Save cancelled"));
        };
        let path_buf = file_path.into_path().map_err(|e| e.to_string())?;
        files::write_atomic(&path_buf, &bytes).map_err(|e| e.to_string())?;
        Ok(path_buf.display().to_string())
    }

    #[tauri::command]
    pub fn state_load<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let store = StateStore::new(dir.join(STATE_FILENAME));
        store.load().map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub fn state_save<R: Runtime>(app: AppHandle<R>, state_json: String) -> Result<(), String> {
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let store = StateStore::new(dir.join(STATE_FILENAME));
        store.save(&state_json).map_err(|e| e.to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let desktop_state = DesktopState::new().expect("valid Assistwen desktop state");
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(desktop_state)
        .invoke_handler(tauri::generate_handler![
            commands::secret_has,
            commands::secret_set,
            commands::secret_delete,
            commands::secret_clear_all,
            commands::approve_ready,
            commands::approve_answer,
            commands::cf_connect,
            commands::cf_disconnect,
            commands::cf_accounts,
            commands::cf_deploy,
            commands::cf_remove,
            commands::gh_device_start,
            commands::gh_device_poll,
            commands::gh_disconnect,
            commands::gh_orgs,
            commands::gh_create_repo,
            commands::oauth_loopback_start,
            commands::oauth_loopback_wait,
            commands::oauth_disconnect,
            commands::save_download,
            commands::state_load,
            commands::state_save,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Assistwen desktop application");

    app.run(|app_handle, event| {
        if let RunEvent::WindowEvent { label, event, .. } = event
            && is_approval_window_label(&label)
            && matches!(
                event,
                WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
            )
        {
            app_handle.state::<DesktopState>().approval.cancel(&label);
        }
    });
}

#[cfg(test)]
mod tests {
    use std::{fs, future::Future, net::Ipv4Addr, path::PathBuf};

    use character_kit_core::secrets::MemoryStore;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::{TcpListener, TcpStream},
        sync::oneshot,
    };

    use super::*;

    fn run_async<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("assistwen-desktop-{tag}-{nanos}"))
    }

    async fn spawn_mock_http(
        responses: Vec<(&'static str, &'static str)>,
    ) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let mut requests = Vec::new();
            for (status, body) in responses {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).await.unwrap();
                requests.push(String::from_utf8_lossy(&buf[..n]).into_owned());
                let reply = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(reply.as_bytes()).await.unwrap();
                let _ = stream.shutdown().await;
            }
            requests
        });
        (format!("http://{addr}"), handle)
    }

    #[test]
    fn allowlist_store_guards_keys_and_never_exposes_provider_slots() {
        let store = Arc::new(MemoryStore::new());
        let state = DesktopState::with_shared_store(store.clone()).unwrap();

        assert!(!state.secrets.has(SERVICE_ID, "link-hmac-secret").unwrap());
        state
            .secrets
            .set(SERVICE_ID, "link-hmac-secret", "hmac-val-1")
            .unwrap();
        assert!(state.secrets.has(SERVICE_ID, "link-hmac-secret").unwrap());
        assert_eq!(
            state
                .secrets
                .get(SERVICE_ID, "link-hmac-secret")
                .unwrap()
                .as_deref(),
            Some("hmac-val-1")
        );

        assert!(matches!(
            state.secrets.set(SERVICE_ID, "unknown-slot", "x"),
            Err(SecretError::UnknownKey(_))
        ));
        assert!(matches!(
            state.secrets.get(SERVICE_ID, CF_TOKEN_KEY),
            Err(SecretError::UnknownKey(_))
        ));
        assert!(matches!(
            state.secrets.get(SERVICE_ID, GH_TOKEN_KEY),
            Err(SecretError::UnknownKey(_))
        ));

        state
            .secrets
            .set(SERVICE_ID, CF_API_TOKEN_SECRET, "cf-token-abc")
            .unwrap();
        assert_eq!(state.cf_bearer().unwrap(), "cf-token-abc");
        state
            .secrets
            .delete(SERVICE_ID, CF_API_TOKEN_SECRET)
            .unwrap();
        assert!(state.cf_bearer().is_err());
    }

    #[test]
    fn provider_tokens_persist_restore_and_clear_cleanly() {
        let store = Arc::new(MemoryStore::new());
        let state = DesktopState::with_shared_store(store.clone()).unwrap();

        let cf_tok =
            Token::with_refresh(String::from("cf-secret"), Some(String::from("cf-ref")), 900);
        state.persist_cf_token(&cf_tok, Some("cf-client-1"));
        state
            .gh_auth
            .restore_token(Token::with_refresh(String::from("gh-secret"), None, 900));
        state.persist_gh_token();

        let restarted = DesktopState::with_shared_store(store.clone()).unwrap();
        assert_eq!(restarted.cf_bearer().unwrap(), "cf-secret");
        assert_eq!(
            restarted.cf_client_id.lock().unwrap().as_deref(),
            Some("cf-client-1")
        );
        assert_eq!(restarted.gh_bearer().unwrap(), "gh-secret");

        restarted.clear_cf_token().unwrap();
        restarted.disconnect_gh().unwrap();

        let after_logout = DesktopState::with_shared_store(store).unwrap();
        assert!(after_logout.cf_bearer().is_err());
        assert!(after_logout.gh_bearer().is_err());
    }

    #[test]
    fn worker_secret_resolution_maps_vault_slots_and_excludes_cf_api_token() {
        let store = Arc::new(MemoryStore::new());
        let state = DesktopState::with_shared_store(store).unwrap();

        state
            .secrets
            .set(SERVICE_ID, "link-hmac-secret", "hmac-val")
            .unwrap();
        state
            .secrets
            .set(SERVICE_ID, "oauth-client-secret", "oauth-val")
            .unwrap();
        state
            .secrets
            .set(SERVICE_ID, "imap-app-password", "imap-val")
            .unwrap();
        state
            .secrets
            .set(SERVICE_ID, CF_API_TOKEN_SECRET, "cf-admin-token")
            .unwrap();

        let req: CfDeployRequest = serde_json::from_value(json!({
            "scriptName": "assistwen-spire",
            "bundleJson": "{}",
            "secretKeys": [
                "link-hmac-secret",
                "cf-api-token",
                "OAUTH_CLIENT_SECRET",
                { "slot": "imap-app-password", "envName": "IMAP_APP_PASSWORD" },
                { "slot": "oauth-client-secret", "envName": "GOOGLE_CLIENT_SECRET" },
                { "slot": "cf-api-token", "envName": "CF_API_TOKEN" }
            ]
        }))
        .unwrap();

        let resolved = resolve_worker_secrets(&state.secrets, &req.secret_keys).unwrap();
        assert_eq!(
            resolved,
            vec![
                (String::from("LINK_HMAC_SECRET"), String::from("hmac-val")),
                (
                    String::from("OAUTH_CLIENT_SECRET"),
                    String::from("oauth-val")
                ),
                (String::from("IMAP_APP_PASSWORD"), String::from("imap-val")),
                (
                    String::from("GOOGLE_CLIENT_SECRET"),
                    String::from("oauth-val")
                ),
            ]
        );

        let bad_binding = vec![SecretBindingInput::Mapping(SecretBindingMapping {
            slot: String::from("link-hmac-secret"),
            env_name: String::from("bad-hyphen-binding"),
        })];
        assert!(resolve_worker_secrets(&state.secrets, &bad_binding).is_err());

        let unknown_slot = vec![SecretBindingInput::Key(String::from("unknown-slot"))];
        assert!(resolve_worker_secrets(&state.secrets, &unknown_slot).is_err());

        run_async(async {
            let (cf_base, cf_srv) = spawn_mock_http(vec![
                (
                    "200 OK",
                    r#"{"success":true,"errors":[],"result":{"name":"LINK_HMAC_SECRET"}}"#,
                ),
                (
                    "200 OK",
                    r#"{"success":true,"errors":[],"result":{"name":"OAUTH_CLIENT_SECRET"}}"#,
                ),
                (
                    "200 OK",
                    r#"{"success":true,"errors":[],"result":{"name":"IMAP_APP_PASSWORD"}}"#,
                ),
                (
                    "200 OK",
                    r#"{"success":true,"errors":[],"result":{"name":"GOOGLE_CLIENT_SECRET"}}"#,
                ),
            ])
            .await;
            let http = reqwest::Client::new();
            let api = cloudflare::Api::with_base(&http, &cf_base, "cf-admin-token");
            let pairs: Vec<(&str, &str)> = resolved
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_str()))
                .collect();
            let applied = api
                .set_secrets(
                    "0123456789abcdef0123456789abcdef",
                    "assistwen-spire",
                    &pairs,
                )
                .await
                .unwrap();
            assert_eq!(
                applied,
                vec![
                    "LINK_HMAC_SECRET",
                    "OAUTH_CLIENT_SECRET",
                    "IMAP_APP_PASSWORD",
                    "GOOGLE_CLIENT_SECRET",
                ]
            );
            assert_eq!(cf_srv.await.unwrap().len(), 4);
        });
    }

    #[test]
    fn cf_disconnect_revokes_with_client_id_clears_api_token_and_surfaces_revoke_errors() {
        run_async(async {
            assert_eq!(WORKER_HEALTH_PATH, "/health");

            let store = Arc::new(MemoryStore::new());
            let state = DesktopState::with_shared_store(store.clone()).unwrap();
            let cf_tok = Token::with_refresh(
                String::from("cf-access"),
                Some(String::from("cf-refresh")),
                900,
            );
            state.persist_cf_token(&cf_tok, Some("desktop-client-id"));
            state
                .secrets
                .set(SERVICE_ID, CF_API_TOKEN_SECRET, "cf-api-tok-1")
                .unwrap();

            let restarted = DesktopState::with_shared_store(store.clone()).unwrap();
            assert_eq!(restarted.cf_bearer().unwrap(), "cf-access");
            assert_eq!(
                restarted.cf_client_id.lock().unwrap().as_deref(),
                Some("desktop-client-id")
            );

            let (revoke_base, revoke_srv) = spawn_mock_http(vec![("200 OK", "{}")]).await;
            disconnect_cloudflare(&restarted, Some(&format!("{revoke_base}/revoke")))
                .await
                .unwrap();

            let requests = revoke_srv.await.unwrap();
            assert_eq!(requests.len(), 1);
            assert!(requests[0].contains("token=cf-refresh"));
            assert!(requests[0].contains("client_id=desktop-client-id"));
            assert!(
                !restarted
                    .secrets
                    .has(SERVICE_ID, CF_API_TOKEN_SECRET)
                    .unwrap()
            );
            assert!(restarted.cf_bearer().is_err());

            let after_restart = DesktopState::with_shared_store(store.clone()).unwrap();
            assert!(after_restart.cf_bearer().is_err());
            assert!(after_restart.cf_client_id.lock().unwrap().is_none());

            // Verify API-token-only disconnect also removes cf-api-token, and failed OAuth revoke propagates after local cleanup.
            after_restart
                .secrets
                .set(SERVICE_ID, CF_API_TOKEN_SECRET, "cf-api-tok-2")
                .unwrap();
            disconnect_cloudflare(&after_restart, None).await.unwrap();
            assert!(
                !after_restart
                    .secrets
                    .has(SERVICE_ID, CF_API_TOKEN_SECRET)
                    .unwrap()
            );

            let expired_access = Token::from_remaining(
                String::from("stale-access"),
                Some(String::from("cf-refresh-2")),
                0,
            );
            *after_restart.cf_token.lock().unwrap() = Some(expired_access);
            *after_restart.cf_client_id.lock().unwrap() = Some(String::from("desktop-client-2"));
            after_restart
                .secrets
                .set(SERVICE_ID, CF_API_TOKEN_SECRET, "cf-api-tok-3")
                .unwrap();

            let (fail_base, fail_srv) =
                spawn_mock_http(vec![("400 Bad Request", r#"{"error":"invalid_client"}"#)]).await;
            let err = disconnect_cloudflare(&after_restart, Some(&format!("{fail_base}/revoke")))
                .await
                .unwrap_err();
            assert!(err.contains("Provider revocation failed"));
            let fail_reqs = fail_srv.await.unwrap();
            assert_eq!(fail_reqs.len(), 1);
            assert!(fail_reqs[0].contains("token=cf-refresh-2"));
            assert!(fail_reqs[0].contains("client_id=desktop-client-2"));
            assert!(
                !after_restart
                    .secrets
                    .has(SERVICE_ID, CF_API_TOKEN_SECRET)
                    .unwrap()
            );
            assert!(after_restart.cf_bearer().is_err());
        });
    }

    #[test]
    fn expired_persisted_cf_refresh_token_survives_restart_for_revocation_only() {
        run_async(async {
            let store = Arc::new(MemoryStore::new());
            let expired_cf = serde_json::to_string(&StoredToken {
                secret: String::from("expired-access"),
                refresh_secret: Some(String::from("cf-refresh-expired")),
                expires_at_unix: now_unix_secs().saturating_sub(60),
                client_id: Some(String::from("desktop-client-expired")),
            })
            .unwrap();
            let expired_gh = serde_json::to_string(&StoredToken {
                secret: String::from("expired-gh-access"),
                refresh_secret: Some(String::from("gh-refresh-expired")),
                expires_at_unix: now_unix_secs().saturating_sub(60),
                client_id: None,
            })
            .unwrap();
            store.set(SERVICE_ID, CF_TOKEN_KEY, &expired_cf).unwrap();
            store.set(SERVICE_ID, GH_TOKEN_KEY, &expired_gh).unwrap();

            let restarted = DesktopState::with_shared_store(store.clone()).unwrap();

            // Access token is expired so API calls fail, while refresh token + client_id remain for revocation.
            assert!(restarted.cf_bearer().is_err());
            assert!(store.get(SERVICE_ID, CF_TOKEN_KEY).unwrap().is_some());
            {
                let cf_guard = restarted.cf_token.lock().unwrap();
                let tok = cf_guard
                    .as_ref()
                    .expect("expired CF session with refresh token should restore");
                assert!(tok.bearer().is_none());
                assert_eq!(tok.refresh_token(), Some("cf-refresh-expired"));
            }
            assert_eq!(
                restarted.cf_client_id.lock().unwrap().as_deref(),
                Some("desktop-client-expired")
            );

            // Expired GitHub tokens are still cleared on startup.
            assert!(restarted.gh_bearer().is_err());
            assert!(store.get(SERVICE_ID, GH_TOKEN_KEY).unwrap().is_none());

            let (revoke_base, revoke_srv) = spawn_mock_http(vec![("200 OK", "{}")]).await;
            disconnect_cloudflare(&restarted, Some(&format!("{revoke_base}/revoke")))
                .await
                .unwrap();

            let requests = revoke_srv.await.unwrap();
            assert_eq!(requests.len(), 1);
            assert!(requests[0].contains("token=cf-refresh-expired"));
            assert!(requests[0].contains("client_id=desktop-client-expired"));
            assert!(store.get(SERVICE_ID, CF_TOKEN_KEY).unwrap().is_none());
            assert!(restarted.cf_token.lock().unwrap().is_none());
            assert!(restarted.cf_client_id.lock().unwrap().is_none());

            // Expired Cloudflare records without a refresh token are still deleted at startup.
            let no_refresh_store = Arc::new(MemoryStore::new());
            let expired_cf_no_refresh = serde_json::to_string(&StoredToken {
                secret: String::from("expired-access-only"),
                refresh_secret: None,
                expires_at_unix: now_unix_secs().saturating_sub(60),
                client_id: Some(String::from("desktop-client-no-refresh")),
            })
            .unwrap();
            no_refresh_store
                .set(SERVICE_ID, CF_TOKEN_KEY, &expired_cf_no_refresh)
                .unwrap();
            let clean_state = DesktopState::with_shared_store(no_refresh_store.clone()).unwrap();
            assert!(clean_state.cf_bearer().is_err());
            assert!(clean_state.cf_token.lock().unwrap().is_none());
            assert!(
                no_refresh_store
                    .get(SERVICE_ID, CF_TOKEN_KEY)
                    .unwrap()
                    .is_none()
            );
        });
    }

    #[test]
    fn approval_gate_verifies_digest_and_window_labels() {
        assert!(is_approval_window_label("approve-1"));
        assert!(!is_approval_window_label("main"));
        assert!(!is_approval_window_label("approve-"));

        run_async(async {
            let gate = ApprovalGate::new();
            let ticket = gate.open(String::from(r#"{"action":"cf_deploy"}"#));
            let view = gate.view(&ticket.label).unwrap();
            assert!(!gate.answer_with_digest(&ticket.label, true, "deadbeef"));
            assert_eq!(gate.pending_count(), 1);
            assert!(gate.answer_with_digest(&ticket.label, true, &view.digest));
            assert!(ticket.receiver.await.unwrap());

            let cancelled = gate.open(String::from(r#"{"action":"cf_remove"}"#));
            gate.cancel(&cancelled.label);
            assert!(!cancelled.receiver.await.unwrap());
        });
    }

    #[test]
    fn files_and_state_store_enforce_traversal_and_atomic_writes() {
        assert_eq!(
            files::validate_save_name("assistwen-state.json", ALLOWED_SAVE_EXTENSIONS).unwrap(),
            "assistwen-state.json"
        );
        for bad in [
            "../escape.json",
            ".hidden.json",
            "malware.exe",
            "dir/file.json",
        ] {
            assert!(files::validate_save_name(bad, ALLOWED_SAVE_EXTENSIONS).is_err());
        }

        let dir = temp_dir("state");
        let target = dir.join("export.json");
        files::write_atomic(&target, br#"{"ok":true}"#).unwrap();
        assert_eq!(fs::read(&target).unwrap(), br#"{"ok":true}"#);

        let store = StateStore::new(dir.join(STATE_FILENAME));
        store
            .save(r#"{"workspace":"https://assistwen-spire.example.workers.dev"}"#)
            .unwrap();
        assert!(
            store
                .load()
                .unwrap()
                .unwrap()
                .contains("assistwen-spire.example.workers.dev")
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn oauth_provider_input_blocks_insecure_and_private_urls() {
        let bad = OAuthProviderInput {
            name: String::from("Mock"),
            authorize_url: String::from("http://127.0.0.1/auth"),
            token_url: String::from("https://auth.example.com/token"),
            revoke_url: None,
            client_id: String::from("client-1"),
            scope: String::from("read"),
            denied_codes: vec![],
            default_expires_in: None,
        };
        assert!(bad.into_provider().is_err());

        let good = OAuthProviderInput {
            name: String::from("Example"),
            authorize_url: String::from("https://auth.example.com/authorize"),
            token_url: String::from("https://auth.example.com/token"),
            revoke_url: Some(String::from("https://auth.example.com/revoke")),
            client_id: String::from("client-1"),
            scope: String::from("openid"),
            denied_codes: vec![],
            default_expires_in: Some(1800),
        };
        let provider = good.into_provider().unwrap();
        assert_eq!(provider.default_expires_in, 1800);
        assert_eq!(provider.denied_codes, vec![String::from("access_denied")]);
    }

    #[test]
    fn mock_servers_verify_oauth_pkce_cloudflare_and_github_core_delegation() {
        run_async(async {
            let http = reqwest::Client::new();

            // 1. Mock OAuth loopback PKCE code exchange
            let (oauth_base, oauth_srv) = spawn_mock_http(vec![(
                "200 OK",
                r#"{"access_token":"pkce-tok","refresh_token":"pkce-ref","expires_in":900}"#,
            )])
            .await;
            let provider = Provider {
                token_url: format!("{oauth_base}/token"),
                revoke_url: None,
                ..Provider::cloudflare("public-client-id")
            };
            let flow = Flow::begin(provider, APP_NAME).await.unwrap();
            let parsed = url::Url::parse(&flow.url).unwrap();
            let state_param = parsed
                .query_pairs()
                .find_map(|(k, v)| (k == "state").then(|| v.into_owned()))
                .unwrap();
            let redirect = parsed
                .query_pairs()
                .find_map(|(k, v)| (k == "redirect_uri").then(|| v.into_owned()))
                .unwrap();
            let redirect_url = url::Url::parse(&redirect).unwrap();
            let port = redirect_url.port().unwrap();

            let (_tx, cancel_rx) = oneshot::channel();
            let browser = async {
                let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
                    .await
                    .unwrap();
                let req = format!(
                    "GET /callback?code=auth-code-123&state={state_param} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
                );
                stream.write_all(req.as_bytes()).await.unwrap();
                let mut resp = String::new();
                stream.read_to_string(&mut resp).await.unwrap();
                assert!(resp.starts_with("HTTP/1.1 200 OK"));
            };
            let (token_res, ()) = tokio::join!(
                flow.finish(&http, Duration::from_secs(5), cancel_rx),
                browser
            );
            let tok = token_res.unwrap();
            assert_eq!(tok.bearer(), Some("pkce-tok"));
            assert_eq!(oauth_srv.await.unwrap().len(), 1);

            // 2. Mock Cloudflare API accounts lookup
            let (cf_base, cf_srv) = spawn_mock_http(vec![(
                "200 OK",
                r#"{"success":true,"errors":[],"result":[{"id":"0123456789abcdef0123456789abcdef","name":"Test Account"}],"result_info":{"total_pages":1}}"#,
            )])
            .await;
            let cf_api = cloudflare::Api::with_base(&http, &cf_base, "cf-bearer-secret");
            let accounts = cf_api.accounts().await.unwrap();
            assert_eq!(accounts.len(), 1);
            assert_eq!(accounts[0].name, "Test Account");
            assert_eq!(cf_srv.await.unwrap().len(), 1);

            // 3. Mock GitHub Device Flow + viewer_login
            let (gh_base, gh_srv) = spawn_mock_http(vec![
                (
                    "200 OK",
                    r#"{"device_code":"dev-code","user_code":"ABCD-1234","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#,
                ),
                ("200 OK", r#"{"access_token":"ghu_mocktoken","expires_in":28800}"#),
                ("200 OK", r#"{"login":"octocat"}"#),
            ])
            .await;
            let gh_auth = GitHubAuth::new();
            let prompt = gh_auth
                .start(
                    &http,
                    &format!("{gh_base}/login/device/code"),
                    "Iv1.mockclient",
                )
                .await
                .unwrap();
            assert_eq!(prompt.user_code, "ABCD-1234");
            let poll = gh_auth
                .poll(
                    &http,
                    &format!("{gh_base}/login/oauth/access_token"),
                    "Iv1.mockclient",
                )
                .await
                .unwrap();
            assert_eq!(poll, PollStatus::Authorized);
            let gh_bearer = gh_auth.bearer().unwrap();
            let gh_api = github::Api::with_base(&http, &gh_base, &gh_bearer);
            assert_eq!(gh_api.viewer_login().await.unwrap(), "octocat");
            assert_eq!(gh_srv.await.unwrap().len(), 3);
        });
    }
}
