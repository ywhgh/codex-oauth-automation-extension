from __future__ import annotations

import json
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Iterable

import websocket

from .redact import safe_url


@dataclass(frozen=True, slots=True)
class TargetInfo:
    id: str
    type: str
    url: str
    title: str
    websocket_url: str | None

    @classmethod
    def from_json(cls, item: dict[str, Any]) -> "TargetInfo":
        return cls(
            id=str(item.get("id", "")),
            type=str(item.get("type", "")),
            url=str(item.get("url", "")),
            title=str(item.get("title", "")),
            websocket_url=item.get("webSocketDebuggerUrl"),
        )

    def safe_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "type": self.type,
            "url": safe_url(self.url),
            "title": self.title[:160],
            "websocket": bool(self.websocket_url),
        }


@dataclass(frozen=True, slots=True)
class CdpEndpoint:
    port: int
    version: dict[str, Any]
    targets: tuple[TargetInfo, ...]
    matched_profile: bool = False

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def safe_dict(self) -> dict[str, Any]:
        product = str(self.version.get("Browser") or self.version.get("Product") or "")
        return {
            "port": self.port,
            "browser": product[:120],
            "matched_profile": self.matched_profile,
            "targets": [target.safe_dict() for target in self.targets],
        }


def _get_json(port: int, path: str, timeout: float = 0.6) -> Any:
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers={"Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8", "replace"))


def list_targets(port: int) -> list[TargetInfo]:
    data = _get_json(port, "/json")
    if not isinstance(data, list):
        return []
    return [TargetInfo.from_json(item) for item in data if isinstance(item, dict)]


def get_version(port: int) -> dict[str, Any]:
    data = _get_json(port, "/json/version")
    return data if isinstance(data, dict) else {}


def _listen_ports() -> list[tuple[int, int | None, str | None]]:
    """Return (port, pid, process cmdline) for local TCP listeners."""
    try:
        import psutil  # type: ignore
    except ImportError:
        return []
    result: list[tuple[int, int | None, str | None]] = []
    try:
        connections = psutil.net_connections(kind="tcp")
    except Exception:
        return []
    seen: set[int] = set()
    for connection in connections:
        if connection.status != psutil.CONN_LISTEN or not connection.laddr:
            continue
        ip = getattr(connection.laddr, "ip", "")
        if ip not in {"127.0.0.1", "0.0.0.0", "::1", "::"}:
            continue
        port = int(getattr(connection.laddr, "port", 0))
        if not port or port in seen:
            continue
        seen.add(port)
        cmdline: str | None = None
        if connection.pid:
            try:
                cmdline = " ".join(psutil.Process(connection.pid).cmdline())
            except Exception:
                cmdline = None
        result.append((port, connection.pid, cmdline))
    return sorted(result, key=lambda item: item[0])


def discover_endpoints(profile_id: str | None = None, preferred_port: int | None = None) -> list[CdpEndpoint]:
    """Discover local Chrome DevTools endpoints, preferring a matching AdsPower profile."""
    ports: list[tuple[int, int | None, str | None]] = []
    if preferred_port:
        ports.append((preferred_port, None, None))
    ports.extend(item for item in _listen_ports() if item[0] != preferred_port)
    matches: list[CdpEndpoint] = []
    fallbacks: list[CdpEndpoint] = []
    for port, _pid, cmdline in ports:
        try:
            version = get_version(port)
            targets = tuple(list_targets(port))
        except (OSError, ValueError, urllib.error.URLError, socket.timeout, TimeoutError):
            continue
        except Exception:
            continue
        product = f"{version.get('Browser', '')} {version.get('Product', '')}".lower()
        if not any(word in product for word in ("chrome", "chromium", "edge", "sunbrowser")):
            continue
        text = " ".join([cmdline or "", *(target.url for target in targets), *(target.title for target in targets)])
        matched = not profile_id or profile_id.lower() in text.lower()
        endpoint = CdpEndpoint(port=port, version=version, targets=targets, matched_profile=matched)
        if matched:
            matches.append(endpoint)
        else:
            fallbacks.append(endpoint)
    if matches:
        return matches
    if profile_id and len(fallbacks) == 1:
        # A live profile may not have its start page open; a single local DevTools endpoint is
        # still a safe fallback and is explicitly marked as unmatched.
        return fallbacks
    return fallbacks


def discover_endpoint(profile_id: str | None = None, preferred_port: int | None = None) -> CdpEndpoint:
    endpoints = discover_endpoints(profile_id, preferred_port)
    if not endpoints:
        raise RuntimeError("no local CDP endpoint found; keep the AdsPower profile open")
    if profile_id:
        exact = [endpoint for endpoint in endpoints if endpoint.matched_profile]
        if exact:
            return exact[0]
    if len(endpoints) > 1:
        ports = ", ".join(str(endpoint.port) for endpoint in endpoints[:12])
        raise RuntimeError(f"multiple CDP endpoints found; pass --cdp-port explicitly ({ports})")
    return endpoints[0]


class CdpConnection:
    def __init__(self, websocket_url: str, timeout: float = 10.0):
        self.websocket_url = websocket_url
        self.timeout = timeout
        self._next_id = 0
        self._ws = websocket.create_connection(
            websocket_url,
            timeout=timeout,
            suppress_origin=True,
            enable_multithread=True,
        )

    def close(self) -> None:
        try:
            self._ws.close()
        except Exception:
            pass

    def call(self, method: str, params: dict[str, Any] | None = None, timeout: float | None = None) -> dict[str, Any]:
        self._next_id += 1
        request_id = self._next_id
        self._ws.send(json.dumps({"id": request_id, "method": method, "params": params or {}}))
        old_timeout = self._ws.gettimeout()
        self._ws.settimeout(timeout or self.timeout)
        try:
            while True:
                message = json.loads(self._ws.recv())
                if message.get("id") != request_id:
                    continue
                if "error" in message:
                    error = message.get("error") or {}
                    raise RuntimeError(f"CDP {method} failed: {error.get('message', 'unknown error')}")
                return message.get("result") or {}
        finally:
            self._ws.settimeout(old_timeout)

    def evaluate(self, expression: str, *, await_promise: bool = True) -> Any:
        result = self.call(
            "Runtime.evaluate",
            {
                "expression": expression,
                "returnByValue": True,
                "awaitPromise": await_promise,
                "userGesture": True,
            },
        )
        if result.get("exceptionDetails"):
            raise RuntimeError("page JavaScript evaluation failed")
        value = (result.get("result") or {}).get("value")
        return value

    def navigate(self, url: str) -> None:
        self.call("Page.navigate", {"url": url})

    def reload(self) -> None:
        self.call("Page.reload", {})


class BrowserConnection(CdpConnection):
    def create_target(self, url: str) -> str:
        result = self.call("Target.createTarget", {"url": url})
        target_id = result.get("targetId")
        if not target_id:
            raise RuntimeError("CDP did not return a target id")
        return str(target_id)

    def close_target(self, target_id: str) -> bool:
        result = self.call("Target.closeTarget", {"targetId": target_id})
        return bool(result.get("success"))


def browser_connection(endpoint: CdpEndpoint) -> BrowserConnection:
    browser_ws = endpoint.version.get("webSocketDebuggerUrl")
    if not browser_ws:
        raise RuntimeError("CDP endpoint has no browser WebSocket URL")
    return BrowserConnection(str(browser_ws))


def page_connection(target: TargetInfo) -> CdpConnection:
    if not target.websocket_url:
        raise RuntimeError("target has no page WebSocket URL")
    return CdpConnection(target.websocket_url)


def wait_for_targets(port: int, *, timeout: float = 10.0, target_id: str | None = None) -> list[TargetInfo]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        targets = list_targets(port)
        if target_id is None or any(target.id == target_id for target in targets):
            return targets
        time.sleep(0.25)
    return list_targets(port)


def select_page_target(
    targets: Iterable[TargetInfo],
    *,
    host: str | None = None,
    path_contains: str | None = None,
    target_id: str | None = None,
) -> TargetInfo | None:
    candidates = [target for target in targets if target.type == "page" and target.websocket_url]
    if target_id:
        candidates = [target for target in candidates if target.id == target_id]
    if host:
        candidates = [target for target in candidates if urllib.parse.urlsplit(target.url).hostname == host]
    if path_contains:
        candidates = [target for target in candidates if path_contains in urllib.parse.urlsplit(target.url).path]
    return candidates[0] if candidates else None
