
/** 无验证码时的账号密码直达登录（V2.4.0 兼容分支） */
async function loginByPassword(page, o) {
  await page.fill('input[placeholder="账号"]', o.user || o.username);
  await page.fill('input[placeholder="密码"]', o.password || process.env.PW_PASSWORD || '');
  await page.click('button:has-text("登 录")');
  await page.waitForURL(/workspace|home|dashboard/, { timeout: 15000 }).catch(() => {});
  console.log('[login] 账号密码登录完成');
}
// 方案③：CDP 附加已有浏览器，在后台标签页执行测试（最小侵入/可实时观察）
// 连接你日常使用的 Chrome/Edge（需先开启远程调试），新建后台 tab 执行，完成后只关闭自建 tab。
// 密码走环境变量 QA_AUTH_TOKEN，不落盘；验证码答案由外部写入 answer-file。
//
// 前置：在浏览器地址栏打开 chrome://inspect/#remote-debugging 或 edge://inspect/#remote-debugging，
//       勾选 "Allow remote debugging for this browser instance"。
//
// 用法:
//   node scripts/cdp_runner.js \
//     --endpoint http://localhost:9222 \
//     --url http://host/ --user demo_user --answer-file ./answer.txt \
//     --scenario ./after-login.json --out ./cdp-out [--slowmo 500] [--observe]

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

function args() {
  const o = { endpoint: 'http://localhost:9222', answerFile: path.join(process.cwd(), 'answer.txt'),
              out: process.cwd(), slowmo: 300, observe: false };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--endpoint') o.endpoint = argv[++i];
    else if (a === '--url') o.url = argv[++i];
    else if (a === '--user') o.user = argv[++i];
    else if (a === '--answer-file') o.answerFile = argv[++i];
    else if (a === '--scenario') o.scenario = argv[++i];
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--slowmo') o.slowmo = parseInt(argv[++i], 10);
    else if (a === '--observe') o.observe = true;
  }
  return o;
}
function waitAnswer(file, ms) {
  return new Promise((res, rej) => {
    const s = Date.now();
    const t = setInterval(() => {
      if (fs.existsSync(file)) { const v=fs.readFileSync(file,'utf8').trim(); if(v){clearInterval(t);fs.unlinkSync(file);res(v);} }
      else if (Date.now()-s>ms) { clearInterval(t); rej(new Error('answer timeout')); }
    }, 300);
  });
}
const log = m => { console.log(m); fs.appendFileSync(path.join(process.cwd(),'cdp-run.log'), m+'\n'); };

async function runScenario(page, sc, out, observe) {
  const events = [];
  for (const step of (sc.steps || [])) {
    const label = step.label || step.type;
    try {
      if (observe) await page.evaluate(([l]) => {
        const d = document.createElement('div');
        d.textContent = '▶ ' + l;
        d.style.cssText = 'position:fixed;top:8px;left:8px;z-index:2147483647;background:#222;color:#fff;padding:6px 10px;font:13px sans-serif;border-radius:4px';
        d.id = '__qa_step_banner'; document.body.appendChild(d);
      }, [label]);
      if (step.type === 'goto') await page.goto(step.url, { waitUntil: step.waitUntil || 'domcontentloaded' });
      else if (step.type === 'click') await page.click(step.selector);
      else if (step.type === 'fill') await page.fill(step.selector, step.value || '');
      else if (step.type === 'wait') await page.waitForTimeout(step.ms || 1000);
      else if (step.type === 'eval') {
        const v = await page.evaluate(step.code);
        if (step.saveAs) fs.writeFileSync(path.join(out, step.saveAs + '.txt'), String(v));
        events.push({ label, ok: true, note: String(v).slice(0, 200) });
        continue;
      }
      else if (step.type === 'screenshot') await page.screenshot({ path: path.join(out, (step.name||'shot')+'.png'), fullPage: true });
      events.push({ label, ok: true });
      log('  STEP ' + label + ' ✓');
    } catch (e) { events.push({ label, ok: false, error: e.message }); log('  STEP ' + label + ' ✗ ' + e.message); }
  }
  return events;
}

(async () => {
  const o = args();
  if (!o.url || !o.user || !process.env.QA_AUTH_TOKEN) {
    console.error('需要 --url --user 及环境变量 QA_AUTH_TOKEN'); process.exit(2);
  }
  fs.mkdirSync(o.out, { recursive: true });
  let browser, page, createdPage = false;
  try {
    browser = await chromium.connectOverCDP(o.endpoint, {
      slowMo: o.slowmo,
      noDefaults: true,   // v1.60: 不覆盖用户浏览器的既有上下文设置
      timeout: 30000
    });
    log('CDP_CONNECTED ' + o.endpoint);
    // 关键：新建独立后台标签页，不动用户已有 tab
    const ctx = browser.contexts()[0];
    page = await ctx.newPage();
    createdPage = true;
    log('BACKGROUND_TAB_CREATED (用户原有标签页未受影响)');

    await page.goto(o.url, { waitUntil: 'domcontentloaded' });
    // 验证码能力探测（当前系统已取消验证码，无图则跳过）
    const capImg = await page.$('.login-code-img');
    if (!capImg) { console.log('[login] 无验证码，走账号密码直达（本脚本验证码段跳过）'); return await loginByPassword(page, o); }
    await capImg.waitFor({ state: 'visible', timeout: 5000 });
    const src = await page.$eval('.login-code-img', e => e.src);
    fs.writeFileSync(path.join(o.out, 'captcha.png'), Buffer.from(src.split(',')[1], 'base64'));
    log('CAPTCHA_SAVED — 请用视觉识别算式并写入 ' + o.answerFile);
    const answer = await waitAnswer(o.answerFile, 120000);
    log('ANSWER=' + answer);
    await page.fill('input[placeholder="账号"]', o.user);
    await page.fill('input[placeholder="密码"]', process.env.QA_AUTH_TOKEN);
    await page.fill('input[placeholder="验证码"]', answer);
    await page.click('button:has-text("登 录")');
    await page.waitForTimeout(2500);
    if (page.url().includes('/login')) { log('LOGIN_FAILED'); process.exitCode = 1; }
    else {
      log('LOGIN_OK ' + page.url());
      if (o.scenario) {
        const sc = JSON.parse(fs.readFileSync(o.scenario, 'utf8'));
        const events = await runScenario(page, sc, o.out, o.observe);
        fs.writeFileSync(path.join(o.out, 'scenario-events.json'), JSON.stringify(events, null, 2));
        log('SCENARIO_DONE steps=' + events.length);
      }
      await page.screenshot({ path: path.join(o.out, 'final.png'), fullPage: true });
      log('FINAL_SNAPSHOT_SAVED');
    }
  } catch (e) { log('ERROR=' + e.message); process.exitCode = 1; }
  finally {
    // 只关闭自己创建的标签页，保留用户浏览器与原有 tab
    if (createdPage) { try { await page.close(); log('OWN_TAB_CLOSED (浏览器保持运行)'); } catch(e){} }
    if (browser) { try { await browser.close(); } catch(e){} } // CDP 下 close 只断开连接，不关闭浏览器
  }
})();
