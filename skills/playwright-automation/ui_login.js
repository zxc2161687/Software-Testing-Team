// UI登录闭环（配置化兼容版）：在同一页面会话内取码→识别→填入→提交→验证
// 识别答案由外部传入(--answer)，脚本内完成取码/填入/提交/验证闭环，最多3次由外层调度
// 地址/账号/密码/路径唯一来源：config/env.json（经 config.js），脚本内无硬编码（R-026）
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const { getConfig, resolvePath } = require('./config');

const cfg = getConfig();
const MODE = process.argv[2] || 'grab';     // grab=只取验证码图片; submit=填入答案并提交验证
const ANSWER = process.argv[3] || '';
const BASE = cfg.base_url;
const CAP = resolvePath(cfg.paths.captcha_file);

(async () => {
  const b = await chromium.connectOverCDP('http://localhost:9222');
  const p = b.contexts()[0].pages()[0];
  if (MODE === 'grab') {
    // 确保停在登录页，取当前页验证码（不重新goto）
    if (!p.url().includes(cfg.login_path)) {
      await p.goto(cfg.url(cfg.login_path), { waitUntil: 'domcontentloaded' });
      await p.waitForTimeout(500);
    }
    // 点击验证码图片刷新（取新验证码）——能力探测：无验证码图则跳过（R-013）
    const img = p.locator(cfg.selectors.captcha_image);
    if (await img.count() > 0) {
      await img.first().click({ force: true });
      await p.waitForTimeout(500);
      const src = await img.first().getAttribute('src');
      fs.mkdirSync(path.dirname(CAP), { recursive: true });
      fs.writeFileSync(CAP, Buffer.from(src.split(',')[1], 'base64'));
    }
    // 同时填好账号密码，保持会话
    await p.locator(cfg.selectors.username).fill(cfg.username);
    await p.locator(cfg.selectors.password).fill(cfg.resolved_password || cfg.password);
    console.log(await img.count() > 0 ? '验证码已取，账号密码已填，会话保持中' : '当前登录页无验证码，账号密码已填，会话保持中');
  } else if (MODE === 'submit') {
    // 在当前页填验证码并提交（不重新goto）
    const capInput = p.locator(cfg.selectors.captcha_input);
    if (await capInput.count() > 0) await capInput.first().fill(ANSWER);
    const btn = p.locator(cfg.selectors.login_button).filter({ hasText: /登\s*录|登录/ }).first();
    await btn.click({ force: true });
    await p.waitForTimeout(2000);
    const url = p.url();
    const body = (await p.locator('body').innerText()).slice(0, 150).replace(/\n/g, ' | ');
    const ok = !url.includes(cfg.login_path);
    console.log('URL:', url, '| body:', body);
    if (ok) {
      const tok = await p.evaluate(function (key) { return localStorage.getItem(key); }, cfg.auth.token_storage_key);
      if (tok) {
        const tokenFile = resolvePath(cfg.paths.token_file || 'out/token.txt');
        fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
        fs.writeFileSync(tokenFile, tok);
        console.log('登录成功，token 已导出到 ' + tokenFile);
      } else console.log('登录成功');
    } else console.log('登录失败：' + body.slice(-30));
    process.exit(ok ? 0 : 1);
  }
  await b.close();
})().catch(e => { console.error('ERR:', e.message); process.exit(1); });
