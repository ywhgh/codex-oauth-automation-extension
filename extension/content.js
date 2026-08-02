(() => {
  "use strict";
  let lastFingerprint = "";

  function visible(element) {
    if (!element) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
  }

  function inspect() {
    const url = new URL(location.href);
    const inputs = [...document.querySelectorAll("input")].filter(visible);
    const body = (document.body?.innerText || "").toLowerCase();
    const payload = {
      type: "page-state",
      host: location.hostname,
      path: location.pathname,
      title: (document.title || "").slice(0, 160),
      has_email: inputs.some((e) => e.type === "email"),
      has_password: inputs.some((e) => e.type === "password"),
      has_totp: inputs.some((e) => e.autocomplete === "one-time-code" || e.name === "code") && /authenticator|one-time|mfa|身份验证器|一次性验证码/i.test(body),
      has_phone: inputs.some((e) => e.type === "tel") || /phone number|phone verification|手机验证|短信|whatsapp/i.test(body),
      is_callback: url.pathname === "/auth/callback" && url.searchParams.has("code") && url.searchParams.has("state"),
      has_sms_option: Boolean(document.querySelector('input[type="radio"][value="sms"]')),
      has_whatsapp_option: Boolean(document.querySelector('input[type="radio"][value="whatsapp"]'))
    };
    const fingerprint = JSON.stringify(payload);
    if (fingerprint === lastFingerprint) return;
    lastFingerprint = fingerprint;
    chrome.runtime.sendMessage(payload).catch(() => {});
  }

  inspect();
  const observer = new MutationObserver(inspect);
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "aria-hidden"] });
  setInterval(inspect, 1200);
})();
