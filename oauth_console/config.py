from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional


@dataclass(slots=True)
class Settings:
    profile_id: str
    account_file: Path = Path("accounts.md")
    account_index: int = 0
    cpa_url: str = ""
    cdp_port: Optional[int] = None
    phone: Optional[str] = None
    country: str = "GB"
    channel: str = "sms"
    timeout_seconds: int = 180
    poll_seconds: float = 0.8
    auto_totp: bool = False
    log_path: Optional[Path] = None
    keep_browser_targets: bool = False
    close_auth_target_on_success: bool = True
    extra: dict[str, str] = field(default_factory=dict)

    @property
    def cpa_origin(self) -> str:
        return self.cpa_url.split("/management.html", 1)[0].rstrip("/")

    @property
    def cpa_auth_files_url(self) -> str:
        return self.cpa_origin + "/management.html#/auth-files"
