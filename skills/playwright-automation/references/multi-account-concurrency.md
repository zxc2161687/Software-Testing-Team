# 方案C：配置驱动 + 多账号隔离并发 + 轨迹留证

## 已验证结果（真实环境）

- 被测环境：http://example.test:8080/
- 双账号并发：`user_a`（demo_user/<YOUR_PASSWORD>）与 `demo_user`（demo_user/demo_user），各自独立 `userDataDir`，`Promise.all` 并发
- 结果：两账号 9 步场景全部通过，最终 URL 均为 `/workspace/messages`
- 隔离性：两个 profile 完全独立，cookie/会话不共享
- 免验证码：`--use-auth` 注入持久化认证 cookie，日志显示"使用已保存认证 cookie 登录成功（免验证码）"
- 轨迹留证：每账号独立 `trace.zip`（含网络/截图/快照）+ `*.webm` 视频 + 逐步日志 + final.png

## 文件结构

```
scheme-c/
├── config/config.json          # 环境、账号、profile、trace/video 开关、密码占位符
├── scripts/persistent_runner.js # 主执行器：多 context 并发 + trace/video + 登录
├── scenarios/workflow.json     # 要执行的用例场景（可改）
├── profiles/{account_id}/      # 各账号独立浏览器 profile（登录态隔离）
└── out/
    ├── auth-{account}.json     # 认证 cookie（免验证码用，敏感文件勿外泄）
    ├── {account}/trace.zip     # Playwright 轨迹，可用 trace viewer 回放
    ├── {account}/*.webm        # 视频录制
    ├── {account}.log           # 逐步执行日志
    └── run-result.json         # 汇总结果
```

## 使用方法

首次（需算术验证码，由多模态识别能力读取一次并写入 `out/answer_{account}.txt`，不在对话中索取验证码）：

```bash
QA_AUTH_TOKEN_A='<YOUR_PASSWORD>' QA_AUTH_TOKEN_B='demo_user' \
  node scripts/persistent_runner.js --save-auth
```

之后（全自动、零验证码、多账号并发）：

```bash
QA_AUTH_TOKEN_A='<YOUR_PASSWORD>' QA_AUTH_TOKEN_B='demo_user' \
  node scripts/persistent_runner.js --use-auth
```

只跑某账号：`--accounts user_a`；无人值守 CI：加 `--headless`。

## 配置要点

- 凭据由 plugin.json 的 dependencies 声明（`.mcp.json` tokenSchema / password 字段）统一提供，配置文件只引用凭据标识，不承载凭据值
- `headless: false` 需桌面会话；CI 用 `--headless`
- `trace` / `video` / `screenshot` 三个开关控制留证粒度
- `answer_file_pattern` / `captcha_file_pattern` 按账号隔离，避免并发时答案串号

## 注意事项

- 认证 cookie（`auth-*.json`）是敏感文件，含登录令牌，勿提交版本库或外泄
- token 有效期有限，失效时 runner 自动回退到验证码登录，需重新识别一次
- 增加账号：在 config.json 的 accounts 加一项（新 id + 新 user_data_dir），重新首次登录保存 auth
