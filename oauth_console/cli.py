from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

from .adspower import AdsPowerDiscovery
from .config import Settings
from .flow import FlowController
from .server import serve


def _add_common(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--profile-id", required=True, help="AdsPower profile/window id")
    parser.add_argument("--cdp-port", type=int, help="optional explicit local CDP port")


def cmd_discover(ns: argparse.Namespace) -> int:
    endpoints = AdsPowerDiscovery().list(ns.profile_id, ns.cdp_port)
    print(json.dumps({"endpoints": [endpoint.safe_dict() for endpoint in endpoints]}, ensure_ascii=False, indent=2))
    return 0 if endpoints else 1


def cmd_status(ns: argparse.Namespace) -> int:
    endpoints = AdsPowerDiscovery().list(ns.profile_id, ns.cdp_port)
    payload = {"profile_id": ns.profile_id, "endpoints": [endpoint.safe_dict() for endpoint in endpoints]}
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0 if endpoints else 1


def _poll_cli(controller: FlowController, session_id: str) -> int:
    seen = 0
    while True:
        session = controller.get(session_id)
        if not session:
            print("session missing")
            return 1
        snap = session.snapshot()
        events = snap.get("events", [])
        for event in events[seen:]:
            seen += 1
            data = event.get("data") or {}
            extra = " " + json.dumps(data, ensure_ascii=False) if data else ""
            print(f"[{event.get('stage')}] {event.get('message')}{extra}")
        if snap.get("status") == "waiting_totp":
            code = snap.get("totp_code")
            remaining = snap.get("totp_seconds_remaining")
            print(f"身份验证器验证码：{code}（剩余 {remaining}s；默认不自动提交）")
            entered = input("输入要提交的 TOTP（直接回车取消本次输入）：").strip()
            if entered:
                try:
                    controller.submit_code(session_id, "totp", entered)
                except Exception as exc:
                    print(f"验证码未提交：{type(exc).__name__}")
            time.sleep(0.5)
            continue
        if snap.get("status") == "waiting_sms":
            entered = input("请输入手机短信验证码：").strip()
            if entered:
                try:
                    controller.submit_code(session_id, "sms", entered)
                except Exception as exc:
                    print(f"验证码未提交：{type(exc).__name__}")
            time.sleep(0.5)
            continue
        if snap.get("status") in {"success", "error", "stopped"}:
            print(json.dumps({k: snap.get(k) for k in ("status", "stage", "message", "counts", "error")}, ensure_ascii=False, indent=2))
            return 0 if snap.get("status") == "success" else 1
        time.sleep(0.8)


def cmd_run(ns: argparse.Namespace) -> int:
    settings = Settings(
        profile_id=ns.profile_id,
        cdp_port=ns.cdp_port,
        account_file=Path(ns.account_file),
        account_index=ns.account_index,
        cpa_url=ns.cpa_url,
        phone=ns.phone,
        country=ns.country,
        channel=ns.channel,
        timeout_seconds=ns.timeout,
        auto_totp=ns.auto_totp,
        keep_browser_targets=ns.keep_target,
        close_auth_target_on_success=not ns.keep_target,
        log_path=Path(ns.log_path) if ns.log_path else None,
    )
    controller = FlowController()
    session = controller.start(settings)
    print(f"session_id={session.id}")
    return _poll_cli(controller, session.id)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="AdsPower + OpenAI/Codex OAuth local console")
    sub = parser.add_subparsers(dest="command", required=True)

    discover = sub.add_parser("discover", help="discover local CDP endpoints")
    _add_common(discover)
    discover.set_defaults(func=cmd_discover)

    status = sub.add_parser("status", help="show local CDP status")
    _add_common(status)
    status.set_defaults(func=cmd_status)

    web = sub.add_parser("web", help="start the graphical web console")
    web.add_argument("--host", default="127.0.0.1")
    web.add_argument("--port", type=int, default=8765)
    web.add_argument("--static-dir", type=Path)
    web.set_defaults(func=lambda ns: (serve(ns.host, ns.port, ns.static_dir), 0)[1])

    run = sub.add_parser("run", help="run one OAuth flow in the terminal")
    _add_common(run)
    run.add_argument("--account-file", default="accounts.md")
    run.add_argument("--account-index", type=int, default=0, help="zero-based account index")
    run.add_argument("--cpa-url", default="")
    run.add_argument("--phone")
    run.add_argument("--country", default="GB")
    run.add_argument("--channel", choices=("sms", "whatsapp"), default="sms")
    run.add_argument("--timeout", type=int, default=180)
    run.add_argument("--auto-totp", action="store_true", help="automatically submit generated TOTP")
    run.add_argument("--keep-target", action="store_true", help="keep auth tab open after flow")
    run.add_argument("--log-path")
    run.set_defaults(func=cmd_run)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    ns = parser.parse_args(argv)
    try:
        return int(ns.func(ns))
    except KeyboardInterrupt:
        print("已停止")
        return 130
    except Exception as exc:
        print(f"错误：{type(exc).__name__}: {exc}")
        return 1
