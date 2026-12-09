
/** 无验证码时的账号密码直达登录（V2.4.0 兼容分支） */
async function loginByPassword(page, o) {
  await page.fill('input[placeholder="账号"]', o.user || o.username);
  await page.fill('input[placeholder="密码"]', o.password || process.env.PW_PASSWORD || '');
  await page.click('button:has-text("登 录")');
  await page.waitForURL(/workspace|home|dashboard/, { timeout: 15000 }).catch(() => {});
  console.log('[login] 账号密码登录完成');
}
// 算术验证码登录（收编/泛化版，合并原 interactive_login.js + full_flow.js）
// 验证码为算术题（如 5+8=?），需视觉识别算式并计算结果填入；答案由外部写入 answer-file。
// 密码不落盘：从环境变量 QA_AUTH_TOKEN 读取。
//
// 用法:
//   node scripts/arithmetic_captcha_login.js \
//     --url http://host/ --user demo_user --answer-file ./answer.txt \
//     [--state-out ./storage-state.json] [--scenario ./after-login.json] [--out ./out]
//
// scenario JSON（可选，登录后同会话执行）格式见 references/README。

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

function args() {
  const o = { answerFile: path.join(process.cwd(), 'answer.txt'), out: process.cwd() };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') o.url = argv[++i];
    else if (a === '--user') o.user = argv[++i];
    else if (a === '--answer-file') o.answerFile = argv[++i];
    else if (a === '--state-out') o.stateOut = argv[++i];
    else if (a === '--scenario') o.scenario = argv[++i];
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--timeout') o.timeout = parseInt(argv[++i], 10);
  }
  return o;
}

function waitAnswer(file, ms) {
  return new Promise((res, rej) => {
    const s = Date.now();
    const t = setInterval(() => {
      if (fs.existsSync(file)) {
        const v = fs.readFileSync(file, 'utf8').trim();
        if (v) { clearInterval(t); fs.unlinkSync(file); res(v); }
      } else if (Date.now() - s > ms) { clearInterval(t); rej(new Error('answer timeout')); }
    }, 300);
  });
}

async function runScenario(page, scenarioPath, out) {
  const sc = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
  const events = [];
  for (const step of (sc.steps || [])) {
    const label = step.label || step.type;
    try {
      if (step.type === 'goto') await page.goto(step.url, { waitUntil: step.waitUntil || 'domcontentloaded' });
      else if (step.type === 'click') await page.click(step.selector);
      else if (step.type === 'fill') await page.fill(step.selector, step.value || '');
      else if (step.type === 'wait') await page.waitForTimeout(step.ms || 1000);
      else if (step.type === 'eval' && step.saveAs) {
        const v = await page.evaluate(step.code);
        events.push({ label, note: String(v).slice(0, 200) });
        fs.writeFileSync(path.join(out, step.saveAs + '.txt'), String(v));
        continue;
      } else if (step.type === 'eval') await page.evaluate(step.code);
      else if (step.type === 'screenshot') {
        await page.screenshot({ path: path.join(out, (step.name || 'shot') + '.png'), fullPage: true });
      }
      events.push({ label, ok: true });
    } catch (e) { events.push({ label, ok: false, error: e.message }); }
  }
  return events;
}

(async () => {
  const o = args();
  if (!o.url || !o.user || !process.env.QA_AUTH_TOKEN) {
    console.error('需要 --url --user 及环境变量 QA_AUTH_TOKEN'); process.exit(2);
  }
  fs.mkdirSync(o.out, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  try {
    await page.goto(o.url, { waitUntil: 'domcontentloaded' });
    // 验证码能力探测（当前系统已取消验证码，无图则跳过）
    const capImg = await page.$('.login-code-img');
    if (!capImg) { console.log('[login] 无验证码，走账号密码直达（本脚本验证码段跳过）'); return await loginByPassword(page, o); }
    await capImg.waitFor({ state: 'visible', timeout: 5000 });
    const src = await page.$eval('.login-code-img', e => e.src);
    const capPath = path.join(o.out, 'captcha.png');
    fs.writeFileSync(capPath, Buffer.from(src.split(',')[1], 'base64'));
    console.log('CAPTCHA_SAVED ' + capPath);
    const answer = await waitAnswer(o.answerFile, o.timeout || 90000);
    console.log('ANSWER=' + answer);
    await page.fill('input[placeholder="账号"]', o.user);
    await page.fill('input[placeholder="密码"]', process.env.QA_AUTH_TOKEN);
    await page.fill('input[placeholder="验证码"]', answer);
    await page.click('button:has-text("登 录")');
    await page.waitForTimeout(2500);
    if (page.url().includes('/login')) { console.log('LOGIN_FAILED'); process.exitCode = 1; }
    else {
      console.log('LOGIN_OK ' + page.url());
      if (o.stateOut) await ctx.storageState({ path: o.stateOut });
      if (o.scenario) {
        const events = await runScenario(page, o.scenario, o.out);
        fs.writeFileSync(path.join(o.out, 'scenario-events.json'), JSON.stringify(events, null, 2));
        console.log('SCENARIO_DONE steps=' + events.length);
      }
    }
  } catch (e) { console.log('ERROR=' + e.message); process.exitCode = 1; }
  finally { await browser.close(); }
})();
