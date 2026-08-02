from __future__ import annotations

import json
import re
import urllib.parse
from typing import Any, Iterable

from .cdp import CdpConnection


_CONTINUE_LABELS = ("Continue", "继续")
_AUTH_LABELS = ("Allow", "Authorize", "Confirm", "Accept", "同意", "接受", "确认")


def _q(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def snapshot(page: CdpConnection) -> dict[str, Any]:
    script = r"""
    (() => {
      const visible = (e) => {
        if (!e) return false;
        const s = getComputedStyle(e), r = e.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };
      const text = (e) => (e.innerText || e.getAttribute('aria-label') || e.getAttribute('title') || '').trim();
      const inputs = [...document.querySelectorAll('input')].filter(visible).map(e => ({
        type: e.type || '', name: e.name || '', autocomplete: e.autocomplete || '',
        placeholder: e.placeholder || '', aria: e.getAttribute('aria-label') || '',
        value_present: Boolean(e.value), checked: Boolean(e.checked),
        radio_value: e.type === 'radio' ? (e.value || '') : ''
      }));
      const selects = [...document.querySelectorAll('select')].filter(visible).map(e => ({
        name: e.name || '', aria: e.getAttribute('aria-label') || '',
        selected: e.value || '', options: [...e.options].slice(0, 30).map(o => ({value: o.value || '', text: (o.textContent || '').trim()}))
      }));
      const buttons = [...document.querySelectorAll('button,[role=button],a')].filter(visible).map(e => ({
        text: text(e).slice(0, 160), disabled: Boolean(e.disabled),
        href: e.tagName === 'A' ? (e.href || '') : ''
      })).filter(e => e.text || e.href).slice(0, 80);
      return {
        title: document.title || '', url: location.href, path: location.pathname,
        body: (document.body?.innerText || '').slice(0, 12000), inputs, selects, buttons
      };
    })()
    """
    value = page.evaluate(script)
    return value if isinstance(value, dict) else {}


def visible_input_exists(state: dict[str, Any], selector_type: str) -> bool:
    return any(str(item.get("type")) == selector_type for item in state.get("inputs", []))


def _set_value_script(selector: str, value: str) -> str:
    return f"""
    (() => {{
      const e = document.querySelector({_q(selector)});
      if (!e) return false;
      const proto = e.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(e, {_q(value)}); else e.value = {_q(value)};
      e.dispatchEvent(new Event('input', {{bubbles: true}}));
      e.dispatchEvent(new Event('change', {{bubbles: true}}));
      e.focus();
      return true;
    }})()
    """


def fill(page: CdpConnection, selector: str, value: str) -> bool:
    return bool(page.evaluate(_set_value_script(selector, value)))


def set_select(page: CdpConnection, selector: str, value: str) -> bool:
    return fill(page, selector, value)


def click_selector(page: CdpConnection, selector: str) -> bool:
    script = f"""
    (() => {{
      const e = document.querySelector({_q(selector)});
      if (!e) return false;
      const s = getComputedStyle(e), r = e.getBoundingClientRect();
      if (s.display === 'none' || s.visibility === 'hidden' || r.width <= 0 || r.height <= 0 || e.disabled) return false;
      e.click(); return true;
    }})()
    """
    return bool(page.evaluate(script))


def click_label(page: CdpConnection, labels: Iterable[str], *, allow_links: bool = True) -> str | None:
    label_json = json.dumps(list(labels), ensure_ascii=False)
    tags = "button,[role=button],a" if allow_links else "button,[role=button]"
    script = f"""
    (() => {{
      const wanted = {label_json}.map(x => String(x).trim().toLowerCase());
      const visible = e => {{ const s=getComputedStyle(e),r=e.getBoundingClientRect(); return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0; }};
      const text = e => (e.innerText || e.getAttribute('aria-label') || e.getAttribute('title') || '').trim();
      for (const e of [...document.querySelectorAll('{tags}')]) {{
        const t = text(e), low = t.toLowerCase();
        if (visible(e) && !e.disabled && wanted.some(w => low === w || low.includes(w))) {{ e.click(); return t; }}
      }}
      return '';
    }})()
    """
    value = page.evaluate(script)
    return str(value) if value else None


def click_continue(page: CdpConnection) -> str | None:
    return click_label(page, _CONTINUE_LABELS)


def click_authorize(page: CdpConnection) -> str | None:
    return click_label(page, _AUTH_LABELS)


def extract_authorization_url(state: dict[str, Any]) -> str | None:
    candidates: list[str] = []
    for button in state.get("buttons", []):
        href = str(button.get("href") or "")
        if href:
            candidates.append(href)
    # The CPA UI may render the link in an input/textarea rather than an anchor.
    # Values are returned only in memory and are never placed in event logs.
    candidates.extend(str(value) for value in state.get("_candidate_values", []) if value)
    for candidate in candidates:
        parsed = urllib.parse.urlsplit(candidate)
        if parsed.hostname == "auth.openai.com" and parsed.query:
            query = urllib.parse.parse_qs(parsed.query)
            if query.get("state"):
                return candidate
    return None


def extract_authorization_url_from_page(page: CdpConnection) -> str | None:
    script = r"""
    (() => {
      const values = [];
      for (const e of [...document.querySelectorAll('input,textarea')]) {
        const value = e.value || e.textContent || '';
        if (value.includes('auth.openai.com')) values.push(value);
      }
      for (const e of [...document.querySelectorAll('a')]) {
        if ((e.href || '').includes('auth.openai.com')) values.push(e.href);
      }
      const body = document.body?.innerText || '';
      const matches = body.match(/https?:\/\/auth\.openai\.com[^\s"'<>]+/g) || [];
      values.push(...matches);
      return values;
    })()
    """
    values = page.evaluate(script)
    if not isinstance(values, list):
        return None
    for candidate in values:
        if not isinstance(candidate, str):
            continue
        candidate = candidate.strip().rstrip(")]}>,;")
        parsed = urllib.parse.urlsplit(candidate)
        if parsed.hostname == "auth.openai.com" and urllib.parse.parse_qs(parsed.query).get("state"):
            return candidate
    return None


def set_phone_country(page: CdpConnection, country: str) -> bool:
    script = f"""
    (() => {{
      const selectors = ['select[name*=country i]', 'select[aria-label*=country i]', 'select'];
      for (const selector of selectors) {{
        for (const e of [...document.querySelectorAll(selector)]) {{
          const s=getComputedStyle(e),r=e.getBoundingClientRect();
          if (s.display==='none'||s.visibility==='hidden'||r.width<=0||r.height<=0) continue;
          const options=[...e.options].map(o=>o.value);
          if (options.includes({_q(country)})) {{
            const d=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value');
            if (d && d.set) d.set.call(e, {_q(country)}); else e.value={_q(country)};
            e.dispatchEvent(new Event('input',{{bubbles:true}}));
            e.dispatchEvent(new Event('change',{{bubbles:true}}));
            return true;
          }}
        }}
      }}
      return false;
    }})()
    """
    return bool(page.evaluate(script))


def select_phone_channel(page: CdpConnection, channel: str) -> bool:
    if channel not in {"sms", "whatsapp"}:
        raise ValueError("channel must be sms or whatsapp")
    return click_selector(page, f'input[type="radio"][value="{channel}"]')


def phone_input_selector() -> str:
    return 'input[name="__reservedForPhoneNumberInput_tel"],input[type="tel"]'


def callback_input_selector() -> str:
    return 'input[placeholder*="localhost:1455/auth/callback"],textarea[placeholder*="localhost:1455/auth/callback"],input[name*="callback" i],textarea[name*="callback" i]'


def fill_callback_url(page: CdpConnection, callback_url: str) -> bool:
    if fill(page, callback_input_selector(), callback_url):
        return True
    script = f"""
    (() => {{
      const visible = e => {{ const s=getComputedStyle(e),r=e.getBoundingClientRect(); return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0; }};
      const nodes = [...document.querySelectorAll('input,textarea')].filter(visible);
      const e = nodes.find(x => /callback|localhost:1455/i.test((x.placeholder||'')+' '+(x.name||''))) || nodes.find(x => x.type !== 'password');
      if (!e) return false;
      const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const d = Object.getOwnPropertyDescriptor(proto, 'value');
      if (d && d.set) d.set.call(e, {_q(callback_url)}); else e.value = {_q(callback_url)};
      e.dispatchEvent(new Event('input',{{bubbles:true}})); e.dispatchEvent(new Event('change',{{bubbles:true}}));
      return true;
    }})()
    """
    return bool(page.evaluate(script))


def is_callback_url(url: str) -> bool:
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "http" or parsed.hostname not in {"localhost", "127.0.0.1"} or parsed.path != "/auth/callback":
        return False
    query = urllib.parse.parse_qs(parsed.query)
    return bool(query.get("code") and query.get("state"))


def callback_parts(url: str) -> tuple[str, str] | None:
    if not is_callback_url(url):
        return None
    query = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
    return query["code"][0], query["state"][0]


def is_phone_add_step(state: dict[str, Any]) -> bool:
    path = str(state.get("path") or "")
    body = str(state.get("body") or "").lower()
    return path.endswith("/add-phone") or (
        any(item.get("type") == "tel" for item in state.get("inputs", []))
        and any(word in body for word in ("phone number", "whatsapp", "text message", "短信", "手机"))
    )


def is_phone_verification_step(state: dict[str, Any]) -> bool:
    path = str(state.get("path") or "")
    body = str(state.get("body") or "").lower()
    has_code = any(item.get("name") == "code" or item.get("autocomplete") == "one-time-code" for item in state.get("inputs", []))
    return path.endswith("/phone-verification") or (has_code and any(word in body for word in ("phone", "text message", "whatsapp", "短信", "手机")))


def is_totp_step(state: dict[str, Any]) -> bool:
    body = str(state.get("body") or "").lower()
    path = str(state.get("path") or "").lower()
    has_code = any(item.get("autocomplete") == "one-time-code" or item.get("name") == "code" for item in state.get("inputs", []))
    if not has_code or is_phone_verification_step(state):
        return False
    return any(word in body + " " + path for word in ("authenticator", "one-time", "verification code", "身份验证器", "一次性验证码", "mfa", "totp"))


def has_email_input(state: dict[str, Any]) -> bool:
    return any(item.get("type") == "email" for item in state.get("inputs", []))


def has_password_input(state: dict[str, Any]) -> bool:
    return any(item.get("type") == "password" for item in state.get("inputs", []))


def current_url(state: dict[str, Any]) -> str:
    return str(state.get("url") or "")


def auth_file_counts(body: str) -> dict[str, int]:
    result: dict[str, int] = {}
    patterns = {
        "credentials": r"(\d+)\s+credentials",
        "active": r"(\d+)\s+active",
        "codex": r"(\d+)\s+codex",
    }
    for key, pattern in patterns.items():
        match = re.search(pattern, body, re.I)
        if match:
            result[key] = int(match.group(1))
    return result
