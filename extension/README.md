# OAuth Console Bridge（浏览器插件）

这是一个 Manifest V3 的**脱敏观察器/桥接插件**，用于加载到 AdsPower/SunBrowser 的指纹窗口中。

## 功能

- 观察 `auth.openai.com`、CPA 管理页和 `localhost:1455/auth/callback` 的页面结构。
- 只上报 `host`、`path`、页面标题和输入框/验证通道是否存在等布尔值。
- 可在插件弹窗中查看当前页面状态，并打开本机图形控制台。
- 本地控制台运行时，将状态桥接到 `http://127.0.0.1:8765/api/extension/event`。

## 明确不读取/不传输

插件不读取输入框的 value，不保存或传输密码、TOTP secret、身份验证码、短信验证码、OAuth `code`、OAuth `state` 的值、Cookie、access token 或 refresh token。

## 安装

1. 先在本机启动控制台：

   ```powershell
   cd C:\Users\Administrator\.codex-tmp\sub2api-account-import\oauth-console
   py -m oauth_console web
   ```

2. 打开 AdsPower/SunBrowser 的扩展管理页面，启用开发者模式。
3. 选择“加载已解压的扩展程序”，选中当前 `extension` 目录。
4. 在目标指纹窗口中启用 `OAuth Console Bridge`。
5. 点击扩展图标即可查看脱敏页面状态；实际 OAuth 操作由本地 CDP 控制台执行。

## 注意

- 控制台默认只绑定 `127.0.0.1`，不要把端口映射到公网。
- 扩展不负责读取验证码，也不会替代人工 TOTP/SMS 停点。
