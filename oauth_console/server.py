from __future__ import annotations

import json
import mimetypes
import threading
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from . import __version__
from .adspower import AdsPowerDiscovery
from .config import Settings
from .flow import FlowController
from .redact import redact_text, safe_exception


class ConsoleServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def _int_or(value: Any, default: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _float_or(value: Any, default: float) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def create_handler(controller: FlowController, static_dir: Path):
    static_dir = static_dir.resolve()

    class Handler(BaseHTTPRequestHandler):
        server_version = "OAuthConsole/0.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            # Keep the HTTP access log secret-safe. Request bodies are never logged.
            print(f"[http] {self.command} {self.path.split('?', 1)[0]} " + (fmt % args))

        def _headers(self, content_type: str = "application/json; charset=utf-8") -> None:
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")

        def _json(self, payload: Any, status: int = 200) -> None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self._headers()
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _error(self, message: str, status: int = 400) -> None:
            self._json({"ok": False, "error": redact_text(message, max_length=240)}, status)

        def _body(self) -> dict[str, Any]:
            length = _int_or(self.headers.get("Content-Length"), 0)
            if length <= 0 or length > 64 * 1024:
                return {}
            raw = self.rfile.read(length)
            try:
                value = json.loads(raw.decode("utf-8"))
            except Exception as exc:
                raise ValueError("invalid JSON body") from exc
            if not isinstance(value, dict):
                raise ValueError("JSON body must be an object")
            return value

        def do_OPTIONS(self) -> None:
            self.send_response(HTTPStatus.NO_CONTENT)
            self._headers()
            self.end_headers()

        def do_GET(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            try:
                if parsed.path == "/api/health":
                    self._json({"ok": True, "version": __version__, "features": ["cdp", "totp-gate", "sms-gate", "callback-state-check", "extension-bridge"]})
                    return
                if parsed.path == "/api/status":
                    query = urllib.parse.parse_qs(parsed.query)
                    profile_id = (query.get("profile_id") or [None])[0]
                    cdp_port = _int_or((query.get("cdp_port") or [None])[0], 0) or None
                    endpoints = AdsPowerDiscovery().list(profile_id, cdp_port)
                    self._json({"ok": True, "endpoints": [endpoint.safe_dict() for endpoint in endpoints]})
                    return
                if parsed.path == "/api/sessions":
                    self._json({"ok": True, "sessions": controller.list()})
                    return
                if parsed.path.startswith("/api/sessions/"):
                    session_id = parsed.path.rsplit("/", 1)[-1]
                    session = controller.get(session_id)
                    if not session:
                        self._error("session not found", 404)
                        return
                    self._json({"ok": True, "session": session.snapshot()})
                    return
                self._serve_static(parsed.path)
            except Exception as exc:
                self._error(safe_exception(exc), 500)

        def do_POST(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            try:
                body = self._body()
                if parsed.path == "/api/sessions":
                    profile_id = str(body.get("profile_id") or "").strip()
                    if not profile_id:
                        self._error("profile_id is required")
                        return
                    channel = str(body.get("channel") or "sms").lower()
                    if channel not in {"sms", "whatsapp"}:
                        self._error("channel must be sms or whatsapp")
                        return
                    account_file = Path(str(body.get("account_file") or "accounts.md"))
                    log_path_value = str(body.get("log_path") or "").strip()
                    settings = Settings(
                        profile_id=profile_id,
                        account_file=account_file,
                        account_index=_int_or(body.get("account_index"), 0),
                        cpa_url=str(body.get("cpa_url") or Settings(profile_id).cpa_url),
                        cdp_port=_int_or(body.get("cdp_port"), 0) or None,
                        phone=str(body.get("phone") or "").strip() or None,
                        country=str(body.get("country") or "GB").upper(),
                        channel=channel,
                        timeout_seconds=max(30, min(_int_or(body.get("timeout_seconds"), 180), 900)),
                        poll_seconds=max(0.3, min(_float_or(body.get("poll_seconds"), 0.8), 5.0)),
                        auto_totp=bool(body.get("auto_totp", False)),
                        log_path=Path(log_path_value) if log_path_value else None,
                        keep_browser_targets=bool(body.get("keep_browser_targets", False)),
                        close_auth_target_on_success=not bool(body.get("keep_browser_targets", False)),
                    )
                    session = controller.start(settings)
                    self._json({"ok": True, "session": session.snapshot() }, 202)
                    return
                if parsed.path.startswith("/api/sessions/"):
                    parts = parsed.path.strip("/").split("/")
                    if len(parts) != 4:
                        self._error("invalid session endpoint")
                        return
                    session_id, action = parts[2], parts[3]
                    if action == "stop":
                        if not controller.stop(session_id):
                            self._error("session not found", 404)
                            return
                        self._json({"ok": True})
                        return
                    if action in {"totp", "sms"}:
                        code = str(body.get("code") or "")
                        accepted = controller.submit_code(session_id, action, code)
                        self._json({"ok": True, "accepted": accepted})
                        return
                    self._error("unsupported session action", 404)
                    return
                if parsed.path == "/api/extension/event":
                    session_id = str(body.get("session_id") or "").strip()
                    session = controller.get(session_id) if session_id else None
                    if session:
                        host = redact_text(str(body.get("host") or ""), max_length=120)
                        path = redact_text(str(body.get("path") or ""), max_length=240)
                        session.log(
                            "debug",
                            "extension",
                            "浏览器扩展上报页面状态",
                            host=host,
                            path=path,
                            has_email=bool(body.get("has_email")),
                            has_password=bool(body.get("has_password")),
                            has_totp=bool(body.get("has_totp")),
                            has_phone=bool(body.get("has_phone")),
                            is_callback=bool(body.get("is_callback")),
                        )
                    self._json({"ok": True})
                    return
                self._error("not found", 404)
            except ValueError as exc:
                self._error(str(exc), 400)
            except KeyError as exc:
                self._error(str(exc), 404)
            except Exception as exc:
                self._error(safe_exception(exc), 500)

        def _serve_static(self, request_path: str) -> None:
            relative = request_path.lstrip("/") or "index.html"
            candidate = (static_dir / relative).resolve()
            if static_dir not in candidate.parents and candidate != static_dir:
                self._error("invalid path", 400)
                return
            if not candidate.is_file():
                candidate = static_dir / "index.html"
            data = candidate.read_bytes()
            content_type = mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
            self.send_response(200)
            self._headers(content_type)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    return Handler


def serve(host: str = "127.0.0.1", port: int = 8765, static_dir: Path | None = None) -> None:
    static_path = static_dir or Path(__file__).with_name("web")
    controller = FlowController()
    server = ConsoleServer((host, port), create_handler(controller, static_path))
    print(f"OAuth Console: http://{host}:{port}/")
    print("仅绑定本机回环地址；不要把此端口暴露到公网。")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        for session in controller.list():
            controller.stop(session["id"])
        server.server_close()
