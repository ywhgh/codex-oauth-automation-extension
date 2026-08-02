from oauth_console.redact import redact_text, safe_url


def test_safe_url_removes_query_values():
    value = safe_url("https://example.test/callback?code=secret-code&state=secret-state&x=1")
    assert value == "https://example.test/callback"
    named = safe_url("https://example.test/callback?code=secret-code&state=secret-state", include_query_names=True)
    assert "secret-code" not in named
    assert "secret-state" not in named
    assert "code=<redacted>" in named


def test_redact_text_does_not_keep_secret_fields():
    value = redact_text("token=abc123 password=hunter2 person@example.com")
    assert "abc123" not in value
    assert "hunter2" not in value
    assert "person@example.com" not in value
