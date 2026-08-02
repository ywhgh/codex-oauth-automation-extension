(() => {
  const $ = (id) => document.getElementById(id);
  const labels = {
    has_email: "邮箱输入框",
    has_password: "密码输入框",
    has_totp: "身份验证器输入框",
    has_phone: "手机验证",
    is_callback: "OAuth 回调页",
    has_sms_option: "短信选项",
    has_whatsapp_option: "WhatsApp 选项"
  };
  async function consoleHealth() {
    try {
      const response = await fetch("http://127.0.0.1:8765/api/health", { cache: "no-store" });
      const data = await response.json();
      $("console-status").textContent = data.ok ? `本地控制台正常 · v${data.version}` : "本地控制台返回异常";
    } catch (_) {
      $("console-status").textContent = "本地控制台未启动（可点击打开）";
    }
  }
  async function pageState() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabId = tabs[0]?.id;
    if (tabId === undefined) return;
    chrome.runtime.sendMessage({ type: "get-state", tabId }, (response) => {
      const state = response?.state;
      if (!state) { $("page-summary").textContent = "当前页面没有可用脱敏状态"; return; }
      $("page-summary").textContent = `${state.host}${state.path}`;
      const flags = $("flags"); flags.textContent = "";
      for (const [key, label] of Object.entries(labels)) if (state[key]) {
        const tag = document.createElement("span"); tag.className = "flag"; tag.textContent = label; flags.appendChild(tag);
      }
    });
  }
  $("refresh").addEventListener("click", () => { consoleHealth(); pageState(); });
  $("open-console").addEventListener("click", () => chrome.runtime.sendMessage({ type: "open-console" }));
  consoleHealth(); pageState();
})();
