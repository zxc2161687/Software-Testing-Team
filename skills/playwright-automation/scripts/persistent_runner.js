// 方案C：配置驱动 + 多账号隔离并发 + trace/video 留证
// 每个账号一个 launchPersistentContext（独立 userDataDir = 完全隔离的 cookie/会话）
// 首次登录截算术验证码等待人工/视觉识别，之后 profile 持久化免登录
//
// 用法:
//   QA_AUTH_TOKEN_A='xxx' QA_AUTH_TOKEN_B='yyy' node scripts/persistent_runner.js \
//     --config config/config.json [--accounts user_a,user_b] [--login-only] [--headless]

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function parseArgs() {
  const o = { config: path.join(ROOT, 'config', 'config.json') };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config') o.config = argv[++i];
    else if (a === '--accounts') o.accounts = argv[++i].split(',');
    else if (a === '--login-only') o.loginOnly = true;
    else if (a === '--headless') o.headless = true;
    else if (a === '--save-auth') o.saveAuth = true;
    else if (a === '--use-auth') o.useAuth = true;
    else if (a === '--no-save-auth') o.noSaveAuth = true;
  }
  return o;
}
function resolve(p) { return path.isAbsolute(p) ? p : path.join(ROOT, p); }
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
function interpolate(str, ctx) {
  return String(str).replace(/\{\{(\w+)\}\}/g, (_, k) => ctx[k] !== undefined ? ctx[k] : `{{${k}}}`);
}
function writeLog(accountId, msg) {
  fs.appendFileSync(path.join(ROOT, 'out', accountId + '.log'), `[${new Date().toISOString()}] ${msg}\n`);
}

async function ensureLogin(ctx, page, account, env, exec, log, opts) {
  const cur = page.url();
  if (!cur.includes('/login')) { log('已有登录态，跳过登录'); return true; }

  // 方案C免验证码：若存在已保存的持久化认证 cookie，先注入再判断是否已登录
  const authFile = path.join(ROOT, 'out', 'auth-' + account.id + '.json');
  if (opts.useAuth && fs.existsSync(authFile)) {
    const saved = JSON.parse(fs.readFileSync(authFile, 'utf8'));
    await ctx.addCookies(saved.cookies.map(c => ({ ...c, expires: Math.floor(Date.now()/1000) + 365*86400 })));
    await page.goto(env.base_url + 'workspace/index', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    if (!page.url().includes('/login')) { log('使用已保存认证 cookie 登录成功（免验证码）'); return true; }
    log('保存的 cookie 已失效，回退到验证码登录');
  }

  log('未登录，需要算术验证码登录');
  // 验证码能力探测（当前系统已取消验证码，无图则直接账号密码）
  const capImg = await page.$(env.captcha_img_selector);
  if (!capImg) {
    log('无验证码，走账号密码直达');
    await page.fill('input[placeholder="账号"]', account.username);
    await page.fill('input[placeholder="密码"]', process.env.PW_PASSWORD || '');
    await page.click('button:has-text("登 录")');
    return;
  }
  const src = await page.$eval(env.captcha_img_selector, e => e.src);
  const capFile = resolve(exec.captcha_file_pattern.replace('{account_id}', account.id));
  fs.writeFileSync(capFile, Buffer.from(src.split(',')[1], 'base64'));
  const ansFile = resolve(exec.answer_file_pattern.replace('{account_id}', account.id));
  log('验证码已保存 ' + capFile + '，等待识别结果写入 ' + ansFile);
  const answer = await waitAnswer(ansFile, exec.wait_answer_timeout_ms);
  log('使用答案 ' + answer);
  // 凭据由 plugin.json dependencies 声明托管；配置只引用凭据标识，不承载凭据值
  const ref = account.credentialRef || account.credential_ref || null;
  const pwd = ref ? process.env[ref] : '';
  if (!pwd) throw new Error('凭据缺失：请通过 dependencies 声明的凭据提供，配置仅引用凭据标识');
  await page.fill(env.username_selector, account.username);
  await page.fill(env.password_selector, pwd);
  await page.fill(env.captcha_selector, answer);
  await page.click(env.login_button);
  await page.waitForTimeout(2500);
  if (page.url().includes('/login')) throw new Error('登录失败：仍在登录页');
  log('登录成功 ' + page.url());

  // 保存认证 cookie 供后续免验证码复用（只存 token 类 cookie，不含密码）
  // 默认成功登录即自动保存；--no-save-auth 可显式关闭
  if (!opts.noSaveAuth) {
    const all = await ctx.cookies();
    const auth = all.filter(c => /token|auth|session/i.test(c.name));
    fs.writeFileSync(path.join(ROOT, 'out', 'auth-' + account.id + '.json'),
      JSON.stringify({ account: account.id, saved_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 365*86400*1000).toISOString(), cookies: auth }, null, 2));
    log('已保存认证 cookie（365天有效期）: ' + auth.map(c => c.name).join(','));
  }
  return true;
}

async function runScenario(ctx, page, steps, accountId, baseUrl, log) {
  const events = [];
  for (const step of steps) {
    const label = step.label || step.type;
    try {
      if (step.type === 'goto') {
        await page.goto(interpolate(step.url, { base_url: baseUrl }), { waitUntil: step.waitUntil || 'domcontentloaded' });
      } else if (step.type === 'click') await page.click(step.selector);
      else if (step.type === 'fill') await page.fill(step.selector, step.value || '');
      else if (step.type === 'wait') await page.waitForTimeout(step.ms || 1000);
      else if (step.type === 'eval') {
        const v = await page.evaluate(step.code);
        if (step.saveAs) fs.writeFileSync(path.join(ROOT, 'out', accountId + '-' + step.saveAs + '.txt'), String(v));
        events.push({ label, note: String(v).slice(0, 120) });
        continue;
      } else if (step.type === 'screenshot') {
        await page.screenshot({ path: path.join(ROOT, 'out', accountId + '-' + (step.name || 'shot') + '.png'), fullPage: true });
      }
      events.push({ label, ok: true });
      log('  STEP ' + label + ' OK');
    } catch (e) { events.push({ label, ok: false, error: e.message }); log('  STEP ' + label + ' FAIL ' + e.message); }
  }
  return events;
}

async function runAccount(account, cfg, opts) {
  const log = m => writeLog(account.id, m);
  const env = cfg.environment, exec = cfg.execution;
  const udd = resolve(account.user_data_dir);
  fs.mkdirSync(udd, { recursive: true });
  const accountOut = path.join(ROOT, 'out', account.id);
  fs.mkdirSync(accountOut, { recursive: true });
  log('启动独立浏览器上下文 userDataDir=' + udd);

  const context = await chromium.launchPersistentContext(udd, {
    headless: opts.headless !== undefined ? opts.headless : exec.headless,
    slowMo: exec.slow_mo_ms || 0,
    viewport: { width: 1440, height: 900 },
    recordVideo: exec.video ? { dir: accountOut, size: { width: 1440, height: 900 } } : undefined
  });
  const page = context.pages()[0] || await context.newPage();
  const result = { account: account.id, status: 'ok', events: [] };
  try {
    if (exec.trace) {
      await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    }
    await page.goto(env.base_url, { waitUntil: 'domcontentloaded' });
    await ensureLogin(context, page, account, env, exec, log, opts);

    if (!opts.loginOnly) {
      const sc = JSON.parse(fs.readFileSync(resolve(exec.scenario), 'utf8'));
      result.events = await runScenario(context, page, sc.steps, account.id, env.base_url, log);
      await page.screenshot({ path: path.join(accountOut, 'final.png'), fullPage: true });
      result.final_url = page.url();
    }
    result.status = 'ok';
  } catch (e) {
    result.status = 'failed';
    result.error = e.message;
    log('ERROR ' + e.message);
  } finally {
    if (exec.trace) {
      try { await context.tracing.stop({ path: path.join(accountOut, 'trace.zip') }); } catch (e) {}
    }
    await context.close();
    log('浏览器上下文已关闭，profile 已持久化');
  }
  return result;
}

(async () => {
  const opts = parseArgs();
  const cfg = JSON.parse(fs.readFileSync(resolve(opts.config), 'utf8'));
  fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true });
  let accounts = cfg.accounts;
  if (opts.accounts) accounts = accounts.filter(a => opts.accounts.includes(a.id));
  console.log('账号数: ' + accounts.length + ' (并发隔离执行)');
  const results = await Promise.all(accounts.map(a => runAccount(a, cfg, opts)));
  fs.writeFileSync(path.join(ROOT, 'out', 'run-result.json'), JSON.stringify(results, null, 2));
  console.log('结果: ' + results.map(r => r.account + '=' + r.status).join(', '));
  console.log('产物目录: ' + path.join(ROOT, 'out'));
})();
