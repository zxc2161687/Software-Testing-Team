#!/usr/bin/env node
/**
 * Playwright Workflow Runner
 *
 * Scenario-driven test engine that executes multi-step automation flows
 * with assertions, screenshots, retries, and report generation.
 *
 * Usage:
 *   node workflow-runner.js <scenario.json> [--param key=value...]
 *   node workflow-runner.js scenarios/login-flow.json --param baseUrl=https://example.com
 *
 * Scenario JSON format: see examples in scenarios/ directory
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { chromium, firefox, webkit } = require('playwright');

// ============================================================
// CLI argument parsing
// ============================================================
function parseArgs(argv) {
  const scenarioPath = argv.find(a => !a.startsWith('--'));
  const params = {};
  const flags = {
    outputDir: null,
    headed: false,
    browser: 'chromium',
    timeout: 15000,
    verbose: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--headed') flags.headed = true;
    else if (arg === '--verbose' || arg === '-v') flags.verbose = true;
    else if (arg === '--browser') flags.browser = argv[++i];
    else if (arg === '--timeout') flags.timeout = parseInt(argv[++i], 10);
    else if (arg === '--output') flags.outputDir = argv[++i];
    else if (arg === '--param') {
      const [k, v] = argv[++i].split('=');
      params[k.trim()] = (v || '').trim();
    } else if (arg.startsWith('--param=')) {
      const [k, v] = arg.slice(8).split('=');
      params[k.trim()] = (v || '').trim();
    }
  }

  return { scenarioPath, params, flags };
}

// ============================================================
// Variable substitution in scenario steps
// ============================================================
function substituteVars(obj, params) {
  if (typeof obj === 'string') {
    return obj.replace(/\{\{(\w+)\}\}/g, (_, key) => params[key] ?? `{{${key}}}`);
  }
  if (Array.isArray(obj)) return obj.map(v => substituteVars(v, params));
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = substituteVars(v, params);
    return out;
  }
  return obj;
}

// ============================================================
// Scenario loader
// ============================================================
function loadScenario(scenarioPath, params) {
  if (!scenarioPath) {
    printUsage();
    process.exit(1);
  }
  const resolved = path.resolve(scenarioPath);
  if (!fs.existsSync(resolved)) {
    console.error(`Scenario not found: ${resolved}`);
    process.exit(1);
  }
  const scenario = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  return substituteVars(scenario, params);
}

function printUsage() {
  console.log(`
Playwright Workflow Runner
══════════════════════════

Usage:
  node workflow-runner.js <scenario.json> [options] [--param key=value...]

Options:
  --headed              Show browser window (default: headless)
  --browser <type>      chromium | firefox | webkit (default: chromium)
  --timeout <ms>        Step timeout (default: 15000)
  --output <dir>        Output directory for reports/screenshots
  --verbose, -v         Print detailed step-by-step logs
  --param key=value     Override scenario variables (repeatable)

Scenario Variables:
  Use {{key}} in scenario steps, pass values via --param.
  Built-in: {{timestamp}}, {{date}}

Example:
  node workflow-runner.js scenarios/login-flow.json ^
    --param baseUrl=https://app.example.com ^
    --param username=qa@test.com ^
    --param password=Test@123
`);
}

// ============================================================
// Action execution — step type dispatch
// ============================================================
async function executeStep(page, context, browser, step, ctx) {
  const { type, ...rest } = step;
  switch (type) {
    case 'goto':
      return await actionGoto(page, rest, ctx);
    case 'click':
      return await actionClick(page, rest, ctx);
    case 'fill':
      return await actionFill(page, rest, ctx);
    case 'type':
      return await actionType(page, rest, ctx);
    case 'press':
      return await actionPress(page, rest, ctx);
    case 'select':
      return await actionSelect(page, rest, ctx);
    case 'hover':
      return await actionHover(page, rest, ctx);
    case 'scroll':
      return await actionScroll(page, rest, ctx);
    case 'wait':
      return await actionWait(page, rest, ctx);
    case 'screenshot':
      return await actionScreenshot(page, rest, ctx);
    case 'eval':
      return await actionEval(page, rest, ctx);
    case 'extract':
      return await actionExtract(page, rest, ctx);
    case 'export':
      return await actionExport(page, rest, ctx);
    case 'session':
      return await actionSession(page, context, rest, ctx);
    case 'reuse-session':
      return { ok: true, note: `将从 ${rest.path || ctx.sessionFile} 加载会话状态` };
    case 'log':
      return { ok: true, note: rest.message || '' };
    case 'assert-only':
      return { ok: true, note: '仅执行验证，无实际操作' };
    case 'loop':
      return await actionLoop(page, context, browser, rest, ctx);
    default:
      throw new Error(`Unknown step type: ${type}`);
  }
}

// ============================================================
// Individual action implementations
// ============================================================
async function actionGoto(page, step, ctx) {
  const { url, waitUntil = 'domcontentloaded' } = step;
  const resp = await page.goto(url, { waitUntil, timeout: ctx.timeout });
  return { ok: true, note: `已跳转至 ${page.url()}（HTTP ${resp?.status() ?? '未知'}）` };
}

async function actionClick(page, step, ctx) {
  const { selector, force = false, double = false } = step;
  const loc = resolveLocator(page, selector);
  await loc.first().waitFor({ state: 'visible' });
  await loc.first().click({ force, clickCount: double ? 2 : 1 });
  return { ok: true, note: `已点击 ${selector}` };
}

async function actionFill(page, step, ctx) {
  const { selector, value } = step;
  const loc = resolveLocator(page, selector);
  await loc.first().waitFor({ state: 'visible' });
  await loc.first().fill(value);
  return { ok: true, note: `已填写 ${selector}` };
}

async function actionType(page, step, ctx) {
  const { selector, value, delay = 50 } = step;
  const loc = resolveLocator(page, selector);
  await loc.first().waitFor({ state: 'visible' });
  await loc.first().click();
  await loc.first().clear();
  await loc.first().type(value, { delay });
  return { ok: true, note: `已在 ${selector} 输入 "${truncate(value)}"` };
}

async function actionPress(page, step, ctx) {
  const { selector, key } = step;
  const loc = resolveLocator(page, selector);
  await loc.first().waitFor({ state: 'visible' });
  await loc.first().press(key);
  return { ok: true, note: `已在 ${selector} 按下 ${key} 键` };
}

async function actionSelect(page, step, ctx) {
  const { selector, option } = step;
  const loc = resolveLocator(page, selector);
  await loc.first().waitFor({ state: 'visible' });
  try { await loc.first().selectOption({ label: option }); }
  catch { await loc.first().selectOption({ value: option }); }
  return { ok: true, note: `已选择 "${option}"` };
}

async function actionHover(page, step, ctx) {
  const { selector } = step;
  const loc = resolveLocator(page, selector);
  await loc.first().waitFor({ state: 'visible' });
  await loc.first().hover();
  return { ok: true, note: `已悬停 ${selector}` };
}

async function actionScroll(page, step, ctx) {
  const { direction = 'down', pixels = 500 } = step;
  const dirZh = { down: '向下', up: '向上', left: '向左', right: '向右' }[direction] || direction;
  if (direction === 'down') await page.mouse.wheel(0, pixels);
  else if (direction === 'up') await page.mouse.wheel(0, -pixels);
  else if (direction === 'right') await page.mouse.wheel(pixels, 0);
  else if (direction === 'left') await page.mouse.wheel(-pixels, 0);
  await sleep(300);
  return { ok: true, note: `已${dirZh}滚动 ${pixels}px` };
}

async function actionWait(page, step, ctx) {
  const { condition, timeout: waitTimeout } = step;
  const t = waitTimeout || ctx.timeout;
  if (condition === 'networkidle') { await page.waitForLoadState('networkidle', { timeout: t }); }
  else if (condition === 'load') { await page.waitForLoadState('load', { timeout: t }); }
  else if (condition === 'domcontentloaded') { await page.waitForLoadState('domcontentloaded', { timeout: t }); }
  else if (condition.startsWith('visible:')) {
    const sel = condition.slice(8);
    const loc = resolveLocator(page, sel);
    await loc.first().waitFor({ state: 'visible', timeout: t });
  } else if (condition.startsWith('hidden:')) {
    const sel = condition.slice(7);
    const loc = resolveLocator(page, sel);
    await loc.first().waitFor({ state: 'hidden', timeout: t });
  } else if (condition.startsWith('text:')) {
    const text = condition.slice(5);
    await page.getByText(text).first().waitFor({ state: 'visible', timeout: t });
  } else if (condition.startsWith('url:')) {
    const pattern = condition.slice(4);
    await page.waitForURL(new RegExp(pattern), { timeout: t });
  } else if (/^\d+$/.test(condition)) {
    await sleep(parseInt(condition, 10));
  } else {
    const loc = resolveLocator(page, condition);
    await loc.first().waitFor({ state: 'attached', timeout: t });
  }
  const condZh = { networkidle: '网络空闲', load: '页面加载完成', domcontentloaded: 'DOM就绪' }[condition] || condition;
  return { ok: true, note: `已等待（${condZh}）` };
}

async function actionScreenshot(page, step, ctx) {
  const { name, fullPage = false, annotate = false } = step;
  const filename = step.path || `screenshot-${ctx.stepIndex}-${name || Date.now()}.png`;
  const filePath = path.resolve(ctx.outputDir, 'screenshots', filename);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  await page.screenshot({ path: filePath, fullPage });
  return { ok: true, note: `截图已保存：${path.relative(ctx.outputDir, filePath)}` };
}

async function actionEval(page, step, ctx) {
  const { code, saveAs } = step;
  const result = await page.evaluate(code);
  if (saveAs) ctx.extracted[saveAs] = result;
  return { ok: true, note: `脚本执行结果：${truncate(typeof result === 'string' ? result : JSON.stringify(result), 100)}` };
}

async function actionExtract(page, step, ctx) {
  const { selector, attr, name, multiple = false } = step;
  const loc = resolveLocator(page, selector);
  let value;
  if (multiple) {
    const count = await loc.count();
    const items = [];
    for (let i = 0; i < count; i++) {
      const l = loc.nth(i);
      items.push(attr ? await l.getAttribute(attr) : await l.textContent());
    }
    value = items.map(s => (s || '').trim());
  } else {
    const l = loc.first();
    value = attr ? await l.getAttribute(attr) : (await l.textContent() || '').trim();
  }
  if (name) ctx.extracted[name] = value;
  return { ok: true, note: `已提取 ${name || selector}：${truncate(JSON.stringify(value), 80)}` };
}

async function actionExport(page, step, ctx) {
  const { format = 'json', data, dataName, path: filePath } = step;
  let content;
  let resolvedPath;
  if (dataName && ctx.extracted[dataName] !== undefined) {
    content = ctx.extracted[dataName];
  } else if (data !== undefined) {
    content = data;
  } else {
    content = ctx.extracted;
  }
  resolvedPath = filePath
    ? path.resolve(ctx.outputDir, filePath)
    : path.resolve(ctx.outputDir, `export-${Date.now()}.${format}`);
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });

  let outputStr;
  if (format === 'json') outputStr = JSON.stringify(content, null, 2);
  else if (format === 'csv') outputStr = arrayToCSV(content);
  else if (format === 'txt') outputStr = String(content);
  else outputStr = String(content);

  fs.writeFileSync(resolvedPath, outputStr, 'utf8');
  return { ok: true, note: `数据已导出至 ${path.relative(ctx.outputDir, resolvedPath)}（${outputStr.length} 字节）` };
}

async function actionSession(page, context, step, ctx) {
  if (step.action === 'save') {
    const sessionPath = path.resolve(ctx.outputDir, step.path || `session-${ctx.timestamp}.json`);
    fs.mkdirSync(path.dirname(sessionPath), { recursive: true });
    await context.storageState({ path: sessionPath });
    ctx.sessionFile = sessionPath;
    return { ok: true, note: `会话已保存至 ${path.relative(ctx.outputDir, sessionPath)}` };
  } else if (step.action === 'load') {
    const sessionPath = path.resolve(step.path);
    ctx.pendingSession = sessionPath;
    return { ok: true, note: `将加载会话 ${step.path}` };
  }
  throw new Error(`未知的会话操作：${step.action}`);
}

async function actionLoop(page, context, browser, step, ctx) {
  const { over, steps, varName = 'item' } = step;
  const items = ctx.extracted[over] || over;
  const results = [];
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: true, note: `循环已跳过：${over} 为空或非数组` };
  }
  for (let i = 0; i < items.length; i++) {
    ctx.extracted[varName] = items[i];
    ctx.extracted[`${varName}_index`] = i;
    ctx.stepIndex++;
    const subResults = await runSteps(page, context, browser, steps, ctx, `循环[${i}]`);
    results.push({ item: items[i], results: subResults });
  }
  return { ok: true, note: `循环完成，共 ${items.length} 次迭代`, data: results };
}

// ============================================================
// Assertion engine
// ============================================================
async function runAssertions(page, context, assertions, ctx) {
  if (!assertions || assertions.length === 0) return { passed: 0, failed: 0, results: [] };
  const results = [];
  for (const assert of assertions) {
    try {
      const result = await runAssertion(page, context, assert, ctx);
      results.push({ assert, ...result });
      if (result.passed) ctx.verbose && console.log(`    ✅ ASSERT: ${describeAssertion(assert)}`);
      else ctx.verbose && console.log(`    ❌ ASSERT FAILED: ${describeAssertion(assert)} — ${result.reason}`);
    } catch (err) {
      results.push({ assert, passed: false, reason: err.message });
    }
  }
  const passed = results.filter(r => r.passed).length;
  const failed = results.length - passed;
  return { passed, failed, results };
}

async function runAssertion(page, context, assert, ctx) {
  const { type } = assert;
  switch (type) {
    case 'visible': {
      const loc = resolveLocator(page, assert.selector);
      const count = await loc.count();
      if (count === 0) return { passed: false, reason: 'element not found' };
      const isVisible = await loc.first().isVisible().catch(() => false);
      return { passed: isVisible, reason: isVisible ? null : 'element not visible' };
    }
    case 'hidden': {
      const loc = resolveLocator(page, assert.selector);
      const count = await loc.count();
      if (count === 0) return { passed: true };
      const isHidden = !(await loc.first().isVisible().catch(() => true));
      return { passed: isHidden, reason: isHidden ? null : 'element is visible but should be hidden' };
    }
    case 'text': {
      let text;
      if (assert.selector) {
        const loc = resolveLocator(page, assert.selector);
        text = await loc.textContent().catch(() => '');
      } else {
        text = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
      }
      const match = assert.contains
        ? text.includes(assert.contains)
        : text.trim() === assert.equals;
      return { passed: match, reason: match ? null : `expected text ${assert.contains ? 'to contain' : '='} "${assert.contains || assert.equals}", got "${truncate(text)}"` };
    }
    case 'url': {
      const url = page.url();
      const match = assert.contains ? url.includes(assert.contains) : url === assert.equals;
      return { passed: match, reason: match ? null : `URL mismatch: ${url}` };
    }
    case 'count': {
      const loc = resolveLocator(page, assert.selector);
      const count = await loc.count();
      const ok = assert.atLeast ? count >= assert.atLeast
        : assert.atMost ? count <= assert.atMost
        : assert.equals !== undefined ? count === assert.equals
        : true;
      return { passed: ok, reason: ok ? null : `expected count ${assert.equals ?? assert.atLeast ?? assert.atMost}, got ${count}` };
    }
    case 'value': {
      const loc = resolveLocator(page, assert.selector);
      const val = await loc.inputValue().catch(() => '');
      const match = assert.contains ? val.includes(assert.contains) : val === assert.equals;
      return { passed: match, reason: match ? null : `value mismatch: "${val}"` };
    }
    case 'title': {
      const title = await page.title();
      const match = assert.contains ? title.includes(assert.contains) : title === assert.equals;
      return { passed: match, reason: match ? null : `title: "${title}"` };
    }
    case 'extracted': {
      const val = ctx.extracted[assert.name];
      const ok = assert.contains ? String(val).includes(assert.contains)
        : assert.notEmpty ? !!val && (Array.isArray(val) ? val.length > 0 : String(val).length > 0)
        : assert.type === 'array' ? Array.isArray(val)
        : val === assert.equals;
      return { passed: ok, reason: ok ? null : `extracted "${assert.name}": ${truncate(JSON.stringify(val))}` };
    }
    default:
      return { passed: false, reason: `unknown assertion type: ${type}` };
  }
}

function describeAssertion(a) {
  if (a.type === 'visible') return `element "${a.selector}" should be visible`;
  if (a.type === 'hidden') return `element "${a.selector}" should be hidden`;
  if (a.type === 'text') return a.selector ? `"${a.selector}" text ${a.contains ? 'contains' : '='} "${a.contains || a.equals}"` : `page text ${a.contains ? 'contains' : '='} "${a.contains || a.equals}"`;
  if (a.type === 'url') return `url ${a.contains ? 'contains' : '='} "${a.contains || a.equals}"`;
  if (a.type === 'count') return `count of "${a.selector}" ${a.equals !== undefined ? '=' : a.atLeast ? '>=' : '<='} ${a.equals ?? a.atLeast ?? a.atMost}`;
  if (a.type === 'value') return `"${a.selector}" value ${a.contains ? 'contains' : '='} "${a.contains || a.equals}"`;
  if (a.type === 'title') return `title ${a.contains ? 'contains' : '='} "${a.contains || a.equals}"`;
  if (a.type === 'extracted') return `extracted "${a.name}" valid`;
  return a.type;
}

// ============================================================
// Main step runner
// ============================================================
async function runSteps(page, context, browser, steps, ctx, label = '') {
  const results = [];

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const stepLabel = step.label || `${label}${label ? '.' : ''}step-${i + 1}`;
    const stepIndex = ctx.stepIndex++;

    ctx.verbose && console.log(`\n  [${stepIndex}] ${stepLabel} (${step.type})`);
    if (ctx.verbose && step.params) console.log(`    params: ${JSON.stringify(step.params)}`);

    const attempts = step.retry || 1;
    let actionResult = null;
    let stepError = null;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        actionResult = await executeStep(page, context, browser, step, ctx);
        stepError = null;
        break;
      } catch (err) {
        stepError = err;
        ctx.verbose && console.log(`    attempt ${attempt}/${attempts} failed: ${err.message}`);
        if (attempt < attempts) await sleep(1000 * attempt);
      }
    }

    // Auto-screenshot after action (unless it IS a screenshot action)
    let screenshotPath = null;
    if (step.type !== 'screenshot' && (step.screenshotAfter !== false || ctx.alwaysScreenshot)) {
      try {
        const filename = `step-${String(stepIndex).padStart(3, '0')}-${slugify(step.type)}.png`;
        const filePath = path.resolve(ctx.outputDir, 'screenshots', filename);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        await page.screenshot({ path: filePath, fullPage: step.fullPage || false });
        screenshotPath = path.relative(ctx.outputDir, filePath);
      } catch (err) {
        ctx.verbose && console.log(`    screenshot failed: ${err.message}`);
      }
    }

    // Run assertions
    let assertResults = { passed: 0, failed: 0, results: [] };
    if (!stepError && step.assertions) {
      assertResults = await runAssertions(page, context, step.assertions, ctx);
    }

    const stepResult = {
      index: stepIndex,
      label: stepLabel,
      type: step.type,
      params: stripSecrets(step),
      ok: !stepError,
      note: actionResult?.note || null,
      extracted: actionResult?.data || null,
      error: stepError ? stepError.message : null,
      assertions: assertResults,
      screenshot: screenshotPath,
      duration: actionResult ? actionResult.duration : null,
    };

    results.push(stepResult);

    // Log summary
    if (stepError) {
      console.error(`  ❌ [${stepLabel}] FAILED: ${stepError.message}`);
      if (step.stopOnError === true) break; // halt on error only when explicitly requested
    } else if (assertResults.failed > 0) {
      console.error(`  ❌ [${stepLabel}] ${actionResult?.note || 'done'} — ${assertResults.failed}/${assertResults.passed + assertResults.failed} assertions failed`);
      if (step.stopOnAssertionFailure === true) break;
    } else {
      const assertTag = assertResults.passed > 0 ? ` ✅ ${assertResults.passed} assertions` : '';
      console.log(`  ✅ [${stepLabel}] ${actionResult?.note || 'done'}${assertTag}`);
    }
  }

  return results;
}

// ============================================================
// Helpers
// ============================================================
function resolveLocator(page, selector) {
  if (typeof selector !== 'string') return page.locator(selector);
  if (selector.startsWith('role:')) {
    const parts = selector.slice(5).split('|');
    return page.getByRole(parts[0], parts[1] ? { name: parts[1] } : {});
  }
  if (selector.startsWith('text:')) return page.getByText(selector.slice(5));
  if (selector.startsWith('label:')) return page.getByLabel(selector.slice(6));
  if (selector.startsWith('placeholder:')) return page.getByPlaceholder(selector.slice(12));
  if (selector.startsWith('testid:')) return page.getByTestId(selector.slice(7));
  return page.locator(selector);
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function truncate(s, max = 60) {
  const str = typeof s === 'string' ? s : String(s);
  return str.length > max ? str.slice(0, max) + '…' : str;
}
function slugify(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
function stripSecrets(step) {
  const out = { ...step };
  if (out.password) out.password = '***';
  if (out.value && /password|secret|token/i.test(JSON.stringify(out))) out.value = '***';
  delete out.assertions;
  delete out.retry;
  return out;
}

function arrayToCSV(data) {
  if (!Array.isArray(data)) return String(data);
  if (data.length === 0) return '';
  const headers = Object.keys(data[0]);
  const escape = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [
    headers.map(escape).join(','),
    ...data.map(row => headers.map(h => escape(row[h])).join(',')),
  ].join('\n');
}

// ============================================================
// Report generation
// ============================================================
function generateReport(scenario, results, ctx, totalDuration) {
  const totalSteps = results.length;
  const successSteps = results.filter(r => r.ok && r.assertions.failed === 0).length;
  const failedSteps = results.filter(r => !r.ok || r.assertions.failed > 0).length;
  const allAssertions = results.reduce((s, r) => s + r.assertions.passed + r.assertions.failed, 0);
  const passedAssertions = results.reduce((s, r) => s + r.assertions.passed, 0);

  const summary = {
    scenario: scenario.name,
    description: scenario.description,
    timestamp: ctx.timestamp,
    duration_ms: totalDuration,
    total_steps: totalSteps,
    success_steps: successSteps,
    failed_steps: failedSteps,
    total_assertions: allAssertions,
    passed_assertions: passedAssertions,
    failed_assertions: allAssertions - passedAssertions,
    extracted_keys: Object.keys(ctx.extracted),
  };

  // JSON report
  const jsonPath = path.resolve(ctx.outputDir, 'report.json');
  fs.writeFileSync(jsonPath, JSON.stringify({ summary, results, extracted: ctx.extracted }, null, 2), 'utf8');
  console.log(`\n📊 JSON report: ${path.relative(ctx.outputDir, jsonPath)}`);

  // HTML report
  const htmlPath = path.resolve(ctx.outputDir, 'report.html');
  fs.writeFileSync(htmlPath, buildHtmlReport(summary, results, ctx), 'utf8');
  console.log(`📊 HTML report: ${path.relative(ctx.outputDir, htmlPath)}`);

  return summary;
}

function buildHtmlReport(summary, results, ctx) {
  const pct = summary.total_steps > 0
    ? Math.round((summary.success_steps / summary.total_steps) * 100)
    : 0;
  const assertPct = summary.total_assertions > 0
    ? Math.round((summary.passed_assertions / summary.total_assertions) * 100)
    : 0;
  const allPass = summary.failed_steps === 0 && summary.failed_assertions === 0;
  const durationSec = (summary.duration_ms / 1000).toFixed(1);

  // ===== 圆环图（内嵌 SVG，无需外部依赖）=====
  function ringSvg(percent, size = 140, stroke = 14, color = '#1a7f37') {
    const r = (size - stroke) / 2;
    const c = 2 * Math.PI * r;
    const offset = c - (percent / 100) * c;
    const bgColor = allPass ? '#dafbe1' : '#ffebe9';
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">
      <circle cx="${size/2}" cy="${size/2}" r="${r}" fill="none" stroke="#eaeef2" stroke-width="${stroke}"/>
      <circle cx="${size/2}" cy="${size/2}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}"
        stroke-dasharray="${c}" stroke-dashoffset="${offset}" stroke-linecap="round"
        transform="rotate(-90 ${size/2} ${size/2})"/>
      <text x="50%" y="48%" text-anchor="middle" font-size="${size * 0.22}" font-weight="700" fill="${color}">${percent}%</text>
      <text x="50%" y="66%" text-anchor="middle" font-size="${size * 0.1}" fill="#656d76">通过率</text>
    </svg>`;
  }

  // ===== 异常步骤（排前面，红色高亮）=====
  const failedSteps = results.filter(r => !r.ok || r.assertions.failed > 0);
  const failedHtml = failedSteps.length > 0 ? failedSteps.map(r => `
    <div class="failure-item">
      <div class="failure-head">❌ 步骤 #${r.index} · ${escapeHtml(r.label)}</div>
      ${r.error ? `<div class="failure-reason">执行异常：${escapeHtml(r.error)}</div>` : ''}
      ${r.assertions.failed > 0 ? `<div class="failure-reason">验证点未通过：${r.assertions.failed} 项</div>` : ''}
    </div>`).join('')
    : `<div class="all-good">🎉 太棒了！本次测试未发现任何异常，所有步骤和验证点均通过。</div>`;

  // ===== 详细执行表 =====
  function stepTypeZh(t) {
    const map = { goto: '页面跳转', click: '点击操作', fill: '填写输入', type: '模拟打字',
      press: '按键操作', select: '下拉选择', hover: '鼠标悬停', scroll: '页面滚动',
      wait: '条件等待', screenshot: '屏幕截图', eval: '脚本执行', extract: '数据提取',
      export: '数据导出', session: '会话管理', 'assert-only': '仅验证', log: '日志输出', loop: '循环操作' };
    return map[t] || t;
  }
  function assertTypeZh(t) {
    const map = { visible: '元素可见', hidden: '元素隐藏', text: '文本匹配', url: '地址匹配',
      title: '标题匹配', count: '数量校验', value: '值校验', extracted: '数据校验' };
    return map[t] || t;
  }

  const stepRows = results.map(r => {
    const ok = r.ok && r.assertions.failed === 0;
    const assertsHtml = r.assertions.results.length > 0
      ? r.assertions.results.map(a =>
          `<span class="${a.passed ? 'a-pass' : 'a-fail'}" title="${assertTypeZh(a.assert.type)}">${a.passed ? '✓' : '✗'} ${assertTypeZh(a.assert.type)}</span>`
        ).join(' ')
      : '<span class="a-empty">—</span>';
    const screenshot = r.screenshot ? `<a href="screenshots/${path.basename(r.screenshot)}" target="_blank" title="查看截图">📸</a>` : '';
    const errorMsg = r.error ? `<div class="error-line">${escapeHtml(r.error)}</div>` : '';
    const noteMsg = r.note ? `<div class="note-line">${escapeHtml(r.note)}</div>` : '';
    const statusBadge = ok
      ? `<span class="badge pass">✅ 通过</span>`
      : `<span class="badge fail">❌ 异常</span>`;
    return `<tr class="${ok ? 'row-pass' : 'row-fail'}">
      <td class="idx">${r.index + 1}</td>
      <td class="label">${escapeHtml(r.label)}</td>
      <td class="type">${stepTypeZh(r.type)}</td>
      <td class="status-cell">${statusBadge}</td>
      <td class="assert-cell">${r.assertions.passed}/${r.assertions.passed + r.assertions.failed} ${assertsHtml}</td>
      <td class="shot-cell">${screenshot}</td>
      <td class="out-cell">${errorMsg}${noteMsg}</td>
    </tr>`;
  }).join('\n');

  // ===== 执行摘要文字 =====
  const summaryText = allPass
    ? `本次自动化测试共执行 <b>${summary.total_steps}</b> 个步骤，覆盖 ${escapeHtml(summary.description || '核心业务流程')}，耗时 <b>${durationSec} 秒</b>，整体通过率 <b>${pct}%</b>。共完成 <b>${summary.total_assertions}</b> 项验证点，全部通过。`
    : `本次自动化测试共执行 <b>${summary.total_steps}</b> 个步骤，发现 <b style="color:#cf222e">${summary.failed_steps}</b> 个异常步骤，整体通过率 <b style="color:#cf222e">${pct}%</b>。请重点关注下方异常步骤列表。`;

  const reportTime = new Date(summary.timestamp?.replace(/-/g, '/') + 'Z').toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }).replace('T', ' ');

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>自动化测试报告 — ${escapeHtml(summary.scenario)}</title>
<style>
* { box-sizing: border-box; }
body { font-family: -apple-system, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', sans-serif; margin: 0; background: linear-gradient(135deg, #f6f8fa 0%, #eef2f7 100%); color: #24292f; min-height: 100vh; }
.container { max-width: 1280px; margin: 0 auto; padding: 32px 24px; }

/* 顶部结论条 */
.banner { text-align: center; font-size: 28px; font-weight: 700; padding: 28px 24px; border-radius: 16px; margin-bottom: 28px; box-shadow: 0 4px 12px rgba(0,0,0,0.08); }
.banner.pass { background: linear-gradient(135deg, #dafbe1 0%, #aceebb 100%); color: #1a7f37; }
.banner.fail { background: linear-gradient(135deg, #ffebe9 0%, #ffcecb 100%); color: #cf222e; }
.banner .sub { font-size: 14px; font-weight: 400; opacity: 0.8; margin-top: 8px; }
.banner .big-emoji { font-size: 42px; margin-right: 12px; vertical-align: middle; }

/* 报告头 */
.header { background: white; border-radius: 16px; padding: 24px 32px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); margin-bottom: 24px; }
.header h1 { margin: 0 0 8px 0; font-size: 22px; font-weight: 700; color: #24292f; }
.header .meta-row { display: flex; flex-wrap: wrap; gap: 20px; font-size: 13px; color: #656d76; }
.header .meta-row span { display: inline-flex; align-items: center; gap: 4px; }

/* 关键指标区 */
.kpi-area { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 20px; margin-bottom: 24px; }
.ring-card { background: white; border-radius: 16px; padding: 20px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); display: flex; align-items: center; gap: 20px; }
.ring-card h3 { margin: 0 0 4px 0; font-size: 14px; color: #656d76; font-weight: 500; }
.ring-card .big { font-size: 32px; font-weight: 700; color: ${allPass ? '#1a7f37' : '#cf222e'}; line-height: 1; }
.ring-card .unit { font-size: 13px; color: #656d76; margin-left: 4px; }
.ring-card .desc { font-size: 12px; color: #8b949e; margin-top: 8px; }
.metrics-card { background: white; border-radius: 16px; padding: 20px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); }
.metrics-card h3 { margin: 0 0 16px 0; font-size: 14px; color: #656d76; font-weight: 500; }
.metric-row { display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px dashed #eaeef2; font-size: 14px; }
.metric-row:last-child { border-bottom: none; }
.metric-row .label { color: #656d76; }
.metric-row .val { font-weight: 600; font-size: 16px; }
.metric-row .val.good { color: #1a7f37; }
.metric-row .val.bad { color: #cf222e; }

/* 执行摘要 */
.summary-box { background: white; border-radius: 16px; padding: 20px 24px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); margin-bottom: 24px; }
.summary-box h3 { margin: 0 0 12px 0; font-size: 15px; font-weight: 600; color: #24292f; }
.summary-box p { margin: 0; font-size: 14px; color: #3d4750; line-height: 1.8; }

/* 异常列表 */
.failures-box { background: white; border-radius: 16px; padding: 20px 24px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); margin-bottom: 24px; }
.failures-box h3 { margin: 0 0 16px 0; font-size: 15px; font-weight: 600; color: ${failedSteps.length > 0 ? '#cf222e' : '#1a7f37'}; }
.failure-item { background: #ffebe9; border-radius: 10px; padding: 12px 16px; margin-bottom: 10px; border-left: 4px solid #cf222e; }
.failure-head { font-weight: 600; color: #cf222e; font-size: 14px; margin-bottom: 4px; }
.failure-reason { font-size: 13px; color: #6e7781; font-family: 'SF Mono', Consolas, monospace; margin-top: 4px; }
.all-good { background: #dafbe1; border-radius: 10px; padding: 16px; font-size: 14px; color: #1a7f37; text-align: center; }

/* 详细步骤表 */
.detail-box { background: white; border-radius: 16px; padding: 20px 24px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); margin-bottom: 24px; overflow-x: auto; }
.detail-box h3 { margin: 0 0 16px 0; font-size: 15px; font-weight: 600; color: #24292f; }
table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; }
thead th { background: #f6f8fa; font-weight: 600; text-align: left; padding: 12px 14px; color: #57606a; border-bottom: 2px solid #eaeef2; font-size: 13px; }
tbody tr { transition: background 0.15s; }
tbody tr:hover { background: #f6f8fa; }
tbody tr.row-pass td { border-bottom: 1px solid #eaeef2; padding: 10px 14px; }
tbody tr.row-fail td { background: #fffbfb; border-bottom: 1px solid #ffebe9; padding: 10px 14px; }
tbody tr.row-fail:hover td { background: #ffe7e5; }
.idx { color: #8b949e; font-family: 'SF Mono', Consolas, monospace; width: 50px; text-align: center; }
.label { font-weight: 500; }
.type { color: #656d76; font-size: 12px; }
.status-cell { width: 90px; }
.assert-cell { font-size: 12px; min-width: 140px; }
.shot-cell { width: 50px; text-align: center; }
.out-cell { max-width: 280px; }

.badge { display: inline-block; padding: 3px 10px; border-radius: 12px; font-size: 12px; font-weight: 500; }
.badge.pass { background: #dafbe1; color: #1a7f37; }
.badge.fail { background: #ffebe9; color: #cf222e; }

.a-pass { color: #1a7f37; margin-right: 6px; font-size: 12px; }
.a-fail { color: #cf222e; margin-right: 6px; font-size: 12px; }
.a-empty { color: #c5cdd5; }
.error-line { color: #cf222e; font-family: 'SF Mono', Consolas, monospace; font-size: 12px; margin-top: 4px; }
.note-line { color: #656d76; font-size: 12px; margin-top: 2px; }

a { color: #0969da; text-decoration: none; }
a:hover { text-decoration: underline; }

/* 底部技术信息 */
.footer { background: white; border-radius: 12px; padding: 14px 20px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); text-align: center; font-size: 12px; color: #8b949e; }
.footer .sep { margin: 0 10px; color: #d0d7de; }

@media (max-width: 900px) {
  .kpi-area { grid-template-columns: 1fr; }
  .banner { font-size: 22px; padding: 20px; }
  .container { padding: 16px; }
}
</style></head><body><div class="container">

<!-- 顶部结论条 -->
<div class="banner ${allPass ? 'pass' : 'fail'}">
  <span class="big-emoji">${allPass ? '🎉' : '⚠️'}</span>
  ${allPass ? '本次自动化测试全部通过，系统状态正常' : `发现 ${summary.failed_steps} 个异常步骤，${summary.failed_assertions} 项验证点未通过`}
  <div class="sub">${escapeHtml(summary.scenario)}</div>
</div>

<!-- 报告头 -->
<div class="header">
  <h1>📋 ${escapeHtml(summary.scenario)}</h1>
  <div class="meta-row">
    <span>📅 报告时间：${reportTime}</span>
    <span>⏱ 执行耗时：${durationSec} 秒</span>
    <span>🖥 浏览器：Chromium</span>
    <span>📂 报告版本：v1.0</span>
  </div>
</div>

<!-- 关键指标 -->
<div class="kpi-area">
  <div class="ring-card">
    ${ringSvg(pct, 130, 12, allPass ? '#1a7f37' : '#cf222e')}
    <div>
      <h3>测试步骤通过率</h3>
      <div><span class="big" style="color:${allPass ? '#1a7f37' : '#cf222e'}">${pct}%</span><span class="unit">总体</span></div>
      <div class="desc">${summary.success_steps}/${summary.total_steps} 个步骤通过</div>
    </div>
  </div>
  <div class="ring-card">
    ${ringSvg(assertPct, 130, 12, allPass ? '#0969da' : '#cf222e')}
    <div>
      <h3>验证点通过率</h3>
      <div><span class="big" style="color:${allPass ? '#0969da' : '#cf222e'}">${assertPct}%</span><span class="unit">总体</span></div>
      <div class="desc">${summary.passed_assertions}/${summary.total_assertions} 项验证点通过</div>
    </div>
  </div>
  <div class="metrics-card">
    <h3>📊 核心指标一览</h3>
    <div class="metric-row"><span class="label">总步骤数</span><span class="val">${summary.total_steps}</span></div>
    <div class="metric-row"><span class="label">通过步骤</span><span class="val good">${summary.success_steps}</span></div>
    <div class="metric-row"><span class="label">异常步骤</span><span class="val ${summary.failed_steps > 0 ? 'bad' : 'good'}">${summary.failed_steps}</span></div>
    <div class="metric-row"><span class="label">总验证点</span><span class="val">${summary.total_assertions}</span></div>
    <div class="metric-row"><span class="label">耗时</span><span class="val">${durationSec} 秒</span></div>
  </div>
</div>

<!-- 执行摘要 -->
<div class="summary-box">
  <h3>📝 执行摘要</h3>
  <p>${summaryText}</p>
</div>

<!-- 异常列表 -->
<div class="failures-box">
  <h3>${failedSteps.length > 0 ? `🔴 异常步骤列表（${failedSteps.length} 项）` : '✅ 异常步骤列表（无异常）'}</h3>
  ${failedHtml}
</div>

<!-- 详细执行表 -->
<div class="detail-box">
  <h3>📋 详细执行记录（${summary.total_steps} 个步骤）</h3>
  <table>
  <thead><tr>
    <th>#</th><th>步骤名称</th><th>类型</th><th>状态</th><th>验证点</th><th>截图</th><th>输出/错误</th>
  </tr></thead>
  <tbody>${stepRows}</tbody>
  </table>
</div>

<!-- 底部 -->
<div class="footer">
  本报告由 Playwright 自动化测试框架自动生成 <span class="sep">·</span> 数据时间：${reportTime}
  ${ctx.extracted && Object.keys(ctx.extracted).length > 0 ? `<span class="sep">·</span> 提取数据：${Object.keys(ctx.extracted).join(', ')}` : ''}
</div>

</div></body></html>`;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ============================================================
// Entry point
// ============================================================
async function main() {
  const start = Date.now();
  const { scenarioPath, params, flags } = parseArgs(process.argv.slice(2));
  const scenario = loadScenario(scenarioPath, { ...params, timestamp: Date.now(), date: new Date().toISOString().slice(0, 10) });

  // Setup output
  const runId = scenario.slug || slugify(scenario.name || 'scenario');
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outputDir = flags.outputDir || path.resolve(process.cwd(), 'workflow-output', `${runId}-${ts}`);
  fs.mkdirSync(path.resolve(outputDir, 'screenshots'), { recursive: true });

  // ---- 证据层 L3：执行时脚本快照 ----
  // 存「原始文本」而非替换参数后的对象，保证可原样重跑；哈希用于证明「当时跑的就是这一份」。
  const rawScenarioText = fs.readFileSync(path.resolve(scenarioPath), 'utf8');
  fs.writeFileSync(path.resolve(outputDir, 'scenario.snapshot.json'), rawScenarioText, 'utf8');
  const scenarioMeta = {
    sourceFile: path.basename(scenarioPath),
    sha256: crypto.createHash('sha256').update(rawScenarioText).digest('hex'),
    runner: 'workflow-runner.js',
    browser: flags.browser,
    timeoutMs: flags.timeout,
    paramKeys: Object.keys(params || {}),
    capturedAt: new Date().toISOString(),
    rerun: 'node workflow-runner.js scenario.snapshot.json --output <new-dir> [--param key=value]',
  };
  fs.writeFileSync(path.resolve(outputDir, 'scenario.meta.json'), JSON.stringify(scenarioMeta, null, 2), 'utf8');

  const ctx = {
    outputDir,
    timeout: flags.timeout,
    verbose: flags.verbose,
    stepIndex: 0,
    timestamp: ts,
    extracted: {},
    sessionFile: null,
    pendingSession: scenario.sessionFile || null,
    alwaysScreenshot: scenario.alwaysScreenshot !== false,
  };

  console.log(`\n🧪 Playwright Workflow Runner`);
  console.log(`📋 Scenario: ${scenario.name}`);
  console.log(`📁 Output:   ${outputDir}`);
  console.log(`🎯 Steps:    ${scenario.steps.length}`);

  // Launch
  const browserFactory = { chromium, firefox, webkit }[flags.browser] || chromium;
  const launchOpts = { headless: !flags.headed, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  const browser = await browserFactory.launch(launchOpts);

  const contextOpts = { viewport: { width: 1280, height: 800 } };
  if (ctx.pendingSession && fs.existsSync(ctx.pendingSession)) {
    contextOpts.storageState = ctx.pendingSession;
    console.log(`🔐 Loading saved session from ${ctx.pendingSession}`);
  } else if (scenario.storageState && fs.existsSync(scenario.storageState)) {
    contextOpts.storageState = scenario.storageState;
    console.log(`🔐 Loading storage state from ${scenario.storageState}`);
  }

  const context = await browser.newContext(contextOpts);
  const page = await context.newPage();
  page.setDefaultTimeout(flags.timeout);

  // ---- 证据层 L2：trace 录制 ----
  // QA_TRACE 四档：
  //   off                 不录
  //   retain-on-failure   默认，全都录，通过即丢弃（只留失败现场）
  //   slim                录 DOM 快照但不录 screencast，通过也保留（实测体积约全量的 27%，视页面 DOM 复杂度浮动）
  //   on                  全量录（含 screencast），全部保留
  // 注意：trace 是「当时」的现场；重跑得到的是「现在」，不能互相替代。
  const traceMode = String(process.env.QA_TRACE || 'retain-on-failure').toLowerCase();
  const traceOn = traceMode !== 'off';
  const traceOpts = traceMode === 'slim'
    ? { screenshots: false, snapshots: true, sources: true }
    : { screenshots: true, snapshots: true, sources: true };
  let traceRecording = false;
  if (traceOn) {
    try {
      await context.tracing.start(traceOpts);
      traceRecording = true;
      console.log(`🎬 Trace: 录制中（策略 ${traceMode}）`);
    } catch (e) {
      console.warn(`⚠️ Trace 启动失败，继续执行：${e.message}`);
    }
  }

  // Event capture
  const events = [];
  page.on('console', m => events.push({ type: 'console', level: m.type(), text: m.text() }));
  page.on('pageerror', e => events.push({ type: 'pageerror', text: e.message }));
  page.on('requestfailed', r => events.push({ type: 'requestfailed', url: r.url(), text: r.failure()?.errorText || '' }));

  // Run
  let allResults = [];
  try {
    allResults = await runSteps(page, context, browser, scenario.steps, ctx);
  } catch (err) {
    console.error(`\n💥 Fatal error: ${err.message}`);
  } finally {
    const totalDuration = Date.now() - start;
    console.log(`\n⏱  Total: ${totalDuration}ms (${(totalDuration / 1000).toFixed(1)}s)`);

    // Collect events into report
    const eventsPath = path.resolve(outputDir, 'browser-events.json');
    fs.writeFileSync(eventsPath, JSON.stringify(events, null, 2), 'utf8');

    const summary = generateReport(scenario, allResults, ctx, totalDuration);

    // ---- 证据层 L2：trace 落地（retain-on-failure 时「通过即丢弃」）----
    const traceInfo = { mode: traceMode, recorded: traceRecording, kept: false, file: null };
    if (traceRecording) {
      const failed = summary.failed_steps > 0;
      const keep = failed || ['on', 'all', 'always', 'slim'].includes(traceMode);
      try {
        if (keep) {
          const tp = path.resolve(outputDir, 'trace.zip');
          await context.tracing.stop({ path: tp });
          traceInfo.kept = true;
          traceInfo.file = 'trace.zip';
          traceInfo.bytes = fs.statSync(tp).size;
          traceInfo.view = `npx playwright show-trace "${tp}"`;
          console.log(`🎬 Trace 已保留：${tp}（${(traceInfo.bytes / 1024 / 1024).toFixed(1)} MB）`);
        } else {
          await context.tracing.stop();
          console.log(`🎬 Trace 已丢弃（用例全部通过；需保留轻量快照请设 QA_TRACE=slim，全量留证设 QA_TRACE=on）`);
        }
      } catch (e) {
        traceInfo.error = e.message;
        console.warn(`⚠️ Trace 落盘失败：${e.message}`);
      }
    }
    fs.writeFileSync(path.resolve(outputDir, 'trace-meta.json'), JSON.stringify(traceInfo, null, 2), 'utf8');

    // Close
    await context.close();
    await browser.close();

    // Final summary
    console.log(`\n═══════════════════════════════════════`);
    console.log(`  Overall: ${summary.failed_steps === 0 ? '✅ ALL PASSED' : '❌ ' + summary.failed_steps + ' FAILED'}`);
    console.log(`  Steps:   ${summary.success_steps}/${summary.total_steps} passed`);
    console.log(`  Asserts: ${summary.passed_assertions}/${summary.total_assertions} passed`);
    console.log(`  Output:  ${outputDir}`);
    if (traceInfo.kept) console.log(`  Trace:   ${traceInfo.file}（npx playwright show-trace 可回放）`);
    if (Object.keys(ctx.extracted).length > 0) {
      console.log(`  Data:    ${Object.keys(ctx.extracted).join(', ')}`);
    }
    console.log(`═══════════════════════════════════════\n`);

    if (summary.failed_steps > 0) process.exitCode = 1;
  }
}

// Handle Ctrl+C
process.on('SIGINT', () => {
  console.log('\n⏹  Interrupted by user');
  process.exit(130);
});

main().catch(err => {
  console.error('💥 Fatal:', err);
  process.exit(1);
});
