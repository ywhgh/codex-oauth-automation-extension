from __future__ import annotations

import base64

from oauth_console.totp import seconds_remaining, totp


def test_rfc6238_sha1_vectors():
    # RFC 6238 Appendix B uses the ASCII secret 12345678901234567890.
    secret = base64.b32encode(b"12345678901234567890").decode()
    assert totp(secret, now=59, digits=8) == "94287082"
    assert totp(secret, now=1111111109, digits=8) == "07081804"
    assert totp(secret, now=2000000000, digits=8) == "69279037"


def test_seconds_remaining_is_inside_period():
    assert 1 <= seconds_remaining(now=59, period=30) <= 30
