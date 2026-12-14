(function () {
  const invoke = window.__TAURI__?.core?.invoke;
  let currentDigest = "";

  async function loadPrompt() {
    if (!invoke) return;
    try {
      const view = await invoke("approve_ready");
      currentDigest = view.digest;
      document.getElementById("digestPill").textContent = `SHA-256: ${view.digest.slice(0, 16)}...`;
      document.getElementById("payloadBox").textContent = view.payload;
    } catch (err) {
      document.getElementById("approveError").textContent = String(err);
    }
  }

  async function answer(approved) {
    if (!invoke) return;
    try {
      await invoke("approve_answer", { approved, digest: currentDigest });
    } catch (err) {
      document.getElementById("approveError").textContent = String(err);
    }
  }

  document.getElementById("approveBtn").addEventListener("click", () => void answer(true));
  document.getElementById("denyBtn").addEventListener("click", () => void answer(false));
  void loadPrompt();
})();
