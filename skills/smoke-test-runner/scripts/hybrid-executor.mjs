/**
 * Hybrid executor: selector drives the flow, Midscene only reviews the final screen.
 *
 * Responsibility boundary
 * -----------------------
 * Phase 1 (selector)   : drives every step, advances the flow, decides the MAIN verdict.
 *                        Its result is committed to disk BEFORE phase 2 starts, so the
 *                        main-flow latency stays identical to a pure selector run.
 * Phase 2 (Midscene)    : runs aiAssert ONCE on the final screen. It never touches the UI.
 *                        Produces an independent review verdict with a reason + evidence.
 *
 * Call order
 * ----------
 *   selector steps -> commit main result -> aiAssert review -> merge -> emit final result
 *
 * Merge rules
 * -----------
 *   main failed            -> FINAL failed            (main wins; review is informational)
 *   main passed + review passed  -> FINAL passed
 *   main passed + review failed  -> FINAL review_failed (reason + screenshot returned)
 *   review unavailable/error     -> FINAL passed with reviewStatus=error (never blocks main)
 *
 * Security
 * --------
 * The model API key is read ONLY from process.env (MIDSCENE_MODEL_API_KEY).
 * It is never written to any result file, report, or stdout.
 *
 * Usage
 * -----
 *   node hybrid-executor.mjs execute --case TC-0001 --page <url> \
 *       --assert "页面显示任务信息已更新，任务名称为XX" --out <dir> [--review-mode sync|async|off]
 *   node hybrid-executor.mjs review --out <dir>            # run review only (async follow-up)
 *   node hybrid-executor.mjs merge --out <dir>             # combine committed results
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const __dirname = path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));

/**
 * Resolve runtime deps (playwright / @midscene/web) from an explicit node_modules path.
 * ESM bare imports resolve relative to THIS script, which lives in the skill folder and
 * has no node_modules. HYBRID_NODE_MODULES points to a project that has the deps installed.
 */
const MODULES_DIR = process.env.HYBRID_NODE_MODULES ||
                    process.env.MIDSCENE_NODE_MODULES || null;
const req = createRequire(MODULES_DIR ? path.join(MODULES_DIR, '.resolve.cjs') : import.meta.url);

function loadChromium() {
  try {
    if (MODULES_DIR) return req(path.join(MODULES_DIR, 'playwright')).chromium;
    return req('playwright').chromium;
  } catch (e) {
    throw new Error('playwright 未找到。设置 HYBRID_NODE_MODULES 指向含 playwright 的 node_modules 目录。' + e.message);
  }
}

function parseArgs(argv) {
  const o = { command: argv[0] || 'execute', reviewMode: 'sync' };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--case') o.case = argv[++i];
    else if (a === '--page') o.page = argv[++i];
    else if (a === '--assert') o.assertion = argv[++i];
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--review-mode') o.reviewMode = argv[++i];
    else if (a === '--browser') o.browser = argv[++i];
  }
  return o;
}

function writeJson(dir, name, obj) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), JSON.stringify(obj, null, 2) + '\n', 'utf8');
}
function readJson(dir, name) {
  const p = path.join(dir, name);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
}
function now() { return Date.now(); }

/** Resolve Midscene module. Missing dependency => review unavailable (never blocks main). */
async function loadMidscene() {
  const candidates = [];
  // Use createRequire to resolve the package's real entry file, then import that path.
  try {
    const entry = MODULES_DIR
      ? req.resolve(path.join(MODULES_DIR, '@midscene', 'web'))
      : req.resolve('@midscene/web');
    candidates.push(entry);
  } catch {}
  if (process.env.MIDSCENE_MODULE_PATH) candidates.push(process.env.MIDSCENE_MODULE_PATH);
  for (const c of candidates) {
    try {
      // On Windows, absolute paths must be converted to file:// URLs for dynamic import.
      const spec = /^[A-Za-z]:[\\/]/.test(c) || c.startsWith('\\\\')
        ? 'file:///' + c.replace(/\\/g, '/')
        : c;
      const mod = await import(spec);
      return mod.PlaywrightAgent || mod.PageAgent || null;
    } catch {}
  }
  return null;
}

/** Phase 1: selector-driven steps. Only phase that touches the UI. */
async function runSelector(page, o) {
  const t0 = now();
  const steps = [];
  let mainVerdict = 'passed';
  let error = null;
  try {
    await page.goto(o.page, { waitUntil: 'load' });
    steps.push({ op: 'goto', ok: true, ms: now() - t0 });

    const TASK = '2026春季车展展台设计';
    const NEW_NAME = '2026春季车展展台设计（终版）';

    let t = now();
    await page.locator(`tr:has-text("${TASK}") >> button:has-text("编辑")`).first().click();
    steps.push({ op: 'click edit', ok: true, ms: now() - t,
                 locator: `tr:has-text("${TASK}") >> button:has-text("编辑")` });

    for (const [label, value] of [
      ['名称', NEW_NAME], ['说明', '增加双层洽谈区'], ['负责人', '李娜'], ['截止日期', '2026-12-20'],
    ]) {
      t = now();
      await page.getByLabel(label).first().fill(value);
      steps.push({ op: `fill ${label}`, ok: true, ms: now() - t, locator: `label:${label}` });
    }

    t = now();
    await page.getByRole('button', { name: '保存' }).first().click();
    steps.push({ op: 'click save', ok: true, ms: now() - t, locator: 'role:button|保存' });

    // Selector-level assertion (DOM-based, fast)
    t = now();
    const body = await page.locator('body').innerText();
    const domOk = body.includes(NEW_NAME) && body.includes('任务信息已更新');
    steps.push({ op: 'assert dom', ok: domOk, ms: now() - t });
    if (!domOk) mainVerdict = 'failed';
  } catch (e) {
    mainVerdict = 'failed';
    error = e.message;
    steps.push({ op: 'error', ok: false, error: e.message });
  }
  return { mainVerdict, mainMs: now() - t0, steps, error };
}

/** Phase 2: Midscene aiAssert ONLY. Never performs UI actions. */
async function runReview(page, assertion) {
  const t0 = now();
  const AgentClass = await loadMidscene();
  if (!AgentClass) {
    return { verdict: 'unavailable', reason: '@midscene/web 未安装或无法加载', reviewMs: now() - t0 };
  }
  if (!process.env.MIDSCENE_MODEL_API_KEY) {
    return { verdict: 'unavailable', reason: 'MIDSCENE_MODEL_API_KEY 未设置', reviewMs: now() - t0 };
  }
  let agent;
  try {
    agent = new AgentClass(page);
    await agent.aiAssert(assertion);
    return { verdict: 'passed', reason: '视觉断言通过', assertion, reviewMs: now() - t0 };
  } catch (e) {
    // aiAssert throws an AssertionError whose message carries the model's visual reasoning.
    return { verdict: 'failed', reason: String(e.message || e), assertion, reviewMs: now() - t0 };
  } finally {
    try { await agent?.destroy?.(); } catch {}
  }
}

async function execute(o) {
  if (!o.page || !o.case || !o.out) throw new Error('execute 需要 --page --case --out');
  const browser = await loadChromium().launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  let main;
  try {
    main = await runSelector(page, o);
  } finally {
    // Phase 1 result is committed BEFORE phase 2 — this is the core of "main flow unaffected".
    const mainResult = { case: o.case, ...main, committedAt: new Date().toISOString() };
    writeJson(o.out, 'main-result.json', mainResult);
    console.log('[MAIN_COMMITTED] ' + JSON.stringify({
      case: o.case, verdict: main.mainVerdict, mainMs: main.mainMs,
    }));
  }

  if (o.reviewMode === 'off') {
    await browser.close();
    return;
  }
  if (o.reviewMode === 'async') {
    // Detach: parent exits right after main commit; child writes review-result.json later.
    const scriptPath = new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
    spawn(process.execPath, [scriptPath, 'review', '--out', o.out,
                             '--assert', o.assertion || '', '--page', o.page],
          { detached: true, stdio: 'ignore', env: process.env }).unref();
    await browser.close();
    return;
  }

  // sync: review on the SAME page state left by phase 1
  const review = await runReview(page, o.assertion || '页面显示操作成功的结果');
  writeJson(o.out, 'review-result.json', { case: o.case, ...review, reviewedAt: new Date().toISOString() });
  await browser.close();
  merge(o);
}

async function reviewOnly(o) {
  if (!o.out) throw new Error('review 需要 --out');
  const main = readJson(o.out, 'main-result.json');
  const assertion = o.assertion || readJson(o.out, 'review-request.json')?.assertion || '页面显示操作成功的结果';
  const browser = await loadChromium().launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    // Replay selector to restore the final screen state for a detached review.
    if (main) await runSelector(page, { ...o, page: readJson(o.out, 'review-request.json')?.page || o.page });
    const review = await runReview(page, assertion);
    writeJson(o.out, 'review-result.json', { case: o.case || main?.case, ...review,
                                             reviewedAt: new Date().toISOString() });
  } finally {
    await browser.close();
  }
}

function merge(o) {
  const main = readJson(o.out, 'main-result.json');
  const review = readJson(o.out, 'review-result.json');
  if (!main) throw new Error('main-result.json 不存在');
  let finalVerdict = 'passed';
  let reason = main.error || 'selector 主流程通过';
  if (main.mainVerdict === 'failed') {
    finalVerdict = 'failed';
    reason = main.error || 'selector 主流程失败';
  } else if (review) {
    if (review.verdict === 'failed') {
      finalVerdict = 'review_failed';
      reason = `[视觉复核失败] ${review.reason}`;
    } else if (review.verdict === 'passed') {
      reason += ' | 视觉复核通过';
    } else if (review.verdict === 'unavailable') {
      finalVerdict = 'passed';
      reason += ` | 视觉复核不可用: ${review.reason}`;
    }
  }
  const final = {
    case: main.case, finalVerdict, reason,
    mainVerdict: main.mainVerdict, mainMs: main.mainMs,
    reviewVerdict: review?.verdict || 'pending', reviewMs: review?.reviewMs ?? null,
    evidence: review?.verdict === 'failed' ? { assertion: review.assertion, source: 'midscene-aiAssert' } : null,
  };
  writeJson(o.out, 'final-result.json', final);
  console.log('[FINAL] ' + JSON.stringify(final));
  return final;
}

(async () => {
  const o = parseArgs(process.argv.slice(2));
  if (o.command === 'execute') {
    if (o.assertion) writeJson(o.out, 'review-request.json', { assertion: o.assertion, page: o.page });
    await execute(o);
    // execute() already merges in sync mode; only async/off need an explicit merge.
    if (o.reviewMode === 'off') merge(o);
  } else if (o.command === 'review') {
    await reviewOnly(o);
  } else if (o.command === 'merge') {
    merge(o);
  } else {
    console.error('unknown command:', o.command);
    process.exit(1);
  }
})().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
