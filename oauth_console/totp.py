from __future__ import annotations

import base64
import hashlib
import hmac
import struct
import time


def _secret_bytes(secret: str) -> bytes:
    normalized = "".join(secret.split()).upper()
    if not normalized:
        raise ValueError("empty TOTP secret")
    padding = "=" * ((8 - len(normalized) % 8) % 8)
    try:
        return base64.b32decode(normalized + padding, casefold=True)
    except Exception as exc:
        raise ValueError("invalid TOTP secret") from exc


def hotp(secret: str, counter: int, digits: int = 6) -> str:
    if counter < 0:
        raise ValueError("counter must be non-negative")
    if digits not in (6, 7, 8):
        raise ValueError("digits must be 6, 7, or 8")
    digest = hmac.new(
        _secret_bytes(secret),
        struct.pack(">Q", counter),
        hashlib.sha1,
    ).digest()
    offset = digest[-1] & 0x0F
    number = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return str(number % (10 ** digits)).zfill(digits)


def totp(secret: str, now: float | None = None, period: int = 30, digits: int = 6) -> str:
    if period <= 0:
        raise ValueError("period must be positive")
    timestamp = time.time() if now is None else now
    return hotp(secret, int(timestamp) // period, digits)


def seconds_remaining(now: float | None = None, period: int = 30) -> int:
    timestamp = int(time.time() if now is None else now)
    return period - (timestamp % period)
