from __future__ import annotations

import re
import urllib.parse
from typing import Any


_SECRET_QUERY_KEYS = {
    "code", "state", "token", "access_token", "refresh_token", "id_token",
    "password", "passwd", "secret", "totp", "otp", "phone_code", "sms_code",
}
_SECRET_WORD_RE = re.compile(
    r"(?i)(password|passwd|secret|token|access[_-]?token|refresh[_-]?token|authorization|cookie|code|state|otp|totp)"
    r"\s*([:=])\s*([^\s,;]+)"
)
_EMAIL_RE = re.compile(r"\b([A-Z0-9._%+-])[A-Z0-9._%+-]*(@[A-Z0-9.-]+\.[A-Z]{2,})\b", re.I)


def safe_url(value: str | None, *, include_query_names: bool = False) -> str:
    """Return URL metadata without query values or fragments."""
    if not value:
        return "<empty>"
    try:
        parsed = urllib.parse.urlsplit(value)
    except Exception:
        return "<invalid-url>"
    if not parsed.scheme and not parsed.netloc:
        return "<non-url>"
    host = parsed.hostname or ""
    if parsed.port:
        host = f"{host}:{parsed.port}"
    path = parsed.path or "/"
    result = f"{parsed.scheme}://{host}{path}"
    if include_query_names and parsed.query:
        names = sorted({key for key, _ in urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)})
        if names:
            result += "?" + "&".join(f"{name}=<redacted>" for name in names)
    return result


def redact_text(value: Any, *, max_length: int = 500) -> str:
    """Best-effort redaction for diagnostics; callers should avoid passing secrets at all."""
    text = str(value)
    text = _SECRET_WORD_RE.sub(lambda m: f"{m.group(1)}{m.group(2)}<redacted>", text)
    text = _EMAIL_RE.sub(lambda m: f"{m.group(1)}***{m.group(2)}", text)
    if len(text) > max_length:
        text = text[:max_length] + "…"
    return text


def safe_exception(exc: BaseException) -> str:
    return redact_text(f"{type(exc).__name__}: {exc}")


def bool_result(value: Any) -> str:
    return "true" if bool(value) else "false"
