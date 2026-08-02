from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True, slots=True)
class AccountRecord:
    email: str
    password: str
    totp_secret: str

    def __repr__(self) -> str:
        return "AccountRecord(<redacted>)"


def _parse_line(raw: str) -> AccountRecord | None:
    line = raw.strip().lstrip("\ufeff")
    if not line or line.startswith("#") or line.startswith("```"):
        return None
    parts = [part.strip() for part in line.split("----", 2)]
    if len(parts) != 3 or not all(parts):
        return None
    email, password, secret = parts
    if "@" not in email:
        return None
    return AccountRecord(email=email, password=password, totp_secret=secret.replace(" ", ""))


def load_accounts(path: Path) -> list[AccountRecord]:
    if not path.exists():
        raise FileNotFoundError(path)
    records = [_parse_line(line) for line in path.read_text(encoding="utf-8-sig").splitlines()]
    result = [record for record in records if record is not None]
    if not result:
        raise ValueError("no account records found")
    return result


def select_account(path: Path, index: int) -> AccountRecord:
    records = load_accounts(path)
    if index < 0 or index >= len(records):
        raise IndexError(f"account index out of range; count={len(records)}")
    return records[index]


def account_count(path: Path) -> int:
    return len(load_accounts(path))
