from __future__ import annotations

import json
import re
import threading
import time
import urllib.parse
import uuid
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .accounts import AccountRecord, select_account
from .adspower import AdsPowerDiscovery
from .cdp import (
    BrowserConnection,
    CdpConnection,
    CdpEndpoint,
    TargetInfo,
    browser_connection,
    list_targets,
    page_connection,
    wait_for_targets,
)
from .config import Settings
from .dom import (
    auth_file_counts,
    callback_parts,
    click_authorize,
    click_continue,
    current_url,
    extract_authorization_url_from_page,
    fill,
    fill_callback_url,
    has_email_input,
    has_password_input,
    is_callback_url,
    is_phone_add_step,
    is_phone_verification_step,
    is_totp_step,
    phone_input_selector,
    select_phone_channel,
    set_phone_country,
    snapshot,
)
from .redact import safe_exception, safe_url
from .totp import seconds_remaining, totp


class FlowStopped(RuntimeError):
    pass


@dataclass(slots=True)
class FlowEvent:
    timestamp: str
    level: str
    stage: str
    message: str
    data: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {
            "timestamp": self.timestamp,
            "level": self.level,
            "stage": self.stage,
            "message": self.message,
            "data": self.data,
        }


class FlowSession:
    def __init__(self, session_id: str, settings: Settings):
        self.id = session_id
        self.settings = settings
        self.created_at = time.time()
        self.status = "queued"
        self.stage = "queued"
        self.message = "等待启动"
        self._events: deque[FlowEvent] = deque(maxlen=600)
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._gate_event = threading.Event()
        self._gate_kind: str | None = None
        self._gate_code: str | None = None
        self._gate_secret: str | None = None
        self._thread: threading.Thread | None = None
        self._exception: str | None = None
        self._account_index = settings.account_index
        self._totp_display: str | None = None
        self._last_counts: dict[str, int] = {}

    def attach_thread(self, thread: threading.Thread) -> None:
        self._thread = thread

    def stop(self) -> None:
        self._stop.set()
        self._gate_event.set()
        with self._lock:
            if self.status not in {"success", "error", "stopped"}:
                self.status = "stopped"
                self.stage = "stopped"
                self.message = "已停止"
        self.log("info", "stopped", "用户停止流程")

    def check_stop(self) -> None:
        if self._stop.is_set():
            raise FlowStopped("flow stopped")

    def log(self, level: str, stage: str, message: str, **data: Any) -> None:
        event = FlowEvent(
            timestamp=datetime.now(timezone.utc).isoformat(timespec="seconds"),
            level=level,
            stage=stage,
            message=message,
            data=data,
        )
        with self._lock:
            self.stage = stage
            self.message = message
            self._events.append(event)
            if self.settings.log_path:
                self._append_log(event)

    def _append_log(self, event: FlowEvent) -> None:
        path = Path(self.settings.log_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(event.as_dict(), ensure_ascii=False) + "\n")

    def set_status(self, status: str, stage: str, message: str) -> None:
        with self._lock:
            self.status = status
            self.stage = stage
            self.message = message

    def wait_for_code(self, kind: str, secret: str | None = None) -> str:
        if kind not in {"totp", "sms"}:
            raise ValueError("unsupported manual gate")
        with self._lock:
            self._gate_kind = kind
            self._gate_code = None
            self._gate_secret = secret if kind == "totp" else None
            self._totp_display = totp(secret) if kind == "totp" and secret else None
            self.status = "waiting_totp" if kind == "totp" else "waiting_sms"
            self.stage = "totp" if kind == "totp" else "sms"
            self.message = "请在控制台确认身份验证器验证码" if kind == "totp" else "请输入手机短信验证码"
        self.log("info", self.stage, self.message)
        while not self._gate_event.wait(0.5):
            self.check_stop()
            if kind == "totp" and secret:
                with self._lock:
                    self._totp_display = totp(secret)
        self.check_stop()
        with self._lock:
            code = self._gate_code
            self._gate_code = None
            self._gate_kind = None
            self._gate_secret = None
            self._totp_display = None
            self._gate_event.clear()
        if not code:
            raise FlowStopped("manual verification cancelled")
        return code

    def submit_code(self, kind: str, code: str) -> bool:
        if kind not in {"totp", "sms"}:
            return False
        value = str(code or "").strip()
        if not re.fullmatch(r"\d{6,8}", value):
            raise ValueError("验证码应为 6-8 位数字")
        with self._lock:
            if self._gate_kind != kind or self.status not in {"waiting_totp", "waiting_sms"}:
                return False
            self._gate_code = value
            self._gate_event.set()
        return True

    def snapshot(self, *, include_events: bool = True) -> dict[str, Any]:
        with self._lock:
            data: dict[str, Any] = {
                "id": self.id,
                "status": self.status,
                "stage": self.stage,
                "message": self.message,
                "account_index": self._account_index,
                "created_at": self.created_at,
                "totp_waiting": self._gate_kind == "totp",
                "sms_waiting": self._gate_kind == "sms",
                "totp_code": self._totp_display if self._gate_kind == "totp" else None,
                "totp_seconds_remaining": seconds_remaining() if self._gate_kind == "totp" else None,
                "counts": dict(self._last_counts),
                "error": self._exception,
            }
            if include_events:
                data["events"] = [event.as_dict() for event in self._events]
            return data

    def set_counts(self, counts: dict[str, int]) -> None:
        with self._lock:
            self._last_counts = dict(counts)

    def fail(self, message: str) -> None:
        with self._lock:
            self._exception = message
            self.status = "error"
            self.stage = "error"
            self.message = message


class OAuthFlow:
    def __init__(self, session: FlowSession):
        self.session = session
        self.settings = session.settings
        self.discovery = AdsPowerDiscovery()
        self.endpoint: CdpEndpoint | None = None
        self.browser: BrowserConnection | None = None
        self.cpa_page: CdpConnection | None = None
        self.cpa_target_id: str | None = None
        self.auth_page: CdpConnection | None = None
        self.auth_target_id: str | None = None
        self._closed = False

    def run(self) -> None:
        account: AccountRecord | None = None
        callback_url: str | None = None
        try:
            self.session.set_status("running", "loading_account", "读取账号记录（仅保留在内存）")
            account = select_account(self.settings.account_file, self.settings.account_index)
            self.session.log("info", "account_loaded", "账号记录已读取", account_index=self.settings.account_index)
            self.session.check_stop()

            self.session.set_status("running", "discovering_cdp", "发现 AdsPower CDP 端口")
            self.endpoint = self.discovery.discover(self.settings.profile_id, self.settings.cdp_port)
            self.session.log(
                "info",
                "cdp_connected",
                "已连接浏览器 CDP",
                port=self.endpoint.port,
                profile_match=self.endpoint.matched_profile,
            )
            self.browser = browser_connection(self.endpoint)
            self.cpa_page = self._ensure_cpa_page(self.settings.cpa_url)
            self.session.log("info", "cpa_ready", "CPA 管理页已打开", url=safe_url(self.settings.cpa_url))

            auth_url = self._start_cpa_authorization()
            expected_state = urllib.parse.parse_qs(urllib.parse.urlsplit(auth_url).query).get("state", [""])[0]
            if not expected_state:
                raise RuntimeError("authorization URL has no state")
            self.session.log("info", "authorization_ready", "已获取新的授权链接", state_present=True)

            self.session.check_stop()
            self.auth_target_id = self.browser.create_target(auth_url)
            self.session.log("info", "openai_opened", "已在同一浏览器配置打开登录页")
            targets = wait_for_targets(self.endpoint.port, target_id=self.auth_target_id)
            auth_target = next((target for target in targets if target.id == self.auth_target_id), None)
            if not auth_target or not auth_target.websocket_url:
                raise RuntimeError("OpenAI 登录页未建立 CDP target")
            self.auth_page = page_connection(auth_target)
            callback_url = self._drive_openai(account, expected_state)
            self.session.check_stop()
            self._submit_callback(callback_url)
            callback_url = None
            self._verify_auth_files()
            with self.session._lock:
                self.session.status = "success"
                self.session.stage = "completed"
                self.session.message = "授权完成，Auth Files 已核验"
            self.session.log("info", "completed", "授权流程完成", counts=self.session.snapshot(include_events=False)["counts"])
        except FlowStopped:
            with self.session._lock:
                if self.session.status != "stopped":
                    self.session.status = "stopped"
                    self.session.stage = "stopped"
                    self.session.message = "已停止"
        except Exception as exc:
            message = safe_exception(exc)
            self.session.fail(message)
            self.session.log("error", "error", message)
        finally:
            # Drop sensitive references as soon as the flow is over. Browser history is also
            # minimized by closing the callback target unless the user explicitly keeps it.
            account = None
            callback_url = None
            self.close()

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        if self.auth_page:
            self.auth_page.close()
            self.auth_page = None
        if self.cpa_page:
            self.cpa_page.close()
            self.cpa_page = None
        if self.browser:
            if self.auth_target_id and self.settings.close_auth_target_on_success and not self.settings.keep_browser_targets:
                try:
                    self.browser.close_target(self.auth_target_id)
                except Exception:
                    pass
            self.browser.close()
            self.browser = None

    def _ensure_cpa_page(self, url: str) -> CdpConnection:
        assert self.endpoint is not None
        parsed = urllib.parse.urlsplit(url)
        targets = list_targets(self.endpoint.port)
        target = next(
            (
                item for item in targets
                if item.type == "page" and item.websocket_url and urllib.parse.urlsplit(item.url).netloc == parsed.netloc
            ),
            None,
        )
        if target is None:
            assert self.browser is not None
            self.cpa_target_id = self.browser.create_target(url)
            targets = wait_for_targets(self.endpoint.port, target_id=self.cpa_target_id)
            target = next((item for item in targets if item.id == self.cpa_target_id), None)
        if target is None or not target.websocket_url:
            raise RuntimeError("CPA 页面未建立 CDP target")
        page = page_connection(target)
        page.navigate(url)
        self._wait_page(page, seconds=8)
        self.cpa_target_id = target.id
        return page

    def _wait_page(self, page: CdpConnection, seconds: float = 5.0) -> dict[str, Any]:
        deadline = time.monotonic() + seconds
        state: dict[str, Any] = {}
        while time.monotonic() < deadline:
            self.session.check_stop()
            try:
                state = snapshot(page)
                if state.get("url"):
                    return state
            except Exception:
                pass
            time.sleep(0.25)
        return state

    def _start_cpa_authorization(self) -> str:
        assert self.cpa_page is not None
        clicked = click_continue(self.cpa_page) if False else None
        # Do not click arbitrary links. The CPA button is intentionally named in the UI.
        clicked = self.cpa_page.evaluate(
            """
            (() => {
              const visible=e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0};
              const text=e=>(e.innerText||e.getAttribute('aria-label')||'').trim();
              for (const e of [...document.querySelectorAll('button,[role=button],a')]) {
                const t=text(e).toLowerCase();
                if (visible(e) && !e.disabled && t.includes('start codex login')) { e.click(); return true; }
              }
              return false;
            })()
            """
        )
        if not clicked:
            # A direct navigation to #/oauth may show the button only after a short SPA render.
            for _ in range(12):
                self.session.check_stop()
                time.sleep(0.5)
                clicked = self.cpa_page.evaluate(
                    """
                    (() => [...document.querySelectorAll('button,[role=button],a')].some(e => {
                      const s=getComputedStyle(e),r=e.getBoundingClientRect(),t=(e.innerText||e.getAttribute('aria-label')||'').trim().toLowerCase();
                      if(s.display==='none'||s.visibility==='hidden'||r.width<=0||r.height<=0||e.disabled) return false;
                      if(!t.includes('start codex login')) return false; e.click(); return true;
                    }))()
                    """
                )
                if clicked:
                    break
        if not clicked:
            raise RuntimeError("CPA 页面未找到 Start Codex Login")
        self.session.log("info", "cpa_started", "已启动新的 Codex OAuth 会话")
        deadline = time.monotonic() + self.settings.timeout_seconds
        while time.monotonic() < deadline:
            self.session.check_stop()
            auth_url = extract_authorization_url_from_page(self.cpa_page)
            if auth_url:
                return auth_url
            time.sleep(self.settings.poll_seconds)
        raise RuntimeError("CPA 未生成新的授权链接")

    def _find_callback(self, expected_state: str) -> tuple[str, TargetInfo] | None:
        if not self.endpoint:
            return None
        for target in list_targets(self.endpoint.port):
            if target.type != "page":
                continue
            parts = callback_parts(target.url)
            if not parts:
                continue
            _code, state = parts
            if state == expected_state:
                return target.url, target
        return None

    @staticmethod
    def _national_phone(phone: str, country: str) -> str:
        value = re.sub(r"[^0-9+]", "", phone or "")
        if country.upper() == "GB" and value.startswith("+44"):
            return value[3:].lstrip("0")
        return value[1:] if value.startswith("+") else value

    def _drive_openai(self, account: AccountRecord, expected_state: str) -> str:
        assert self.auth_page is not None
        submitted = {"email": False, "password": False, "totp": False, "phone": False, "sms": False}
        clicked_signatures: set[str] = set()
        deadline = time.monotonic() + self.settings.timeout_seconds
        last_action = 0.0
        while time.monotonic() < deadline:
            self.session.check_stop()
            callback = self._find_callback(expected_state)
            if callback:
                callback_url, target = callback
                self.session.log("info", "callback_received", "收到匹配的 OAuth 回调", callback_received=True)
                if self.auth_target_id and target.id != self.auth_target_id:
                    self.auth_target_id = target.id
                return callback_url
            state = snapshot(self.auth_page)
            url = current_url(state)
            if is_callback_url(url):
                parts = callback_parts(url)
                if parts and parts[1] == expected_state:
                    self.session.log("info", "callback_received", "收到匹配的 OAuth 回调", callback_received=True)
                    return url
            body = str(state.get("body") or "").lower()
            if any(marker in body for marker in ("session ended", "invalid state", "session has expired", "无效状态", "会话已过期")):
                raise RuntimeError("OpenAI 授权会话已过期，请重新开始流程")
            self.session.log("debug", "openai_page", "页面状态", path=state.get("path", ""))

            if is_phone_add_step(state):
                if not self.settings.phone:
                    raise RuntimeError("需要手机号验证；请在控制台填写 phone")
                if not submitted["phone"]:
                    if self.settings.country:
                        set_phone_country(self.auth_page, self.settings.country.upper())
                    if not select_phone_channel(self.auth_page, self.settings.channel.lower()):
                        self.session.log("error", "phone_channel_missing", "未找到可见的手机验证通道选项", channel=self.settings.channel)
                        raise RuntimeError("当前页面没有可见的 SMS/WhatsApp 选项；未注入隐藏字段")
                    national = self._national_phone(self.settings.phone, self.settings.country)
                    if not fill(self.auth_page, phone_input_selector(), national):
                        raise RuntimeError("未找到手机号输入框")
                    if not click_continue(self.auth_page):
                        raise RuntimeError("未找到手机号页面 Continue")
                    submitted["phone"] = True
                    last_action = time.monotonic()
                    self.session.log("info", "phone_submitted", "已提交手机号和可见验证通道", channel=self.settings.channel)
                time.sleep(self.settings.poll_seconds)
                continue

            if is_phone_verification_step(state):
                if not submitted["sms"]:
                    code = self.session.wait_for_code("sms")
                    if not fill(self.auth_page, 'input[name="code"][autocomplete="one-time-code"],input[name="code"]', code):
                        raise RuntimeError("未找到手机验证码输入框")
                    if not click_continue(self.auth_page):
                        raise RuntimeError("未找到手机验证码 Continue")
                    submitted["sms"] = True
                    last_action = time.monotonic()
                    self.session.log("info", "sms_submitted", "已提交手机验证码")
                time.sleep(self.settings.poll_seconds)
                continue

            if is_totp_step(state):
                if not submitted["totp"]:
                    code = totp(account.totp_secret) if self.settings.auto_totp else self.session.wait_for_code("totp", account.totp_secret)
                    if not fill(self.auth_page, 'input[autocomplete="one-time-code"],input[name="code"]', code):
                        raise RuntimeError("未找到身份验证器输入框")
                    if not click_continue(self.auth_page):
                        raise RuntimeError("未找到身份验证器 Continue")
                    submitted["totp"] = True
                    last_action = time.monotonic()
                    self.session.log("info", "totp_submitted", "已提交身份验证器验证码", auto=self.settings.auto_totp)
                time.sleep(self.settings.poll_seconds)
                continue

            if has_email_input(state) and not submitted["email"]:
                if not fill(self.auth_page, 'input[type="email"]', account.email):
                    raise RuntimeError("未找到邮箱输入框")
                if not click_continue(self.auth_page):
                    raise RuntimeError("未找到邮箱 Continue")
                submitted["email"] = True
                last_action = time.monotonic()
                self.session.log("info", "email_submitted", "已提交邮箱")
                continue

            if has_password_input(state) and not submitted["password"]:
                if not fill(self.auth_page, 'input[type="password"]', account.password):
                    raise RuntimeError("未找到密码输入框")
                if not click_continue(self.auth_page):
                    raise RuntimeError("未找到密码 Continue")
                submitted["password"] = True
                last_action = time.monotonic()
                self.session.log("info", "password_submitted", "已提交密码")
                continue

            if time.monotonic() - last_action >= 1.5:
                signature = json.dumps(
                    {
                        "path": state.get("path"),
                        "title": state.get("title"),
                        "buttons": [item.get("text") for item in state.get("buttons", [])],
                    },
                    ensure_ascii=False,
                    sort_keys=True,
                )
                if signature not in clicked_signatures:
                    label = click_authorize(self.auth_page)
                    if label:
                        clicked_signatures.add(signature)
                        last_action = time.monotonic()
                        self.session.log("info", "authorization_clicked", "已点击授权确认按钮")
                        continue
                    label = click_continue(self.auth_page)
                    if label:
                        clicked_signatures.add(signature)
                        last_action = time.monotonic()
                        self.session.log("info", "authorization_continued", "已点击授权页 Continue")
                        continue
            time.sleep(self.settings.poll_seconds)
        raise RuntimeError("OpenAI 登录/授权超时")

    def _submit_callback(self, callback_url: str) -> None:
        assert self.cpa_page is not None
        self.session.set_status("running", "submitting_callback", "立即提交匹配的回调链接")
        if not fill_callback_url(self.cpa_page, callback_url):
            self.cpa_page.navigate(self.settings.cpa_url)
            self._wait_page(self.cpa_page, seconds=8)
            if not fill_callback_url(self.cpa_page, callback_url):
                raise RuntimeError("CPA 未找到 Callback URL 输入框")
        if not self.cpa_page.evaluate(
            """
            (() => {
              const visible=e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0};
              const text=e=>(e.innerText||e.getAttribute('aria-label')||'').trim().toLowerCase();
              for (const e of [...document.querySelectorAll('button,[role=button]')]) {
                if (visible(e) && !e.disabled && (text(e).includes('submit callback url') || text(e).includes('submit callback'))) {e.click();return true;}
              }
              return false;
            })()
            """
        ):
            raise RuntimeError("CPA 未找到 Submit Callback URL 按钮")
        self.session.log("info", "callback_submitted", "已提交 OAuth 回调", submit_status="clicked")
        time.sleep(1.2)
        state = snapshot(self.cpa_page)
        body = str(state.get("body") or "").lower()
        if any(marker in body for marker in ("timeout waiting", "invalid state", "callback url submission failed", "超时", "无效状态")):
            raise RuntimeError("CPA 拒绝了本次回调；请新建 OAuth 会话后重试")
        self.session.log("info", "callback_accepted", "CPA 已接受回调", submit_status="accepted")

    def _verify_auth_files(self) -> None:
        assert self.cpa_page is not None
        self.session.set_status("running", "verify_auth_files", "核验 Auth Files 数量")
        self.cpa_page.navigate(self.settings.cpa_auth_files_url)
        deadline = time.monotonic() + 12
        state: dict[str, Any] = {}
        while time.monotonic() < deadline:
            self.session.check_stop()
            state = snapshot(self.cpa_page)
            counts = auth_file_counts(str(state.get("body") or ""))
            if counts:
                self.session.set_counts(counts)
                self.session.log("info", "auth_files_verified", "Auth Files 已核验", counts=counts)
                return
            time.sleep(0.5)
        raise RuntimeError("无法读取 Auth Files 数量")


class FlowController:
    def __init__(self):
        self._sessions: dict[str, FlowSession] = {}
        self._flows: dict[str, OAuthFlow] = {}
        self._lock = threading.RLock()

    def start(self, settings: Settings) -> FlowSession:
        session_id = uuid.uuid4().hex
        session = FlowSession(session_id, settings)
        flow = OAuthFlow(session)
        thread = threading.Thread(target=flow.run, name=f"oauth-flow-{session_id[:8]}", daemon=True)
        session.attach_thread(thread)
        with self._lock:
            self._sessions[session_id] = session
            self._flows[session_id] = flow
        thread.start()
        return session

    def get(self, session_id: str) -> FlowSession | None:
        with self._lock:
            return self._sessions.get(session_id)

    def submit_code(self, session_id: str, kind: str, code: str) -> bool:
        session = self.get(session_id)
        if not session:
            raise KeyError("session not found")
        return session.submit_code(kind, code)

    def stop(self, session_id: str) -> bool:
        session = self.get(session_id)
        if not session:
            return False
        session.stop()
        return True

    def list(self) -> list[dict[str, Any]]:
        with self._lock:
            return [session.snapshot(include_events=False) for session in self._sessions.values()]
