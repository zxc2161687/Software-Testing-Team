# CDP 低干扰模式（方案③）— 附加用户已有浏览器

在用户日常 Chrome/Edge 中，通过后台标签页执行测试，不抢焦点、不干扰前台任务。

## 前置（用户操作，一次即可）

1. 浏览器地址栏打开 `chrome://inspect/#remote-debugging`（Edge 用 `edge://inspect/#remote-debugging`）；
2. 勾选 **Allow remote debugging for this browser instance**；
3. 保持浏览器运行（可最小化）。

## 关键坑（实测）

- Chrome 用**动态端口**（如 59657），并非固定 9222；端口与 wsPath 写在
  `%LOCALAPPDATA%\Google\Chrome\User Data\DevToolsActivePort`（Edge 在 `Microsoft\Edge\User Data\`）。
  9222 常被 Edge 或其他服务占用。
- `chrome://inspect` 开关只开 WebSocket 端点，HTTP `/json/version` 返回 404，
  Playwright `connectOverCDP` 直连 HTTP 或 ws 端点会 404/超时。
- **可靠通道**：用 web-access 的 `cdp-proxy.mjs`，它自动发现浏览器动态端口并建立连接：
  ```bash
  # 必须后台常驻启动；前台/timeout 会随命令结束退出
  cd <web-access>/scripts && node cdp-proxy.mjs --browser chrome &
  ```
  启动后 proxy 在 `http://localhost:3456`，日志显示 `proxy: ready (Chrome)`。

## Proxy API

| 操作 | 请求 |
|---|---|
| 列出标签页 | `GET /targets` |
| 建后台标签页 | `POST /new`，body 为 URL |
| 页面信息 | `GET /info?target=<id>` |
| 执行 JS | `POST /eval?target=<id>`，body 为 JS 表达式 |
| 截图 | `GET /screenshot?target=<id>&file=<path>` |
| 导航 | `POST /navigate?target=<id>`，body 为 URL |
| 关闭标签页 | `GET /close?target=<id>` |

## 执行模式

1. `POST /new` 建后台标签页（用户原有标签页不动）；
2. 在标签页内完成登录与用例（算术验证码用视觉识别算式→计算结果→eval 填入）；
3. 可用 eval 在页面顶部注入步骤横幅（`<div style="position:fixed;...">`），便于人工实时观察；
4. 全部完成后 `GET /close` **只关闭自建标签页**，浏览器与用户标签页保持原样。

## 适用场景与边界

- 适用：需人工实时观察、又不能干扰前台办公的测试执行；
- 边界：proxy 通道基于 CDP，仅 Chromium 系浏览器；连接保真度略低于 Playwright 原生协议；
- 若只需后台批量执行，仍用无头 `headless` shell 更省资源。

## V1.9 环境快照 / 重置与大文件（建议 9）

- 造数前后各存 `env-snapshot.json`（关键实体总数、造数 ID、环境 URL），供「页面显示 0 条」时判定是前置缺失还是环境被重置；
- 重置按 `【示例前缀】` 前缀走 UI 清理（红线：禁止 DELETE 接口）；脚本见 `ui-seeding-playbooks.md` 通用踩坑清单第 6 条；
- 大文件上传改用接口上传或预置文件服务（fixture），避免 UI 传超大文件导致后台标签页超时；须在用例备注写明 `upload_via=fixture` 并经主理人确认。
