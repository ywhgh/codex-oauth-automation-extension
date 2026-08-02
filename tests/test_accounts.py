from pathlib import Path

from oauth_console.accounts import load_accounts, select_account


def test_account_parser_keeps_credentials_out_of_repr(tmp_path: Path):
    path = tmp_path / "accounts.md"
    path.write_text("first@example.test----password-1----JBSWY3DPEHPK3PXP\n", encoding="utf-8")
    record = select_account(path, 0)
    assert record.email == "first@example.test"
    assert "password-1" not in repr(record)
    assert len(load_accounts(path)) == 1
