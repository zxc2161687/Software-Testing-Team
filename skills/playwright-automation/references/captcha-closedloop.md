# 算术验证码登录：三次完整闭环（V3 强制约定）

> 来源：示例会展项目实测。v2 的 `arithmetic_captcha_login.js` 只做"等待外部写答案"，
> 常出现识别一次失败就转人工，违反"脚本三次失败后人工接入"约定，V3 修正。

## 一、约定（不可违背）

- **每次尝试必须是完整闭环**：取验证码 → 识别 → 填入 → 提交登录 → 验证是否登录成功。
- **一次失败的定义**：验证码识别错误、后端报错、超时——都算一次失败。
- **连续 3 次**因验证码相关问题失败，才暂停转人工。
- 禁止第 1 次识别不出来就问用户；禁止无限重试/反复刷屏超过 3 次。

## 二、工具

`scripts/captcha_login_closedloop.js`：

```bash
# 方式A：外部 OCR 命令（stdout 输出答案）
node scripts/captcha_login_closedloop.js \
  --url http://host/ --user demo_user --answer-cmd 'python ocr.py' --out ./login-out

# 方式B：agent 视觉识别（脚本存图到 login-out/captcha-N.png，agent 识别后写 answer-N.txt）
node scripts/captcha_login_closedloop.js \
  --url http://host/ --user demo_user --out ./login-out --max-tries 3
```

脚本输出：
- `login-out/captcha-N.png` — 第 N 次验证码图（供识别）；
- `login-out/answer-N.txt` — 调用方写入答案后脚本继续；
- 会话凭据由 WorkBuddy 凭据依赖统一托管，不在包内落盘；执行器在内存中复用登录态。
- `login-out/login_attempts.json` — 三次尝试的完整记录（退出码 1 表示需人工）。

## 三、实测坑（必看）

1. **同会话取码与提交**：`grab` 与 `submit` 必须在同一页面会话；若 submit 前重新 `goto /login`，
   验证码会刷新导致"验证码错误"。脚本内已按同会话实现；不要拆成两次独立页面加载。
2. **验证码图片刷新**：登录失败后图片不会自动换，需点击验证码图片（`img.login-code-img`）触发刷新，
   否则第 2、3 次用的是同一张（识别过但已失效）。
3. **识别增强**：字符扭曲时依次尝试 原图 → 放大8倍+对比度2.5 → 蓝色通道二值化
   （`b>r+25 and b>g+5` 保留黑字）。实测"0+8=8""9*7=63"用二值化可辨认。
4. **会话凭据**：登录后凭据存于浏览器会话 Cookie，由执行器在内存中复用；
   不在包内落盘任何凭据文件，凭据来源按 plugin.json 的 dependencies 声明。
5. **登录成功判定**：看 URL 不再含 `/login` 且 body 不含"欢迎登录/记住密码"，
   不要只看按钮点击是否报错。

## 四、三次失败后的结构化处理

三次识别失败后，脚本以退出码 1 终止，并输出结构化结果文件：
- `login_attempts.json`：记录每次识别答案与失败原因；
- `login-out/captcha-3.png`：最后一张验证码图，供多模态识别工具读取；
- 调用方通过多模态识别能力读取验证码图，将算术题答案写入 `login-out/answer.txt` 后继续，全程不在对话中索取凭据或验证码；
- 获取答案后立即继续，不重复尝试。
