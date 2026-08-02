# OAuth 授权控制台

这是一个运行在 Windows 本机的 **AdsPower CDP + OpenAI/Codex OAuth + CPA 回调**控制台，包含：

- Python 无头/CDP 自动化后端；
- 带图形界面的本地 Web 控制台；
- 可加载到 AdsPower/SunBrowser 的 Manifest V3 脱敏观察插件。

## 当前边界

控制台只负责完成浏览器内的 OAuth 授权并把**当前新生成的、state 匹配的完整回调链接**提交回 CPA，然后核验 `Auth Files` 数量。它不会直接写远程 Sub2API 数据库；远程项目导入仍应使用项目自己的管理 API/界面。

默认安全策略：

- 只绑定 `127.0.0.1`；
- 密码、TOTP secret、短信验证码、OAuth code/state、Cookie、access token、refresh token 只在必要时短暂留在内存；
- 事件日志只写状态、路径、HTTP 状态、布尔结果和数量；
- TOTP 默认停在人工确认页，控制台显示当前 TOTP 但不自动提交；
- 短信验证码只由用户输入，控制台不自动获取；
- 手机通道只点击页面可见的 `sms`/`whatsapp` radio，不注入隐藏字段；
- 不复用旧授权链接或旧 callback。

## 安装

```powershell
cd C:\Users\Administrator\.codex-tmp\sub2api-account-import\oauth-console
py -m pip install -e ".[dev]"
```

如果机器没有联网，也可以使用当前环境已有的 `websocket-client`、`psutil` 和 `pytest`，直接运行源码。

## 图形 Web 控制台

1. 先打开并登录目标 AdsPower/SunBrowser profile，确保 CPA 页面也保持登录。
2. 启动本地控制台：

   ```powershell
   py -m oauth_console web
   ```

3. 浏览器打开 `http://127.0.0.1:8765/`。
4. 填写 profile/window ID、账号文件路径、账号索引（从 0 开始）、手机号和手机通道。
5. 点击“发现 CDP”确认能看到本地端口，再点击“开始授权”。
6. 流程会自动完成邮箱和密码；遇到身份验证器页面时，Web 控制台立即显示 TOTP，点击确认后提交；遇到手机验证码页面时，输入短信验证码再提交。
7. OAuth 跳转到 `localhost:1455/auth/callback` 后，控制台校验 callback 的 `state` 与本次 CPA 会话一致，并立即提交。
8. 最后进入 `Auth Files` 读取凭据数量、active 数量和 Codex 数量。

本地控制台只监听回环地址。如需改变端口：

```powershell
py -m oauth_console web --host 127.0.0.1 --port 8766
```

前端默认端口是 8765；改变端口时需要同步修改扩展中的 `CONSOLE_EVENT_URL` 和 `popup.js`。

## CLI

```powershell
# 动态发现 AdsPower/SunBrowser CDP
py -m oauth_console discover --profile-id PROFILE_ID

# 查看当前 CDP 状态
py -m oauth_console status --profile-id PROFILE_ID

# 终端模式；第二个账号的索引为 1
py -m oauth_console run --profile-id PROFILE_ID --account-index 1 --phone PHONE --country GB --channel sms
```

`--auto-totp` 可以自动提交 TOTP，但默认不启用；`--keep-target` 会保留授权标签页，默认完成后关闭以减少 callback 出现在浏览器历史中的时间。

## 浏览器插件

插件目录：`extension/`。

1. 先启动 Web 控制台。
2. 在 AdsPower/SunBrowser 的扩展管理页开启开发者模式。
3. 选择“加载已解压的扩展程序”，选中本项目的 `extension` 目录。
4. 在目标 profile 中启用 `OAuth Console Bridge`。
5. 点击插件图标可以查看当前页面的 host/path、页面阶段和验证通道是否存在，也可以打开 Web 控制台。

插件是观察/桥接层，不代替 CDP 自动化；它不会读取任何输入框的 value，也不会发送密码、验证码、OAuth 参数值或 token。

## 流程状态机

```text
CPA #/oauth
  -> Start Codex Login
  -> 新 Authorization URL + expected state
  -> 同一 AdsPower profile 打开 auth.openai.com
  -> 邮箱 Continue（一次）
  -> 密码 Continue（一次）
  -> 身份验证器 TOTP 人工停点
  -> 如出现 /add-phone：选择 GB + 可见 SMS/WhatsApp + 手机号
  -> /phone-verification：人工输入短信验证码
  -> Allow/Authorize/Confirm
  -> localhost:1455/auth/callback
  -> 校验 code/state 存在且 state 匹配
  -> CPA Callback URL 输入框 + Submit Callback URL
  -> #/auth-files 数量核验
```

## 排障

- `no local CDP endpoint found`：保持 AdsPower profile 窗口打开；确认本机允许读取监听端口。
- `multiple CDP endpoints found`：使用 `--cdp-port` 指定 `discover` 输出的端口。
- `CPA 未生成新的授权链接`：重新进入 `#/oauth`，点击一次 `Start Codex Login`；不要使用旧 URL。
- `授权会话已过期` 或 CPA callback timeout：重新开始一整次 OAuth，使用同一轮生成的 callback；旧 state 不能复用。
- `没有可见的 SMS/WhatsApp 选项`：控制台不会注入隐藏 channel 字段；请在浏览器页面人工确认通道或更换验证方式。
- `Auth Files` 数量没有变化：确认 callback 的 state 与本次 CPA 会话匹配，并在回调产生后立即提交。

## 验证

```powershell
py -m compileall -q oauth_console
pytest -q
```
