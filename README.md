# OAuth Console

本项目提供一个本地、脱敏的 AdsPower CDP + OpenAI/Codex OAuth 授权控制台，并附带一个 Manifest V3 浏览器桥接插件。

中文完整说明见 [README.zh-CN.md](README.zh-CN.md)。

## Quick start

```powershell
py -m pip install -e ".[dev]"
py -m oauth_console web
```

Open `http://127.0.0.1:8765/` in a browser. Keep the console bound to loopback and configure your own AdsPower profile, account file, and CPA URL in the UI or CLI; do not commit those local values or any credentials.

## Security boundary

The project is designed not to persist passwords, TOTP secrets, SMS codes, OAuth codes, cookies, or access/refresh tokens. TOTP and SMS steps are human-in-the-loop by default. The browser extension only reports sanitized page metadata and input-presence flags.
