#!/usr/bin/env node
// 算术验证码登录闭环（V3 新增）：取码→识别→填入→提交→验证，失败自动刷新重试，连续3次失败才转人工。
// 遵循约定：每次尝试都是完整闭环；识别错误/后端报错都算一次失败；禁止识别不出来就问用户；禁止无限重试。
// 用法：
//   node captcha_login_closedloop.js --url http://host/ --user demo_user \
//     --out ./login-out [--max-tries 3] [--headless]
// 识别方式：优先 --answer-cmd（外部OCR命令，stdout输出答案）；否则输出验证码图到 --out/captcha-N.png 供视觉识别，
// 由调用方写入 --out/answer-N.txt（agent 视觉识别后写入），脚本轮询读取并继续闭环。
// 模块解析：优先 playwright，缺失时回退 playwright-core（CDP 场景无需下载浏览器）。
// 支持 NODE_PATH 指向已装 node_modules 的目录（发布包默认不内置依赖）。
let chromium;
try { ({ chromium } = require('playwright')); }
catch (_) { ({ chromium } = require('playwright-core')); }
const fs = require('fs');
const path = require('path');

function parseArgs() {
  const o = { maxTries: 3, out: path.join(process.cwd(), 'login-out'), waitMs: 120000, headless: true };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') o.url = argv[++i];
    else if (a === '--user') o.user = argv[++i];
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--max-tries') o.maxTries = parseInt(argv[++i], 10);
    else if (a === '--wait-ms') o.waitMs = parseInt(argv[++i], 10);
    else if (a === '--answer-cmd') o.answerCmd = argv[++i];
    else if (a === '--headless') o.headless = true;
    else if (a === '--headed') o.headless = false;
    else if (a === '--cdp') o.cdp = argv[++i] || 'http://localhost:9222';
  }
  if (!o.url || !o.user) { console.error('必须提供 --url 与 --user'); process.exit(2); }
  o.password = process.env.QA_AUTH_TOKEN;
  if (!o.password) { console.error('密码走环境变量 QA_AUTH_TOKEN，不落盘'); process.exit(2); }
  return o;
}

function loginUrl(base) {
  if (/\/login\/?$/.test(base)) return base;
  return base.replace(/\/$/, '') + '/login';
}

async function getCaptchaFromPage(page) {
  // 尝试常见验证码 img 选择器，返回 {src, uuid}
  const selectors = ['img.login-code-img', 'img[src^="data:image"]', '.captcha img', 'img[alt*="验证码"]'];
  for (const sel of selectors) {
    const el = page.locator(sel).first();
    if (await el.count().catch(() => 0)) {
      const src = await el.getAttribute('src');
      if (src && src.startsWith('data:image')) return { src, selector: sel };
    }
  }
  return null;
}

async function readAnswer(o, n, captchaPath) {
  // 方式1：外部 OCR 命令
  if (o.answerCmd) {
    const { execSync } = require('child_process');
    try {
      const ans = execSync(`${o.answerCmd} "${captchaPath}"`, { encoding: 'utf8', timeout: 15000 }).trim();
      if (ans) return ans;
    } catch (e) { /* OCR 失败计入本次失败 */ }
    return null;
  }
  // 方式2：等待调用方（agent 视觉识别）写入 answer-N.txt
  const answerFile = path.join(o.out, `answer-${n}.txt`);
  const start = Date.now();
  while (Date.now() - start < o.waitMs) {
    if (fs.existsSync(answerFile)) {
      const v = fs.readFileSync(answerFile, 'utf8').trim();
      if (v) { fs.unlinkSync(answerFile); return v; }
    }
    await new Promise(r => setTimeout(r, 300));
  }
  return null;
}

async function isLoggedIn(page) {
  const url = page.url();
  if (/\/login/.test(url)) return false;
  const body = await page.locator('body').innerText({ timeout: 5000 }).catch(() => '');
  return !/欢迎登录|记住密码|登录首页/.test(body);
}

(async () => {
  const o = parseArgs();
  fs.mkdirSync(o.out, { recursive: true });
  let browser, page, context;
  if (o.cdp) {
    browser = await chromium.connectOverCDP(o.cdp);
    context = browser.contexts()[0];
    page = context.pages()[0] || await context.newPage();
    console.log(`[CDP模式] 附加已有浏览器：${o.cdp}`);
  } else {
    browser = await chromium.launch({ headless: o.headless });
    context = await browser.newContext();
    page = await context.newPage();
  }
  const url = loginUrl(o.url);
  const log = [];

  for (let n = 1; n <= o.maxTries; n++) {
    const rec = { try: n, ok: false };
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForTimeout(500);
      const cap = await getCaptchaFromPage(page);
      if (!cap) { rec.error = '未找到验证码图片'; log.push(rec); continue; }
      const b64 = cap.src.split(',')[1];
      const capPath = path.join(o.out, `captcha-${n}.png`);
      fs.writeFileSync(capPath, Buffer.from(b64, 'base64'));
      rec.captcha = capPath;
      console.log(`[尝试 ${n}/${o.maxTries}] 验证码已保存：${capPath}`);

      const answer = await readAnswer(o, n, capPath);
      if (!answer) { rec.error = '答案超时未获得（OCR失败或人工未写入）'; log.push(rec); console.log(rec.error); continue; }

      // 关键：同一页面会话填入并提交（重新 goto 会导致验证码不一致）
      const inputs = page.locator('input:visible');
      const cnt = await inputs.count();
      if (cnt < 2) { rec.error = '登录表单输入框不足'; log.push(rec); continue; }
      await inputs.nth(0).fill(o.user);
      await inputs.nth(1).fill(o.password);
      // 验证码输入框：placeholder 含"验证码"或第3个可见文本框
      let codeInput = page.locator('input[placeholder*="验证码"]:visible').first();
      if (!(await codeInput.count().catch(() => 0))) codeInput = inputs.nth(2);
      await codeInput.fill(answer);

      // 提交
      const btn = page.locator('button:visible').filter({ hasText: /登\s*录|登\s*入|Login/ }).first();
      if (await btn.count().catch(() => 0)) await btn.click({ force: true });
      else await page.keyboard.press('Enter');
      await page.waitForTimeout(2500);

      rec.ok = await isLoggedIn(page);
      rec.url = page.url();
      rec.answer = answer;
      log.push(rec);
      if (rec.ok) {
        // 导出 cookie 中的 token（若依框架 token 在 Cookie(Admin-Token)，非 localStorage）
        const cookies = await context.cookies();
        const tk = cookies.find(c => /token/i.test(c.name));
        // 会话凭据仅在内存中复用，不写入任何文件
        console.log(`[尝试 ${n}] 登录成功${tk ? '，token 已导出' : ''}`);
        break;
      }
      console.log(`[尝试 ${n}] 登录失败（验证码错误或后端异常），准备重试`);
      // 刷新验证码：点击验证码图片换一张
      const capEl = page.locator(cap.selector).first();
      if (await capEl.count().catch(() => 0)) await capEl.click({ force: true }).catch(() => {});
    } catch (e) {
      rec.error = String(e.message || e).slice(0, 200);
      log.push(rec);
      console.log(`[尝试 ${n}] 异常：${rec.error}`);
    }
  }

  fs.writeFileSync(path.join(o.out, 'login_attempts.json'), JSON.stringify(log, null, 2));
  const success = log.some(r => r.ok);
  if (!success) {
    console.error(`连续 ${o.maxTries} 次因验证码相关问题未登录成功，按约定转人工接入。答案文件写入 ${o.out}/answer-N.txt`);
    process.exit(1);
  }
  if (o.cdp) console.log('登录态已写入浏览器会话（CDP模式保持浏览器运行，可直接执行用例）');
  else await browser.close();
})().catch(e => { console.error('ERR:', e.message); process.exit(1); });
