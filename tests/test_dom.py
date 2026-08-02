from oauth_console.dom import auth_file_counts, callback_parts, is_callback_url


def test_callback_state_and_code_are_required():
    good = "http://localhost:1455/auth/callback?code=abc&state=xyz"
    assert is_callback_url(good)
    assert callback_parts(good) == ("abc", "xyz")
    assert not is_callback_url("http://localhost:1455/auth/callback?code=abc")
    assert not is_callback_url("https://localhost:1455/auth/callback?code=abc&state=xyz")


def test_auth_file_count_parser():
    body = "3 credentials 2 active 2 Codex"
    assert auth_file_counts(body) == {"credentials": 3, "active": 2, "codex": 2}
