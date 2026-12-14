(function () {
  const invoke = window.__TAURI__?.core?.invoke;
  const KEYS = ["link-hmac-secret", "cf-api-token", "oauth-client-secret", "imap-app-password"];
  const $ = (id) => document.getElementById(id);

  function setStatus(msg) {
    const el = $("statusLine");
    if (el) el.textContent = msg;
  }

  async function refreshSecrets() {
    if (!invoke) {
      $("keyringSummary").textContent = "Tauri IPC unavailable";
      return;
    }
    const grid = $("secretGrid");
    grid.replaceChildren();
    let present = 0;
    for (const key of KEYS) {
      let has = false;
      try {
        has = await invoke("secret_has", { key });
      } catch (err) {
        setStatus(String(err));
      }
      if (has) present += 1;
      const chip = document.createElement("span");
      chip.className = "pill";
      chip.textContent = `${key}: ${has ? "stored" : "unset"}`;
      grid.appendChild(chip);
    }
    $("keyringSummary").textContent = `${present}/${KEYS.length} stored`;
  }

  $("secretSaveBtn").addEventListener("click", async () => {
    const key = $("secretKey").value;
    const value = $("secretVal").value;
    try {
      await invoke("secret_set", { key, value });
      $("secretVal").value = "";
      setStatus(`Saved ${key} to OS keyring`);
      await refreshSecrets();
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("secretDeleteBtn").addEventListener("click", async () => {
    const key = $("secretKey").value;
    try {
      await invoke("secret_delete", { key });
      setStatus(`Deleted ${key} from OS keyring`);
      await refreshSecrets();
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("ghStartBtn").addEventListener("click", async () => {
    const clientId = $("ghClientId").value.trim();
    try {
      const prompt = await invoke("gh_device_start", { clientId });
      const box = $("ghPrompt");
      box.classList.remove("hidden");
      box.textContent = `Open ${prompt.verificationUri} and enter code: ${prompt.userCode}`;
      $("ghStatus").textContent = "Awaiting authorization";
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("ghPollBtn").addEventListener("click", async () => {
    const clientId = $("ghClientId").value.trim();
    try {
      const res = await invoke("gh_device_poll", { clientId });
      $("ghStatus").textContent = res.status || "Updated";
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("ghDisconnectBtn").addEventListener("click", async () => {
    try {
      await invoke("gh_disconnect");
      $("ghStatus").textContent = "Signed out";
      $("ghPrompt").classList.add("hidden");
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("cfConnectBtn").addEventListener("click", async () => {
    const clientId = $("cfClientId").value.trim();
    try {
      await invoke("cf_connect", { clientId });
      $("cfStatus").textContent = "Connected (OAuth)";
      setStatus("Connected Cloudflare OAuth");
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("cfAccountsBtn").addEventListener("click", async () => {
    try {
      const accounts = await invoke("cf_accounts");
      const out = $("cfOutput");
      out.classList.remove("hidden");
      out.textContent = JSON.stringify(accounts, null, 2);
      $("cfStatus").textContent = `${accounts.length} account(s)`;
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("cfDisconnectBtn").addEventListener("click", async () => {
    try {
      await invoke("cf_disconnect");
      $("cfStatus").textContent = "Disconnected";
      $("cfOutput").classList.add("hidden");
      setStatus("Disconnected Cloudflare OAuth and cleared cf-api-token");
      await refreshSecrets();
    } catch (err) {
      $("cfStatus").textContent = "Disconnected locally";
      $("cfOutput").classList.add("hidden");
      setStatus(String(err));
      await refreshSecrets();
    }
  });

  $("saveStateBtn").addEventListener("click", async () => {
    try {
      const payload = JSON.stringify({ workspace: $("stateNote").value.trim() });
      await invoke("state_save", { stateJson: payload });
      setStatus("Saved local state");
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("loadStateBtn").addEventListener("click", async () => {
    try {
      const raw = await invoke("state_load");
      if (raw) {
        const parsed = JSON.parse(raw);
        $("stateNote").value = parsed.workspace || "";
        setStatus("Loaded local state");
      } else {
        setStatus("No saved state yet");
      }
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("exportStateBtn").addEventListener("click", async () => {
    try {
      const payload = JSON.stringify({ workspace: $("stateNote").value.trim() }, null, 2);
      const bytes = Array.from(new TextEncoder().encode(payload));
      const savedPath = await invoke("save_download", { name: "assistwen-state.json", bytes });
      setStatus(`Exported to ${savedPath}`);
    } catch (err) {
      setStatus(String(err));
    }
  });

  void refreshSecrets();
})();
