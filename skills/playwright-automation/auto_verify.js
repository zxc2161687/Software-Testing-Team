#!/usr/bin/env node
/**
 * auto_verify.js — WorkBuddy playwright-automation 技能包全自动 headless 验证执行器
 *
 * 目标系统：智奥AI平台（图形算术验证码）
 * 核心能力：
 *   1) 四级登录策略：auth(storageState) 免登录 -> OCR 预处理识别 -> 视觉模型自动识别(失败自愈重试) -> 人工 answer.txt 兜底
 *   2) 读 UTF-8 BOM 的 11 列测试用例 CSV，按 TC 编号 / 优先级 / 条数筛选执行
 *   3) 小型 JSON 场景文件驱动动作（goto/wait/click/fill/eval/screenshot），动作可配置
 *   4) 严守红线：增删改只走真实 UI 点击；eval 中检测写接口直接拦截；写操作步骤默认跳过
 *   5) 结果落盘：out/result.json + out/执行报告.md + out/shots/{TC编号}.png
 *
 * 用法见：node auto_verify.js --help
 */
'use strict';

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const SKILL_DIR = __dirname;
const DEFAULT_CONFIG = path.join(SKILL_DIR, 'auto_verify.config.json');

const HELP = `
WorkBuddy 全自动 headless 验证执行器 (auto_verify.js)

用法:
  node auto_verify.js [选项]

选项:
  --help, -h              打印本帮助并退出
  --config <path>         配置文件（默认 auto_verify.config.json）
  --scenario <path>       JSON 场景文件（覆盖配置中的 scenario_file）
  --headless              headless 模式（默认）
  --headed                有头模式（需桌面会话）
  --use-auth              显式使用已保存的 auth-demo_user.json 免登录（默认也会自动加载）
  --login-only            只执行登录并保存认证，不跑用例（首次识别验证码用）
  --no-vision             禁用视觉模型自动识别，退回人工 answer.txt 兜底（默认启用，控制成本时用）
  --filter <P0,P1,...>    按优先级筛选用例，如 --filter P0 或 --filter P0,P1
  --cases <TC1,TC2,...>   仅执行指定用例，如 --cases TC-0001,TC-0005
  --limit <N>             最多执行 N 条用例
  --timeout <秒>          等待 out/answer.txt 的超时（覆盖配置 wait_answer_timeout_ms）
  --allow-write           允许执行场景文件中标记 write:true 的写操作步骤（默认禁止）

典型流程:
  1) 首次（默认视觉模型自动识别验证码，无需人工）:
       node auto_verify.js --login-only
       # 视觉识别失败并耗尽重试后，才会提示把算式结果写入 out/answer.txt，例如 36
       # 若需禁用视觉识别（控制成本）：node auto_verify.js --login-only --no-vision
  2) 之后全自动（免验证码）:
       node auto_verify.js                    # 自动加载 auth-demo_user.json
       node auto_verify.js --filter P0        # 只跑 P0
       node auto_verify.js --cases TC-0001,TC-0005 --limit 2
  3) auth 失效（重新跳登录页）:
       rm auth-demo_user.json && node auto_verify.js --login-only
`;

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------
function now() {
  return new Date().toISOString();
}
function log(msg) {
  console.log(`[${now()}] ${msg}`);
}
function resolve(p) {
  return path.isAbsolute(p) ? p : path.join(SKILL_DIR, p);
}
function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
function truncate(s, n) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function parseArgs() {
  const o = { config: DEFAULT_CONFIG, headless: true, allowWrite: false, loginOnly: false, useAuth: false };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline = null;
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq > 0) {
      inline = a.slice(eq + 1);
      a = a.slice(0, eq);
    }
    const next = () => (inline !== null ? inline : argv[++i]);
    switch (a) {
      case '--help': case '-h': o.help = true; break;
      case '--config': o.config = next(); break;
      case '--scenario': o.scenario = next(); break;
      case '--headless': o.headless = true; break;
      case '--headed': o.headless = false; break;
      case '--use-auth': o.useAuth = true; break;
      case '--login-only': o.loginOnly = true; break;
      case '--no-vision': o.noVision = true; break;
      case '--allow-write': o.allowWrite = true; break;
      case '--filter': o.filter = next(); break;
      case '--cases': o.cases = String(next()).split(',').map((s) => s.trim()).filter(Boolean); break;
      case '--limit': o.limit = parseInt(next(), 10); break;
      case '--timeout': o.timeoutSec = parseInt(next(), 10); break;
      default: log('警告：未知参数 ' + a);
    }
  }
  return o;
}

// 环境值唯一来源：config/env.json（经 config.js 注入）。脚本内不再硬编码地址/账号/前缀（R-026）。
const ENV_CFG = require('./config').getConfig();
const DEFAULT_CFG = {
  base_url: ENV_CFG.base_url,
  username: ENV_CFG.username,
  password: ENV_CFG.password,
  password_env: ENV_CFG.password_env,
  auth_file: ENV_CFG.auth_file,
  answer_file: ENV_CFG.paths.answer_file,
  captcha_file: ENV_CFG.paths.captcha_file,
  result_file: ENV_CFG.paths.result_file,
  report_file: ENV_CFG.paths.report_file,
  shots_dir: ENV_CFG.paths.shots_dir,
  csv_file: ENV_CFG.paths.csv_file,
  scenario_file: ENV_CFG.paths.scenario_file,
  wait_answer_timeout_ms: ENV_CFG.timeouts.wait_answer_ms,
  page_timeout_ms: ENV_CFG.timeouts.page_ms,
  navigation_timeout_ms: ENV_CFG.timeouts.navigation_ms,
  viewport: ENV_CFG.viewport,
  headless: ENV_CFG.headless,
  slow_mo_ms: ENV_CFG.slow_mo_ms,
  trace: ENV_CFG.trace,
  video: ENV_CFG.video,
  data_prefix: ENV_CFG.data_prefix,
  vision: Object.assign({}, ENV_CFG.vision, { models_json: ENV_CFG.paths.models_json }),
  selectors: ENV_CFG.selectors,
};

function loadConfig(configPath) {
  const p = resolve(configPath);
  let user = {};
  if (fs.existsSync(p)) {
    user = JSON.parse(fs.readFileSync(p, 'utf8'));
  } else {
    log('警告：配置文件不存在，使用内置默认配置：' + p);
  }
  const cfg = Object.assign({}, DEFAULT_CFG, user);
  cfg.selectors = Object.assign({}, DEFAULT_CFG.selectors, user.selectors || {});
  cfg.viewport = Object.assign({}, DEFAULT_CFG.viewport, user.viewport || {});
  cfg.vision = Object.assign({}, DEFAULT_CFG.vision, user.vision || {});
  // 环境变量密码优先
  let pwd = cfg.password || '';
  if (cfg.password_env && process.env[cfg.password_env]) {
    pwd = process.env[cfg.password_env];
  }
  if (!pwd) {
    throw new Error('密码缺失：请设置环境变量 ' + cfg.password_env + '，或在配置文件中填写 password');
  }
  cfg.resolved_password = pwd;
  return cfg;
}

// 健壮 CSV 解析：处理 BOM、双引号包裹、字段内逗号与换行、"" 转义
function parseCSV(text) {
  text = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else if (c === '\r' && text[i + 1] === '\n') {
        // 规范化 CRLF
      } else {
        field += c;
      }
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else if (c === '\r') { /* 行尾 CR，忽略 */ }
      else field += c;
    }
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

function readCases(csvPath, opts) {
  const p = resolve(csvPath);
  if (!fs.existsSync(p)) throw new Error('用例 CSV 不存在：' + p);
  const rows = parseCSV(fs.readFileSync(p, 'utf8'));
  if (rows.length < 2) throw new Error('用例 CSV 无数据行：' + p);
  const headers = rows[0].map((h) => h.trim());
  let cases = rows.slice(1)
    .filter((r) => r[0] && r[0].trim())
    .map((r) => {
      const o = {};
      headers.forEach((h, i) => { o[h] = String(r[i] == null ? '' : r[i]).trim(); });
      o.id = o['用例编号'];
      o.priority = o['优先级'] || '';
      return o;
    });
  if (opts.filter) {
    const wanted = String(opts.filter).split(',').map((s) => s.trim().toUpperCase());
    cases = cases.filter((c) => wanted.includes(c.priority.toUpperCase()));
  }
  if (opts.cases && opts.cases.length) {
    const ids = new Set(opts.cases);
    cases = cases.filter((c) => ids.has(c.id));
  }
  if (opts.limit && opts.limit > 0) cases = cases.slice(0, opts.limit);
  return cases;
}

function interpolate(str, ctx) {
  return String(str == null ? '' : str).replace(/\{\{(\w+)\}\}/g, (_, k) =>
    Object.prototype.hasOwnProperty.call(ctx, k) ? String(ctx[k]) : `{{${k}}}`
  );
}

// 红线：eval 中禁止任何写接口调用（只读 DOM 观察是允许的）
const WRITE_API_RE = /\bfetch\s*\(|XMLHttpRequest|\baxios\b|\$\.post\b|\$\.ajax\b|sendBeacon\s*\(|method\s*:\s*['"]POST['"]/i;
function isWriteEval(code) {
  return WRITE_API_RE.test(String(code || ''));
}

// ---------------------------------------------------------------------------
// 验证码相关
// ---------------------------------------------------------------------------
function waitAnswer(file, timeoutMs) {
  const p = resolve(file);
  return new Promise((resolveP, rejectP) => {
    const start = Date.now();
    log('等待识别结果写入：' + p + '（写入算式结果数字即可，如 36）');
    const timer = setInterval(() => {
      try {
        if (fs.existsSync(p)) {
          const v = fs.readFileSync(p, 'utf8').trim();
          if (v) {
            clearInterval(timer);
            fs.unlinkSync(p); // 消费后删除，避免下一次复用旧答案
            resolveP(v);
          }
        } else if (Date.now() - start > timeoutMs) {
          clearInterval(timer);
          rejectP(new Error('等待 answer.txt 超时（' + Math.round(timeoutMs / 1000) + '秒）'));
        }
      } catch (e) {
        clearInterval(timer);
        rejectP(e);
      }
    }, 300);
  });
}

// 在浏览器内用 canvas 做灰度 + 二值化 + 3 倍放大（只读图像处理，不触碰业务接口）
async function preprocessCaptcha(page, dataUrl) {
  return page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const scale = 3;
    const w = img.naturalWidth * scale;
    const h = img.naturalHeight * scale;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h);
    for (let i = 0; i < d.data.length; i += 4) {
      const r = d.data[i], g = d.data[i + 1], b = d.data[i + 2];
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      const bin = gray > 140 ? 255 : 0;
      d.data[i] = d.data[i + 1] = d.data[i + 2] = bin;
    }
    ctx.putImageData(d, 0, 0);
    return cv.toDataURL('image/png');
  }, dataUrl);
}

function parseArithmetic(text) {
  const s = String(text || '').replace(/[×xX]/g, '*').replace(/\s+/g, '');
  const m = s.match(/(\d+(?:\.\d+)?)([+\-*])(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const a = parseFloat(m[1]);
  const op = m[2];
  const b = parseFloat(m[3]);
  let v = null;
  if (op === '+') v = a + b;
  else if (op === '-') v = a - b;
  else if (op === '*') v = a * b;
  if (v == null || !Number.isFinite(v)) return null;
  // 算术验证码结果通常为 0~200 的整数
  if (v < 0 || v > 200 || !Number.isInteger(v)) return null;
  return String(v);
}

async function tesseractRecognize(buffer) {
  const T = require('tesseract.js');
  const options = { langPath: SKILL_DIR, cachePath: SKILL_DIR, logger: () => {} };
  if (typeof T.createWorker === 'function') {
    const worker = await T.createWorker('eng', 1, options);
    try {
      const res = await worker.recognize(buffer);
      return res && res.data ? res.data.text : '';
    } finally {
      await worker.terminate();
    }
  }
  const res = await T.recognize(buffer, 'eng', options);
  return res && res.data ? res.data.text : '';
}

// OCR 兜底（成功率低，保留能力）；任何异常/超时都返回 null，转人工兜底
async function solveByOcr(page, dataUrl) {
  try {
    const processed = await preprocessCaptcha(page, dataUrl);
    const buf = Buffer.from(processed.split(',')[1], 'base64');
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('OCR timeout')), 25000));
    const text = await Promise.race([tesseractRecognize(buf), timeout]);
    const ans = parseArithmetic(text);
    if (ans) log('OCR 识别到算式结果：' + ans + '（原文：' + truncate(text, 60) + '）');
    else log('OCR 未能解析出算式（原文：' + truncate(text, 60) + '），转后续识别通道');
    return ans;
  } catch (e) {
    log('OCR 不可用（' + truncate(e.message, 80) + '），转视觉识别');
    return null;
  }
}

// 视觉模型自动识别：读取本机 models.json，选中支持图像的首选模型（默认"极速"），
// 通过 OpenAI 兼容的 chat/completions 接口识别图形算术验证码，返回纯数字答案字符串。
// 任何异常/超时均返回 null，绝不抛异常中断流程；日志中禁止打印 apiKey。
async function recognizeCaptchaByVision(captchaPath, visionCfg) {
  const v = Object.assign({}, DEFAULT_CFG.vision, visionCfg || {});
  let pick = null;
  try {
    if (!v.enabled) return null;
    const mp = resolve(v.models_json);
    if (!fs.existsSync(mp)) {
      log('视觉识别：models.json 不存在（' + mp + '）');
      return null;
    }
    const models = JSON.parse(fs.readFileSync(mp, 'utf8'));
    if (!Array.isArray(models)) {
      log('视觉识别：models.json 格式不是数组');
      return null;
    }
    pick = models.find((x) => x && x.id === v.preferred_model_id && x.supportsImages)
      || models.find((x) => x && x.supportsImages);
    if (!pick || !pick.url || !pick.apiKey) {
      log('视觉识别：未找到可用的多模态模型（缺少 url/apiKey）');
      return null;
    }
    const imgPath = resolve(captchaPath);
    if (!fs.existsSync(imgPath)) {
      log('视觉识别：验证码图片不存在（' + imgPath + '）');
      return null;
    }
    const imgB64 = fs.readFileSync(imgPath).toString('base64');
    const body = {
      model: pick.id,
      messages: [{ role: 'user', content: [
        { type: 'text', text: v.prompt },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,' + imgB64 } },
      ] }],
      max_tokens: 30,
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), v.timeout_ms || 60000);
    let j;
    try {
      const resp = await fetch(pick.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + pick.apiKey },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!resp.ok) {
        log('视觉识别：API 返回 HTTP ' + resp.status);
        return null;
      }
      j = await resp.json();
    } finally {
      clearTimeout(timer);
    }
    const content = j && j.choices && j.choices[0] && j.choices[0].message
      ? String(j.choices[0].message.content || '') : '';
    const raw = content.trim();
    // 优先取 content 中的纯数字；容错处理"答案是16"这类包裹文字；最后再尝试解析算式
    let ans = /^\d+$/.test(raw) ? raw : null;
    if (!ans) {
      const nums = raw.match(/\d+/g);
      if (nums && nums.length === 1) ans = nums[0];
    }
    if (!ans) ans = parseArithmetic(content);
    if (!ans) {
      log('视觉识别：未能解析出数字（原文：' + truncate(content, 60) + '）');
      return null;
    }
    log('视觉模型识别到答案：' + ans + '（模型：' + pick.id + '）');
    return ans;
  } catch (e) {
    let detail = e && e.message ? e.message : String(e);
    if (pick && pick.apiKey) detail = String(detail).split(pick.apiKey).join('***');
    log('视觉识别失败（' + truncate(detail, 100) + '），转人工兜底');
    return null;
  }
}

// 用给定答案填写登录表单并提交；返回是否已离开登录页（true 表示登录成功）
async function submitLogin(page, cfg, answer) {
  const pwd = cfg.resolved_password;
  await page.locator(cfg.selectors.username).fill(cfg.username);
  await page.locator(cfg.selectors.password).fill(pwd);
  await page.locator(cfg.selectors.captcha_input).fill(String(answer));
  const btn = page.locator(cfg.selectors.login_button).filter({ hasText: /登\s*录|登录/ }).first();
  await btn.click({ force: true });
  await page.waitForTimeout(2000);
  return !page.url().includes('/login');
}

async function grabCaptcha(page, cfg) {
  const sel = cfg.selectors.captcha_image;
  await page.locator(sel).first().click({ force: true }).catch(() => {});
  await page.waitForTimeout(500);
  let src = await page.locator(sel).first().getAttribute('src');
  if (!src) throw new Error('无法读取验证码图片 src');
  const dataUrl = src.startsWith('data:') ? src : 'data:image/png;base64,' + src;
  const dest = resolve(cfg.captcha_file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.from(dataUrl.split(',')[1], 'base64'));
  log('验证码已保存：' + dest);
  return dataUrl;
}

// ---------------------------------------------------------------------------
// 三级登录策略
// ---------------------------------------------------------------------------
async function ensureAuth(context, page, cfg, opts) {
  const authFile = resolve(cfg.auth_file);
  const answerFile = cfg.answer_file;
  const answerTimeout = opts.timeoutSec
    ? opts.timeoutSec * 1000
    : cfg.wait_answer_timeout_ms;

  await page.goto(cfg.base_url, { waitUntil: 'domcontentloaded', timeout: cfg.navigation_timeout_ms });
  await page.waitForTimeout(1200);

  // 策略 a：auth(storageState) 免登录（无 auth 则跳过）
  if (!page.url().includes('/login')) {
    log('使用已保存认证免登录成功（无需验证码），当前 URL：' + page.url());
    await context.storageState({ path: authFile });
    return 'existing';
  }
  if (fs.existsSync(authFile)) {
    log('已保存的认证已失效（跳转登录页），回退验证码登录');
  } else if (opts.useAuth) {
    log('提示：--use-auth 指定但 auth 文件不存在，回退验证码登录');
  }

  // 策略 b：验证码登录
  if (!page.url().includes('/login')) {
    await page.goto(cfg.base_url.replace(/\/$/, '') + '/login', { waitUntil: 'domcontentloaded' });
  }
  await page.waitForTimeout(600);

  const visionCfg = Object.assign({}, DEFAULT_CFG.vision, cfg.vision || {});
  const visionEnabled = !!visionCfg.enabled && !opts.noVision;
  if (!visionCfg.enabled) log('视觉识别已在配置中禁用，将转人工兜底');
  if (opts.noVision) log('已指定 --no-vision：跳过视觉识别，将转人工兜底');
  const maxRetries = Math.max(1, parseInt(visionCfg.max_retries, 10) || 5);
  const captchaPath = resolve(cfg.captcha_file);

  const dataUrl = await grabCaptcha(page, cfg);
  let loggedIn = false;
  let answer = null;

  // b1：OCR（低成功率，保留能力）
  const ocrAns = await solveByOcr(page, dataUrl);
  if (ocrAns) {
    loggedIn = await submitLogin(page, cfg, ocrAns);
    if (loggedIn) answer = ocrAns;
    else log('OCR 答案登录失败，尝试视觉模型识别');
  }

  // b2：视觉模型自动识别 + 失败自愈重试（刷新验证码 → 重新识别 → 重试）
  if (!loggedIn && visionEnabled) {
    for (let i = 1; i <= maxRetries && !loggedIn; i++) {
      if (i > 1) {
        log('第' + i + '次识别重试：刷新验证码图并重新识别');
        await grabCaptcha(page, cfg); // 点击验证码图片刷新 + 重新抓图
      }
      const vAns = await recognizeCaptchaByVision(captchaPath, visionCfg);
      if (!vAns) {
        log('视觉识别第' + i + '次未得到答案');
        continue;
      }
      loggedIn = await submitLogin(page, cfg, vAns);
      if (loggedIn) {
        answer = vAns;
        log('视觉识别登录成功，答案：' + vAns);
      } else {
        log('视觉识别第' + i + '次答案（' + vAns + '）登录失败，准备重试');
      }
    }
  }

  // b3：人工兜底（最后防线）
  if (!loggedIn) {
    const humanAns = await waitAnswer(answerFile, answerTimeout);
    log('收到人工识别答案：' + humanAns);
    loggedIn = await submitLogin(page, cfg, humanAns);
    if (!loggedIn) {
      const body = truncate(await page.locator('body').innerText().catch(() => ''), 200);
      throw new Error('登录失败：仍停留在登录页（人工答案也无效）。页面片段：' + body);
    }
    answer = humanAns;
  }

  log('验证码登录成功（答案：' + answer + '），当前 URL：' + page.url());

  // b4：立即保存 storageState（cookies + localStorage），下次免验证码
  fs.mkdirSync(path.dirname(authFile), { recursive: true });
  await context.storageState({ path: authFile });
  log('认证已保存：' + authFile + '（下次自动免登录）');
  return 'captcha';
}

// ---------------------------------------------------------------------------
// 场景执行
// ---------------------------------------------------------------------------
async function runScenario(page, steps, ctx, cfg, opts) {
  const events = [];
  const observations = [];
  let blocked = false;
  for (const step of steps) {
    const label = step.label || step.type || '(未命名步骤)';
    // 红线：写操作步骤默认跳过，仅真实 UI 点击且显式 --allow-write 才执行
    if (step.write && !opts.allowWrite) {
      events.push({ label, ok: false, skipped: true, note: '写操作步骤默认跳过（需 --allow-write 才执行真实 UI 点击）' });
      blocked = true;
      log('  STEP ' + label + ' 跳过（写操作）');
      continue;
    }
    try {
      if (step.type === 'goto') {
        // R-004: 统一规范化 URL（压缩协议后的连续斜杠）；R-009: 禁用 networkidle
        const gotoUrl = require('./config').normalizeUrl(interpolate(step.url, ctx));
        const waitUntil = step.waitUntil === 'networkidle' ? 'domcontentloaded' : (step.waitUntil || 'domcontentloaded');
        await page.goto(gotoUrl, {
          waitUntil,
          timeout: cfg.navigation_timeout_ms,
        });
      } else if (step.type === 'wait') {
        await page.waitForTimeout(clamp(parseInt(step.ms, 10) || 1000, 0, 10000));
      } else if (step.type === 'click') {
        await page.locator(interpolate(step.selector, ctx)).first().click({ force: !!step.force });
      } else if (step.type === 'fill') {
        await page.locator(interpolate(step.selector, ctx)).first().fill(interpolate(step.value, ctx));
      } else if (step.type === 'eval') {
        if (isWriteEval(step.code)) {
          events.push({ label, ok: false, skipped: true, note: '红线拦截：eval 含写接口调用，已拒绝执行' });
          blocked = true;
          log('  STEP ' + label + ' 红线拦截（eval 写接口）');
          continue;
        }
        const v = await page.evaluate(step.code);
        const text = String(v == null ? '' : v);
        observations.push(text);
        if (step.saveAs) {
          const f = resolve(path.join(cfg.shots_dir, '..', 'observe-' + ctx.tc_id + '-' + step.saveAs + '.txt'));
          fs.mkdirSync(path.dirname(f), { recursive: true });
          fs.writeFileSync(f, text);
        }
        events.push({ label, ok: true, note: truncate(text, 200) });
        log('  STEP ' + label + ' 观察：' + truncate(text, 100));
        continue;
      } else if (step.type === 'screenshot') {
        const f = resolve(path.join(cfg.shots_dir, ctx.tc_id + '-' + (step.name || 'step') + '.png'));
        fs.mkdirSync(path.dirname(f), { recursive: true });
        await page.screenshot({ path: f, fullPage: true });
        events.push({ label, ok: true, note: f });
        continue;
      } else {
        events.push({ label, ok: false, skipped: true, note: '未知步骤类型：' + step.type });
        blocked = true;
        continue;
      }
      events.push({ label, ok: true });
      log('  STEP ' + label + ' OK');
    } catch (e) {
      events.push({ label, ok: false, error: truncate(e.message, 300) });
      log('  STEP ' + label + ' FAIL ' + truncate(e.message, 120));
    }
  }
  return { events, observations, blocked };
}

function judgeCase(cs, execution, hasSteps) {
  // 红线拦截 / 写操作跳过优先判定，给出准确原因
  if (execution.blocked) {
    return { status: 'blocked', note: '存在被跳过的写操作或红线拦截步骤，未执行完整场景' };
  }
  if (!hasSteps) {
    return { status: 'blocked', note: '未配置可执行场景，仅采集只读观察（待人工/场景补充后复测）' };
  }
  const hardFail = execution.events.some((e) => e.ok === false && !e.skipped);
  if (hardFail) {
    const errs = execution.events.filter((e) => e.ok === false).map((e) => e.error || e.note).join('；');
    return { status: 'fail', note: '场景步骤失败：' + truncate(errs, 300) };
  }
  const expect = (cs && cs.expect) || [];
  const text = execution.observations.join('\n');
  if (expect.length) {
    const missed = expect.filter((k) => !text.includes(String(k)));
    if (missed.length) {
      return { status: 'fail', note: '预期关键字未命中：' + missed.join('、') };
    }
    return { status: 'pass', note: '场景动作执行成功，预期关键字全部命中' };
  }
  if (cs) {
    return { status: 'pass', note: '场景动作执行成功（预期未配置自动关键字，观察见报告，可人工复核）' };
  }
  return { status: 'pass', note: '默认只读场景执行成功（用例专属步骤未配置，观察见报告）' };
}

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------
function writeOutputs(cfg, scenarioName, loginMode, results, filteredTotal) {
  const summary = { total: results.length, pass: 0, fail: 0, blocked: 0 };
  results.forEach((r) => { summary[r.status] = (summary[r.status] || 0) + 1; });

  const payload = {
    generated_at: now(),
    base_url: cfg.base_url,
    scenario: scenarioName,
    login_mode: loginMode,
    csv_total: filteredTotal,
    summary,
    cases: results.map((r) => ({
      id: r.id,
      module: r.module,
      title: r.title,
      priority: r.priority,
      status: r.status,
      observation: truncate(r.observation, 1200),
      screenshot: r.screenshot,
      note: r.note,
      events: (r.events || []).map((e) => ({
        label: e.label, ok: e.ok, skipped: !!e.skipped,
        note: truncate(e.note || '', 200), error: e.error ? truncate(e.error, 200) : undefined,
      })),
    })),
  };
  const resultFile = resolve(cfg.result_file);
  fs.mkdirSync(path.dirname(resultFile), { recursive: true });
  fs.writeFileSync(resultFile, JSON.stringify(payload, null, 2));

  const lines = [];
  lines.push('# 智奥AI平台 全自动验证执行报告');
  lines.push('');
  lines.push('- 生成时间：' + payload.generated_at);
  lines.push('- 被测地址：' + cfg.base_url);
  lines.push('- 登录方式：' + (loginMode === 'captcha' ? '验证码登录（本轮新识别，已保存 auth）' : 'auth 免登录'));
  lines.push('- 场景文件：' + scenarioName);
  lines.push('- 汇总：总数 ' + summary.total + ' ｜ PASS ' + summary.pass + ' ｜ FAIL ' + summary.fail + ' ｜ BLOCKED ' + summary.blocked);
  lines.push('');
  lines.push('## 用例明细');
  lines.push('');
  lines.push('| 用例编号 | 模块 | 标题 | 优先级 | 状态 | 实际观察 | 截图 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  results.forEach((r) => {
    lines.push('| ' + [r.id, r.module, r.title, r.priority, r.status,
      truncate(r.observation, 220), r.screenshot].map((x) => String(x || '').replace(/\|/g, '\\|')).join(' | ') + ' |');
  });
  lines.push('');
  lines.push('## 失败 / 阻塞说明');
  lines.push('');
  const issues = results.filter((r) => r.status === 'fail' || r.status === 'blocked');
  if (!issues.length) lines.push('- 无');
  issues.forEach((r) => lines.push('- ' + r.id + '（' + r.status + '）：' + r.note));
  lines.push('');
  lines.push('> 红线声明：本执行器增删改只走真实 UI 点击，eval 步骤禁止调用任何写接口；写操作步骤默认跳过。造数统一前缀：' + cfg.data_prefix);
  const reportFile = resolve(cfg.report_file);
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(reportFile, lines.join('\n'));

  log('结果文件：' + resultFile);
  log('报告文件：' + reportFile);
  return summary;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  const opts = parseArgs();
  if (opts.help) { console.log(HELP); return; }

  const cfg = loadConfig(opts.config);
  const scenarioPath = resolve(opts.scenario || cfg.scenario_file);
  if (!fs.existsSync(scenarioPath)) throw new Error('场景文件不存在：' + scenarioPath);
  const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));

  const cases = readCases(cfg.csv_file, opts);
  log('===== WorkBuddy 全自动 headless 验证 =====');
  log('用例总数：' + cases.length + '（来自 ' + resolve(cfg.csv_file) + '）');
  log('浏览器模式：' + (opts.headless ? 'headless' : 'headed'));

  fs.mkdirSync(resolve(cfg.shots_dir), { recursive: true });
  fs.mkdirSync(path.dirname(resolve(cfg.answer_file)), { recursive: true });

  const browser = await chromium.launch({ headless: opts.headless, slowMo: cfg.slow_mo_ms || 0 });
  const contextOpts = {
    viewport: cfg.viewport,
    recordVideo: cfg.video ? { dir: resolve('out/video'), size: cfg.viewport } : undefined,
  };
  // 三级登录策略 a：存在 auth 则用 storageState 真正加载认证（cookies + localStorage）
  const authPath = resolve(cfg.auth_file);
  if (fs.existsSync(authPath)) {
    try {
      contextOpts.storageState = authPath;
      log('已加载认证文件（storageState）：' + authPath);
    } catch (e) {
      log('认证文件格式异常，本次忽略：' + e.message);
    }
  }
  const context = await browser.newContext(contextOpts);
  const page = await context.newPage();
  page.setDefaultTimeout(cfg.page_timeout_ms);

  const results = [];
  let loginMode = 'existing';
  try {
    if (cfg.trace) await context.tracing.start({ screenshots: true, snapshots: true, sources: true });

    loginMode = await ensureAuth(context, page, cfg, opts);
    log('登录完成（' + (loginMode === 'captcha' ? '验证码登录' : '免登录') + '）');

    if (opts.loginOnly) {
      log('--login-only：仅登录并保存认证，结束。');
    } else {
      const scenarioCases = scenario.cases || {};
      const defaultSteps = scenario.default_steps || [];
      for (let i = 0; i < cases.length; i++) {
        const c = cases[i];
        const cs = scenarioCases[c.id];
        const steps = cs && Array.isArray(cs.steps) ? cs.steps : defaultSteps;
        const ctx = {
          base_url: cfg.base_url,
          prefix: cfg.data_prefix,
          tc_id: c.id,
          username: cfg.username,
          title: c['用例标题'] || '',
        };
        log('[' + (i + 1) + '/' + cases.length + '] ' + c.id + ' [' + c.priority + '] ' + truncate(c['用例标题'], 60));
        let execution = { events: [], observations: [], blocked: false };
        if (steps.length) {
          execution = await runScenario(page, steps, ctx, cfg, opts);
        }
        // 每条用例强制截图
        const shot = resolve(path.join(cfg.shots_dir, c.id + '.png'));
        try { await page.screenshot({ path: shot, fullPage: true }); } catch (_) { /* ignore */ }
        const verdict = judgeCase(cs, execution, steps.length > 0);
        let observation = execution.observations.join('\n');
        if (!observation) {
          observation = '页面片段：' + truncate(await page.locator('body').innerText().catch(() => ''), 400);
        }
        results.push({
          id: c.id, module: c['所属模块'] || '', title: c['用例标题'] || '', priority: c.priority,
          status: verdict.status, observation, screenshot: shot,
          note: verdict.note, events: execution.events,
        });
        log('  -> ' + verdict.status.toUpperCase() + '｜' + verdict.note);
      }
    }
  } finally {
    if (cfg.trace) {
      try { await context.tracing.stop({ path: resolve('out/trace.zip') }); } catch (_) { /* ignore */ }
    }
    await context.close();
    await browser.close();
  }

  if (!opts.loginOnly) {
    const summary = writeOutputs(cfg, path.basename(scenarioPath), loginMode, results, cases.length);
    log('===== 执行完成 =====');
    log('总数=' + summary.total + ' PASS=' + (summary.pass || 0) +
      ' FAIL=' + (summary.fail || 0) + ' BLOCKED=' + (summary.blocked || 0));
  }
}

main().catch((e) => {
  log('致命错误：' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
