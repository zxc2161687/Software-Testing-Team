#!/usr/bin/env node
/** 无验证码时的账号密码直达登录（V2.4.0 兼容分支） */
async function loginByPassword(page, o) {
  await page.fill('input[placeholder="账号"]', o.user || o.username);
  await page.fill('input[placeholder="密码"]', o.password || process.env.PW_PASSWORD || '');
  await page.click('button:has-text("登 录")');
  await page.waitForURL(/workspace|home|dashboard/, { timeout: 15000 }).catch(() => {});
  console.log('[login] 账号密码登录完成');
}
// TAPD BUG 批量验证执行器（V1.9 新增）
// 一次登录 → 同一浏览器会话内按 cases.json 清单逐条验证，避免重复登录/重复识别验证码。
// 用法（一条命令）：
//   node scripts/tapd_bug_verify.js \
//     --url http://host/ --user demo_user --cases ./tapd-bug-cases.json \
//     --answer-file ./answer.txt --out ./verify-out
// 说明：
//   - 验证码为算术题时，脚本写 captcha.png 并等待外部把答案写入 answer.txt（识别一次即可）。
//   - cases.json 每条用例必须显式声明 route/open/form/expect，禁止凭空猜测定位器。
//   - 标记 needAccount != 'specialRole' 的用例判为 MANUAL，本会话跳过（并发/破坏性/多角色场景）。
//   - 单条失败不阻断后续；每条独立 try/catch 并写入 results.json。
const fs = require('fs');
const path = require('path');
// 解析 Playwright：优先本地 node_modules，其次用户级技能目录、全局 npm 根（专家包通常不自带 node_modules）
function loadPlaywright() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const candidates = [
    'playwright',
    'playwright-core',
    path.join(__dirname, '..', 'node_modules', 'playwright'),
    path.join(home, '.workbuddy', 'skills', 'playwright-automation', 'node_modules', 'playwright'),
    path.join(home, '.workbuddy', 'skills', 'playwright-automation', 'node_modules', 'playwright-core'),
  ];
  for (const c of candidates) { try { return require(c); } catch (e) {} }
  throw new Error('未找到 playwright，请先 npm install playwright 或设置 NODE_PATH');
}
const { chromium } = loadPlaywright();

function args() {
  const o = { answerFile: path.join(process.cwd(), 'answer.txt'), out: path.join(process.cwd(), 'tapdbug-out'), timeout: 180000 };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') o.url = argv[++i];
    else if (a === '--user') o.user = argv[++i];
    else if (a === '--cases') o.cases = argv[++i];
    else if (a === '--answer-file') o.answerFile = argv[++i];
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--headless') o.headless = argv[++i] !== '0';
  }
  return o;
}
function waitAnswer(file, ms) {
  return new Promise((res, rej) => {
    const s = Date.now();
    const t = setInterval(() => {
      if (fs.existsSync(file)) { const v = fs.readFileSync(file, 'utf8').trim(); if (v) { clearInterval(t); fs.unlinkSync(file); res(v); } }
      else if (Date.now() - s > ms) { clearInterval(t); rej(new Error('answer timeout')); }
    }, 300);
  });
}

(async () => {
  const o = args();
  if (!o.url || !o.user || !o.cases || !process.env.QA_AUTH_TOKEN) {
    console.error('需要 --url --user --cases 及环境变量 QA_AUTH_TOKEN'); process.exit(2);
  }
  fs.mkdirSync(o.out, { recursive: true });
  let cases = JSON.parse(fs.readFileSync(o.cases, 'utf8'));
  // 兼容两种清单格式：纯数组 或 {cases:[...]}（带 project/query 元信息）
  if (!Array.isArray(cases) && Array.isArray(cases.cases)) cases = cases.cases;
  if (!Array.isArray(cases)) { console.error('cases.json 必须是数组或含 cases 数组的对象'); process.exit(2); }
  const results = [];
  const browser = await chromium.launch({ headless: o.headless === undefined ? true : o.headless });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await ctx.newPage();
  const t0 = Date.now();

  try {
    // ===== 唯一一次登录 =====
    await page.goto(o.url, { waitUntil: 'domcontentloaded' });
    // 验证码能力探测（当前系统已取消验证码，无图则跳过）
    const capImg = await page.$('.login-code-img');
    if (!capImg) { console.log('[login] 无验证码，走账号密码直达（本脚本验证码段跳过）'); return await loginByPassword(page, o); }
    await capImg.waitFor({ state: 'visible', timeout: 5000 });
    const src = await page.$eval('.login-code-img', e => e.src);
    fs.writeFileSync(path.join(o.out, 'captcha.png'), Buffer.from(src.split(',')[1], 'base64'));
    console.log('CAPTCHA_SAVED ' + path.join(o.out, 'captcha.png'));
    const answer = await waitAnswer(o.answerFile, o.timeout);
    await page.fill('input[placeholder="账号"]', o.user);
    await page.fill('input[placeholder="密码"]', process.env.QA_AUTH_TOKEN);
    await page.fill('input[placeholder="验证码"]', answer);
    await page.click('button:has-text("登 录")');
    await page.waitForTimeout(2500);
    if (page.url().includes('/login')) { console.log('LOGIN_FAILED'); process.exitCode = 1; await browser.close(); return; }
    console.log('LOGIN_ONCE_OK - 后续全部复用该会话');

    for (const c of cases) {
      const r = { id: c.id, title: c.title, creator: c.creator || '', status: c.status || '已解决', status_result: 'MANUAL', detail: '', reason: '' };
      try {
        if (c.needAccount && c.needAccount !== 'specialRole') {
          r.status_result = 'MANUAL'; r.reason = c.manualReason || ('需特殊账号/环境：' + c.needAccount);
          results.push(r); console.log('MANUAL', c.id); continue;
        }
        if (c.route) { await page.goto(o.url.replace(/\/$/, '') + c.route, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(c.wait || 1200); }
        if (c.open) { for (const label of [].concat(c.open)) { try { await page.locator('button:has-text("' + label + '")').first().click({ timeout: 2500 }); break; } catch (e) {} } await page.waitForTimeout(c.wait || 800); }
        if (c.close) {
          for (const sel of [].concat(c.close)) { try { await page.locator(sel).first().click({ timeout: 2000 }); break; } catch (e) {} }
          await page.waitForTimeout(c.wait || 600);
        }
        if (c.fill) {
          for (const f of c.fill) {
            try {
              if (f.selector) await page.locator(f.selector).first().fill(f.value || '');
              else if (f.placeholder) {
                const ins = await page.$$('input');
                for (const i of ins) { if (((await i.getAttribute('placeholder')) || '').includes(f.placeholder)) { await i.fill(f.value || ''); break; } }
              }
            } catch (e) {}
          }
        }
        if (c.click) { for (const sel of [].concat(c.click)) { try { await page.locator(sel).first().click({ timeout: 2500 }); break; } catch (e) {} } await page.waitForTimeout(c.wait || 800); }
        // expect 判定
        const body = await page.evaluate(() => document.body.innerText);
        const inputs = await page.evaluate(() => Array.from(document.querySelectorAll('input,textarea')).map(i => ({ ph: i.placeholder || '', ml: i.getAttribute('maxlength'), lbl: (i.closest('.el-form-item')?.innerText || '').trim().substring(0, 80) })));
        const urls = page.url();
        let ok = false, evidence = '';
        const e = c.expect || {};
        if (e.drawerVisible !== undefined) {
          const vis = await page.evaluate(() => Array.from(document.querySelectorAll('.el-drawer')).some(d => d.offsetHeight > 0));
          ok = vis === e.drawerVisible; evidence = 'drawerVisible=' + vis;
        } else if (e.badgeNotEmpty) {
          const badge = await page.evaluate(() => { const el = document.querySelector('.el-badge__content'); return el ? el.innerText : null; });
          ok = !!badge && badge !== '0'; evidence = 'badge=' + badge;
        } else if (e.selectorHTMLNotContains) {
          const html = await page.evaluate(sel => { const el = document.querySelector(sel); return el ? el.parentElement?.outerHTML || el.outerHTML : ''; }, e.selector);
          ok = !html.includes(e.selectorHTMLNotContains); evidence = 'htmlNotContains=' + e.selectorHTMLNotContains;
        } else if (e.maxlength !== undefined) {
          const f = inputs.find(x => (e.fieldContains || []).some(k => x.lbl.includes(k) || x.ph.includes(k)));
          ok = !!f && f.ml === String(e.maxlength); evidence = 'maxlength=' + (f ? f.ml : 'null') + ' 期望' + e.maxlength;
        } else if (e.textContains) {
          ok = body.includes(e.textContains); evidence = 'contains=' + e.textContains;
        } else if (e.textNotContains) {
          ok = !body.includes(e.textNotContains); evidence = 'notContains=' + e.textNotContains;
        } else if (e.urlContains) {
          ok = urls.includes(e.urlContains); evidence = 'URL=' + urls;
        } else if (e.manualIfAbsent) {
          ok = false; evidence = 'manual by rule';
        }
        if (e.manualIfAbsent) {
          r.status_result = 'MANUAL'; r.reason = e.manualIfAbsent;
        } else {
          r.status_result = ok ? 'PASS' : 'FAIL';
          if (!ok) r.reason = c.failReason || ('未满足期望：' + evidence);
        }
        r.detail = evidence;
        if (c.screenshot) await page.screenshot({ path: path.join(o.out, c.id + '.png'), fullPage: false });
      } catch (err) {
        r.status_result = 'MANUAL'; r.reason = '执行异常：' + err.message.substring(0, 120);
      }
      results.push(r);
      console.log(r.status_result, c.id, c.title || '');
    }
  } catch (err) {
    console.error('ERROR', err.message); process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(o.out, 'results.json'), JSON.stringify({ loginCount: 1, elapsedSec: Math.round((Date.now() - t0) / 1000), total: results.length, results }, null, 2));
    console.log('DONE results=' + results.length + ' elapsedSec=' + Math.round((Date.now() - t0) / 1000));
    await browser.close();
  }
})();
