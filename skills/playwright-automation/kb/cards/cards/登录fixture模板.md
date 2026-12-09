# 登录 fixture 模板（KB-AST-004）

> 用途：一次登录、全会话复用，杜绝批量执行时每条用例重复登录
> 依据：复盘 2.4（8 条 BUG 产生 8 次登录/8 次验证码）与用户要求 1

---

## 一、fixture 职责

| 阶段 | 动作 | 判据 |
|---|---|---|
| setup | 读 `config/env` 的 BASE_URL / 账号 → 启动浏览器 → 登录一次 → 保存 context | 登录成功且 cookie 有效 |
| 执行 | 全部用例共用同一 context/page | login_count 恒为 1 |
| teardown | 统一关闭 context 与 browser | 无残留进程 |

**边界**：登录只识别一次验证码；会话失效时全局重登一次，不允许逐条用例重登。

---

## 二、代码模板（Playwright）

```javascript
// fixture: authContext
const { chromium } = require('playwright');
const env = require('../config/env');

let context = null;

async function setupAuth() {
  if (context) return context;                 // 已登录直接复用
  const browser = await chromium.launch({ headless: env.headless !== false });
  context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(env.baseUrl, { waitUntil: 'domcontentloaded' });
  // 账号从配置读取，用例不写死
  await page.locator('input[name="username"]').fill(env.account.user);
  await page.locator('input[name="password"]').fill(env.account.password);
  // 验证码只在此处识别一次
  await handleCaptchaOnce(page);
  await page.waitForURL(url => !url.pathname.includes('/login'));
  return context;
}

function handleCaptchaOnce(page) {
  // 优先复用认证；需识别时走多模态读取，不在对话中索取
  // 详见 references/captcha-closedloop.md
}

module.exports = { setupAuth };
```

---

## 三、用例侧使用

```javascript
const { setupAuth } = require('./fixtures/auth.fixture');

(async () => {
  const ctx = await setupAuth();          // 只登录一次
  for (const c of cases) {
    const page = await ctx.newPage();
    await runCase(page, c);                // 同会话逐条
    await page.close();
  }
})();
```

---

## 四、检查项

- [ ] 用例文件内无明文账号、密码、IP（由 KB-RULE-012 校验）
- [ ] `login_count` 统计为 1
- [ ] 验证码识别次数为 1
- [ ] 会话失效时全局重登一次，不逐条重登
- [ ] teardown 释放浏览器资源
