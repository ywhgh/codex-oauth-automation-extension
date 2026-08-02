const latestByTab = new Map();
const CONSOLE_EVENT_URL = "http://127.0.0.1:8765/api/extension/event";

function sanitize(payload, tabId) {
  return {
    session_id: "",
    tab_id: Number.isInteger(tabId) ? tabId : null,
    host: String(payload.host || "").slice(0, 120),
    path: String(payload.path || "").slice(0, 240),
    has_email: Boolean(payload.has_email),
    has_password: Boolean(payload.has_password),
    has_totp: Boolean(payload.has_totp),
    has_phone: Boolean(payload.has_phone),
    is_callback: Boolean(payload.is_callback),
    has_sms_option: Boolean(payload.has_sms_option),
    has_whatsapp_option: Boolean(payload.has_whatsapp_option),
    title: String(payload.title || "").slice(0, 160)
  };
}

async function forwardToConsole(payload) {
  try {
    await fetch(CONSOLE_EVENT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch (_) {
    // The extension remains usable when the local console is not running.
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "page-state") {
    const payload = sanitize(message, sender.tab?.id);
    if (sender.tab?.id !== undefined) latestByTab.set(sender.tab.id, payload);
    void forwardToConsole(payload);
    sendResponse({ ok: true });
    return true;
  }
  if (message?.type === "get-state") {
    sendResponse({ ok: true, state: latestByTab.get(message.tabId) || null });
    return false;
  }
  if (message?.type === "open-console") {
    chrome.tabs.create({ url: "http://127.0.0.1:8765/" });
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => latestByTab.delete(tabId));
