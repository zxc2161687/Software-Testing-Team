/**
 * fixtures/auth.fixture.js — 登录态 fixture 与会话复用（机制化 R-013 / R-014 / R-015 / R-026）
 *
 * 能力探测（R-013）：有验证码图走外部视觉/人工兜底；无验证码直接账号密码。
 * 会话复用（R-014）：storageState 校验通过后缓存在内存，同一进程内不重复登录；
 *   每条用例仍可用 getAuthContext() 拿到独立 context（注入同一 storageState），兼顾录屏。
 * 中途过期（R-014）：refreshSession() 重新登录并把 cookie/localStorage 注入当前 context。
 * 账号来源（R-026）：只从 config/env.json 读取，禁止 admin。
 */
const fs = require('fs');
const path = require('path');
const { getConfig, resolvePath } = require('../config');
const { gotoReady } = require('../helpers/wait');

let stateCache = null; // { authFile, state, checkedAt }

function isLoginUrl(page, cfg) {
  return String(page.url()).indexOf(cfg.login_path) >= 0;
}

async function hasToken(page, cfg) {
  try {
    const ls = await page.evaluate(function (key) { return !!localStorage.getItem(key); }, cfg.auth.token_storage_key);
    if (ls) return true;
    const cookies = await page.context().cookies();
    return cookies.some(function (c) { return c.name === cfg.auth.token_storage_key || /Token/i.test(c.name); });
  } catch (_) { return false; }
}

/** 验证码能力探测：无图直接登录；有图走 opts.captchaSolver 或外部 answer 文件 */
async function detectCaptcha(page, cfg) {
  const img = page.locator(cfg.selectors.captcha_image);
  return (await img.count()) > 0 && await img.first().isVisible().catch(() => false);
}

/** 外部视觉/人工兜底：轮询 answer 文件（auto_verify.js 写出的识别结果） */
async function readAnswerFile(cfg, timeout) {
  const file = resolvePath(cfg.paths.answer_file);
  const deadline = Date.now() + (timeout || cfg.timeouts.wait_answer_ms);
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, 'utf8').trim();
      if (/^\d+$/.test(text)) return text;
    }
    await new Promise(r => setTimeout(r, 500)); // 轮询间隔；退出条件由文件内容显式决定
  }
  throw new Error('[auth] 验证码兜底超时：未从 ' + file + ' 读到答案（请接入视觉识别或人工填写）');
}

/** 登录失败时打印页面结构快照，便于快速诊断（R-013） */
async function dumpLoginFailure(page) {
  let info = '';
  try {
    info = (await page.locator('body').innerText()).slice(0, 400).replace(/\n+/g, ' | ');
  } catch (_) {}
  try {
    const inputs = await page.locator('input').evaluateAll(function (els) {
      return els.map(function (e) { return (e.getAttribute('placeholder') || '') + ':' + (e.getAttribute('type') || 'text'); });
    });
    info += ' || inputs=[' + inputs.join(', ') + ']';
  } catch (_) {}
  return info;
}

/** 在登录页完成一次显式登录 */
async function performLogin(page, cfg, opts) {
  const o = opts || {};
  await page.locator(cfg.selectors.username).fill(cfg.username);
  await page.locator(cfg.selectors.password).fill(cfg.resolved_password || cfg.password);

  if (await detectCaptcha(page, cfg)) {
    let answer;
    if (typeof o.captchaSolver === 'function') {
      answer = await o.captchaSolver(page, cfg);
    } else {
      answer = await readAnswerFile(cfg, o.answerTimeout);
    }
    await page.locator(cfg.selectors.captcha_input).fill(String(answer));
  }

  const btn = page.locator(cfg.selectors.login_button).filter({ hasText: /登\s*录|登录/ }).first();
  await btn.click();

  const deadline = Date.now() + (o.loginTimeout || cfg.timeouts.navigation_ms);
  while (Date.now() < deadline) {
    if (!isLoginUrl(page, cfg) && (await hasToken(page, cfg) || /\/index|\/workspace/.test(page.url()))) return true;
    await page.waitForTimeout(300);
  }
  throw new Error('[auth] 登录失败：' + (await dumpLoginFailure(page)));
}

/** 用已有 storageState 探测是否仍处于登录态 */
async function validateState(browser, state, cfg, opts) {
  let ctx;
  try {
    ctx = await browser.newContext({ storageState: state, viewport: cfg.viewport });
    const page = await ctx.newPage();
    await gotoReady(page, cfg.url(cfg.home_path || ''), {
      critical: [],
      timeout: opts.validateTimeout || cfg.timeouts.navigation_ms
    });
    await page.waitForTimeout(300);
    if (isLoginUrl(page, cfg)) return false;
    return await hasToken(page, cfg);
  } catch (_) {
    return false;
  } finally {
    if (ctx) await ctx.close().catch(function () {});
  }
}

/**
 * 取得一份已验证可用的 storageState（进程内缓存，不重复登录）。
 * @param {Browser} browser
 * @param {Object} opts { authFile, forceLogin, captchaSolver, maxAgeHours, validateTimeout }
 * @returns {Promise<Object>} storageState
 */
async function getAuthState(browser, opts) {
  const cfg = getConfig();
  const o = opts || {};
  const authFile = resolvePath(o.authFile || cfg.auth_file);
  const maxAgeHours = o.maxAgeHours || cfg.auth.max_age_hours || 12;
  const ageOk = fs.existsSync(authFile) && (Date.now() - fs.statSync(authFile).mtimeMs) < maxAgeHours * 3600 * 1000;

  if (stateCache && stateCache.authFile === authFile && (Date.now() - stateCache.checkedAt) < maxAgeHours * 3600 * 1000 && !o.forceLogin) {
    return stateCache.state;
  }

  let state = null;
  if (fs.existsSync(authFile)) {
    try { state = JSON.parse(fs.readFileSync(authFile, 'utf8')); } catch (_) { state = null; }
  }

  if (state && ageOk && !o.forceLogin) {
    if (await validateState(browser, state, cfg, o)) {
      stateCache = { authFile: authFile, state: state, checkedAt: Date.now() };
      return state;
    }
  }

  // 需要登录：新建干净 context 登录，成功后回写 storageState
  const ctx = await browser.newContext({ viewport: cfg.viewport });
  try {
    const page = await ctx.newPage();
    await gotoReady(page, cfg.url(cfg.login_path), { critical: [], timeout: cfg.timeouts.navigation_ms });
    await performLogin(page, cfg, o);
    state = await ctx.storageState();
    fs.mkdirSync(path.dirname(authFile), { recursive: true });
    fs.writeFileSync(authFile, JSON.stringify(state, null, 2), 'utf8');
    stateCache = { authFile: authFile, state: state, checkedAt: Date.now() };
    return state;
  } finally {
    await ctx.close().catch(function () {});
  }
}

/**
 * 取得「已复用登录态」的独立 context（每条用例可独立录视频，不重复登录）。
 * @param {Browser} browser
 * @param {Object} opts { viewport, recordVideo, contextOptions, ...getAuthState 参数 }
 */
async function getAuthContext(browser, opts) {
  const cfg = getConfig();
  const o = opts || {};
  const state = await getAuthState(browser, o);
  const contextOptions = Object.assign({
    storageState: state,
    viewport: o.viewport || cfg.viewport
  }, o.recordVideo ? { recordVideo: o.recordVideo } : {}, o.contextOptions || {});
  return browser.newContext(contextOptions);
}

/** 检测当前页是否被踢到登录页（R-014 批量中途过期） */
async function isSessionExpired(page) {
  const cfg = getConfig();
  if (!page.url() || page.url() === 'about:blank') return false; // 尚未导航，不能误判
  return isLoginUrl(page, cfg) || !(await hasToken(page, cfg));
}

/** 会话中途过期时刷新：重新登录并把 cookie/localStorage 注入当前 context */
async function refreshSession(page, browser, opts) {
  const cfg = getConfig();
  const o = Object.assign({}, opts, { forceLogin: true });
  const state = await getAuthState(browser, o);
  const ctx = page.context();
  if (state.cookies && state.cookies.length) await ctx.addCookies(state.cookies);
  const entries = [];
  (state.origins || []).forEach(function (origin) {
    (origin.localStorage || []).forEach(function (kv) { entries.push([kv.name, kv.value]); });
  });
  if (entries.length) {
    await page.evaluate(function (pairs) {
      pairs.forEach(function (p) { try { localStorage.setItem(p[0], p[1]); } catch (_) {} });
    }, entries).catch(function () {});
  }
  await gotoReady(page, cfg.url(cfg.home_path || ''), { critical: [], timeout: cfg.timeouts.navigation_ms });
  return true;
}

module.exports = {
  getAuthState,
  getAuthContext,
  isSessionExpired,
  refreshSession,
  performLogin,
  validateState,
  detectCaptcha,
  resetCache: function () { stateCache = null; }
};
