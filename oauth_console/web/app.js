(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  let sessionId = null;
  let pollTimer = null;
  let lastEventCount = 0;

  async function request(path, options = {}) {
    const response = await fetch(path, { cache: "no-store", ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }

  function setPill(text, kind = "neutral") {
    const pill = $("status-pill");
    pill.textContent = text;
    pill.className = `pill ${kind}`;
  }

  function setHealth(text, kind = "neutral") {
    const pill = $("health");
    pill.textContent = text;
    pill.className = `pill ${kind}`;
  }

  function showError(error) {
    $("message").textContent = error instanceof Error ? error.message : String(error);
  }

  function renderLogs(events) {
    const root = $("logs");
    if (!events || !events.length) {
      root.innerHTML = '<div class="empty">暂无日志</div>';
      return;
    }
    root.textContent = "";
    for (const event of events) {
      const row = document.createElement("div");
      row.className = `log-line ${event.level === "error" ? "log-error" : ""}`;
      const time = document.createElement("span");
      time.className = "log-time";
      time.textContent = String(event.timestamp || "").replace("T", " ").replace("+00:00", "");
      const stage = document.createElement("span");
      stage.className = "log-stage";
      stage.textContent = event.stage || "";
      const message = document.createElement("span");
      message.className = "log-message";
      const data = event.data && Object.keys(event.data).length ? ` · ${JSON.stringify(event.data)}` : "";
      message.textContent = `${event.message || ""}${data}`;
      row.append(time, stage, message);
      root.appendChild(row);
    }
    root.scrollTop = root.scrollHeight;
  }

  function renderSession(session) {
    sessionId = session.id || sessionId;
    $("session-id").textContent = sessionId ? `session ${sessionId.slice(0, 12)}` : "未启动";
    const status = session.status || "queued";
    const kind = status === "success" ? "success" : (status === "error" || status === "stopped" ? status : (status.startsWith("waiting") || status === "running" ? "running" : "neutral"));
    const labels = { queued: "排队中", running: "运行中", waiting_totp: "等待 TOTP", waiting_sms: "等待短信", success: "成功", error: "错误", stopped: "已停止" };
    setPill(labels[status] || status, kind);
    $("stage").textContent = session.stage || "—";
    $("message").textContent = session.message || "";
    $("stop").disabled = !["queued", "running", "waiting_totp", "waiting_sms"].includes(status);
    $("start").disabled = ["queued", "running", "waiting_totp", "waiting_sms"].includes(status);
    const counts = session.counts || {};
    $("count-credentials").textContent = counts.credentials ?? "—";
    $("count-active").textContent = counts.active ?? "—";
    $("count-codex").textContent = counts.codex ?? "—";

    const totpGate = $("gate-totp");
    const smsGate = $("gate-sms");
    totpGate.classList.toggle("hidden", status !== "waiting_totp");
    smsGate.classList.toggle("hidden", status !== "waiting_sms");
    if (status === "waiting_totp") {
      $("totp-code").textContent = session.totp_code || "——";
      $("totp-remaining").textContent = session.totp_seconds_remaining ? `剩余 ${session.totp_seconds_remaining}s` : "";
    }
    renderLogs(session.events || []);
    lastEventCount = (session.events || []).length;
  }

  async function poll() {
    if (!sessionId) return;
    try {
      const data = await request(`/api/sessions/${encodeURIComponent(sessionId)}`);
      renderSession(data.session);
      if (["success", "error", "stopped"].includes(data.session.status)) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    } catch (error) {
      showError(error);
    }
  }

  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(poll, 700);
    poll();
  }

  async function checkHealth() {
    try {
      const data = await request("/api/health");
      setHealth(`本地服务正常 · v${data.version}`, "success");
    } catch (error) {
      setHealth("本地服务不可用", "error");
    }
  }

  function formPayload() {
    const cdp = $("cdp-port").value.trim();
    return {
      profile_id: $("profile-id").value.trim(),
      cdp_port: cdp ? Number(cdp) : null,
      account_file: $("account-file").value.trim(),
      account_index: Number($("account-index").value || 0),
      country: $("country").value.trim().toUpperCase(),
      phone: $("phone").value.trim(),
      channel: $("channel").value,
      cpa_url: $("cpa-url").value.trim(),
      auto_totp: $("auto-totp").checked,
      keep_browser_targets: $("keep-target").checked
    };
  }

  $("run-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const data = await request("/api/sessions", { method: "POST", body: JSON.stringify(formPayload()) });
      renderSession(data.session);
      startPolling();
    } catch (error) { showError(error); }
  });

  $("stop").addEventListener("click", async () => {
    if (!sessionId) return;
    try { await request(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, { method: "POST", body: "{}" }); await poll(); }
    catch (error) { showError(error); }
  });

  async function submitGate(kind, code) {
    if (!sessionId || !code) return;
    try {
      await request(`/api/sessions/${encodeURIComponent(sessionId)}/${kind}`, { method: "POST", body: JSON.stringify({ code }) });
      if (kind === "sms") $("sms-code").value = "";
      await poll();
    } catch (error) { showError(error); }
  }
  $("submit-totp").addEventListener("click", () => submitGate("totp", $("totp-code").textContent.trim()));
  $("refresh-totp").addEventListener("click", poll);
  $("submit-sms").addEventListener("click", () => submitGate("sms", $("sms-code").value.trim()));
  $("sms-code").addEventListener("keydown", (event) => { if (event.key === "Enter") $("submit-sms").click(); });

  $("discover").addEventListener("click", async () => {
    const profile = encodeURIComponent($("profile-id").value.trim());
    const port = $("cdp-port").value.trim();
    const query = `?profile_id=${profile}${port ? `&cdp_port=${encodeURIComponent(port)}` : ""}`;
    const output = $("discover-output");
    try {
      const data = await request(`/api/status${query}`);
      output.textContent = JSON.stringify(data.endpoints, null, 2);
      output.classList.remove("hidden");
    } catch (error) { output.textContent = error.message; output.classList.remove("hidden"); }
  });

  checkHealth();
})();
