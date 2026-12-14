fn main() {
    let attributes = tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "secret_has",
            "secret_set",
            "secret_delete",
            "secret_clear_all",
            "approve_ready",
            "approve_answer",
            "cf_connect",
            "cf_disconnect",
            "cf_accounts",
            "cf_deploy",
            "cf_remove",
            "gh_device_start",
            "gh_device_poll",
            "gh_disconnect",
            "gh_orgs",
            "gh_create_repo",
            "oauth_loopback_start",
            "oauth_loopback_wait",
            "oauth_disconnect",
            "save_download",
            "state_load",
            "state_save",
        ]),
    );
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
