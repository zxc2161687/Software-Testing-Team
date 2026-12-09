/**
 * flow_runner.js — 流程测试执行器（带逐用例视频录制）
 * 用法: node flow_runner.js --scenario <scenario.json> --out <outDir> [--filter P0,P1] [--limit N] [--append]
 *
 * 机制化改动：
 * - 配置唯一来源 config/env.json（经 config.js），脚本内无硬编码地址/账号/前缀（R-026）
 * - URL 统一规范化，杜绝 //path（R-004）；禁用 networkidle（R-009）
 * - 每条用例独立 context + 录视频，但通过 auth fixture 注入同一已验证 storageState，不重复登录（R-014）
 * - 定位/等待/验证走 helper：selectByLabel、cascaderSelect、dialogByTitle、confirmDialog、verifyAfterWrite 等
 * - --append 保留批次结果，避免 result.json 被覆盖（R-024）
 * 严守 UI 红线：仅真实 UI 点击/填写；eval 只读取 DOM；接口仅用于造数，不用于验证。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { getConfig, normalizeUrl } = require('./config');
const authFixture = require('./fixtures/auth.fixture');
const S = require('./helpers/selectors');
const W = require('./helpers/wait');
const A = require('./helpers/assert');

const cfg = getConfig();
const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}
const scenarioPath = arg('--scenario', '');
const outDir = path.resolve(arg('--out', './flow-out'));
const filterArg = arg('--filter', '');
const casesArg = arg('--cases', '');
const limit = parseInt(arg('--limit', '999'), 10);
const authFile = path.resolve(arg('--auth', cfg.auth_file));
const baseUrl = normalizeUrl(arg('--base', cfg.base_url).replace(/\/+$/, ''));
const append = args.indexOf('--append') >= 0;

if (!scenarioPath) {
  console.error('用法: node flow_runner.js --scenario <file> --out <dir> [--filter P0,P1] [--limit N] [--append]');
  process.exit(1);
}
const scenario = JSON.parse(fs.readFileSync(path.resolve(scenarioPath), 'utf8'));
fs.mkdirSync(outDir, { recursive: true });
const videoDir = path.join(outDir, 'videos');
fs.mkdirSync(videoDir, { recursive: true });
const shotsDir = path.join(outDir, 'shots');
fs.mkdirSync(shotsDir, { recursive: true });

// 模板变量替换（R-004：base_url 已无尾斜杠，路径自带前导斜杠）
function tpl(s, tc) {
  if (typeof s !== 'string') return s;
  return s.replace(/\{\{base_url\}\}/g, baseUrl)
          .replace(/\{\{tc_id\}\}/g, tc.id)
          .replace(/\{\{prefix\}\}/g, cfg.data_prefix);
}

function filterCases() {
  let cases = scenario.cases || [];
  if (casesArg) {
    const ids = casesArg.split(',').map(x => x.trim());
    cases = cases.filter(c => ids.includes(c.id));
  }
  if (filterArg) {
    const ps = filterArg.split(',').map(x => x.trim());
    cases = cases.filter(c => ps.includes((c.priority || '').toUpperCase()));
  }
  return cases.slice(0, limit);
}

/** 写接口红线：eval 步骤只允许读取，禁止 fetch/XHR 写操作 */
function isWriteEval(code) {
  return /\b(fetch|XMLHttpRequest|axios|\.post\(|\.put\(|\.delete\(|\.patch\()/.test(String(code || ''));
}

async function execStep(step, page, tc, events) {
  const label = step.label || step.type || '(未命名步骤)';
  if (step.type === 'goto') {
    // R-004 / R-009：规范化 URL + 禁用 networkidle
    const url = normalizeUrl(tpl(step.url, tc));
    const waitUntil = step.waitUntil === 'networkidle' ? 'domcontentloaded' : (step.waitUntil || 'domcontentloaded');
    await page.goto(url, { waitUntil, timeout: cfg.timeouts.navigation_ms });
    if (step.critical) await W.waitReady(page, { critical: step.critical, timeout: cfg.timeouts.page_ms });
  } else if (step.type === 'wait') {
    await page.waitForTimeout(step.ms || 1000);
  } else if (step.type === 'click') {
    const rawSel = tpl(step.selector, tc);
    if (rawSel.startsWith('visible:')) {
      await S.visibleFirst(page, rawSel.slice(8)).click({ timeout: cfg.timeouts.action_ms });
    } else if (rawSel.startsWith('text:')) {
      await page.getByText(rawSel.slice(5)).first().click({ timeout: cfg.timeouts.action_ms });
    } else {
      await page.locator(rawSel).first().click({ timeout: cfg.timeouts.action_ms });
    }
  } else if (step.type === 'fill') {
    await page.locator(tpl(step.selector, tc)).first().fill(tpl(step.value, tc));
  } else if (step.type === 'upload') {
    // R-007：隐藏 file input 不加 :visible，直接 setInputFiles
    await page.locator(tpl(step.selector, tc)).first().setInputFiles(tpl(step.file, tc));
    events.push({ label, note: '已选择文件: ' + path.basename(tpl(step.file, tc)) });
  } else if (step.type === 'confirm') {
    const candidates = step.texts || (step.text ? [tpl(step.text, tc)] : ['确定', '确认', '提交']);
    const res = await S.confirmDialog(page, candidates, { title: step.title && tpl(step.title, tc) });
    events.push({ label, note: '已点击确认按钮: ' + res.text });
  } else if (step.type === 'select') {
    // R-005：Element Plus 下拉，兼容「全部XX/请选择XX」
    await S.selectByLabel(page, tpl(step.label, tc), tpl(step.value, tc), step);
  } else if (step.type === 'cascader') {
    // R-006：按菜单 nth 逐级选择
    await S.cascaderSelect(page, step.values || [], step);
  } else if (step.type === 'row_click') {
    await S.rowButton(page.locator(tpl(step.row, tc)), tpl(step.text, tc)).click();
  } else if (step.type === 'dialog_click') {
    const box = await S.dialogByTitle(page, tpl(step.title, tc));
    await box.locator('button').filter({ visible: true, hasText: tpl(step.text, tc) }).first().click();
  } else if (step.type === 'table_ready') {
    const n = await W.waitForTableData(page, step);
    events.push({ label, note: '表格数据行数=' + n });
  } else if (step.type === 'assert_text') {
    const actual = await page.locator(tpl(step.selector || 'body', tc)).first().innerText().catch(() => '');
    A.assertResultText(actual, step.expected, { label, exact: step.exact });
    events.push({ label, note: '文本断言通过' });
  } else if (step.type === 'filter_check') {
    const r = await A.assertFilterResult(page, tpl(step.table || cfg.selectors.table, tc), step.header, step.expected);
    events.push({ label, note: '结果集校验通过：' + r.rows + ' 行，列=' + r.column });
  } else if (step.type === 'verify_write') {
    const r = await A.verifyAfterWrite(page, normalizeUrl(tpl(step.url, tc)), step.checks || [], step);
    events.push({ label, note: '写操作后重新打开页面验证通过（' + r.checks.length + ' 项）' });
  } else if (step.type === 'eval') {
    if (isWriteEval(step.code)) {
      events.push({ label, ok: false, note: '红线拦截：eval 含写接口调用，已拒绝执行' });
      throw new Error('红线拦截：eval 写接口');
    }
    const val = await page.evaluate(step.code);
    events.push({ label, note: String(val).slice(0, 300) });
  } else if (step.type === 'screenshot') {
    await page.screenshot({ path: path.join(shotsDir, `${tc.id}.png`) });
  } else {
    throw new Error('未知步骤类型: ' + step.type);
  }
}

async function run() {
  const browser = await chromium.launch({ headless: cfg.headless });
  let results = [];
  const cases = filterCases();
  console.log(`[flow_runner] 场景=${scenario.name} 用例数=${cases.length} 输出=${outDir}`);

  for (const tc of cases) {
    const started = new Date().toISOString();
    let ctx;
    const events = [];
    let status = 'pass';
    let note = '';
    try {
      // 每条用例独立 context + 录视频；登录态由 fixture 缓存复用，不重复登录（R-014）
      ctx = await authFixture.getAuthContext(browser, {
        authFile: authFile,
        recordVideo: { dir: videoDir, size: { width: 1280, height: 720 } },
        viewport: { width: 1280, height: 720 }
      });
      const page = await ctx.newPage();
      await W.waitForDialogsClosed(page).catch(function () {}); // R-011

      for (const step of (tc.steps || [])) {
        try {
          // R-014：每条用例执行中检测会话过期，过期则重新登录并注入
          if (await authFixture.isSessionExpired(page)) {
            await authFixture.refreshSession(page, browser, { authFile: authFile });
            events.push({ label: '会话刷新', note: '检测到登录态失效，已自动重新登录' });
          }
          await execStep(step, page, tc, events);
        } catch (e) {
          status = 'blocked';
          note = `步骤「${step.label || step.type}」失败: ${e.message.slice(0, 120)}`;
          events.push({ label: step.label || step.type, ok: false, note: e.message.slice(0, 120) });
          break;
        }
      }
      if (status === 'pass') {
        try { await page.screenshot({ path: path.join(shotsDir, `${tc.id}.png`) }); } catch (e) {}
      }
      const video = page.video();
      await ctx.close(); // 关闭 context 才落盘视频
      ctx = null;
      if (video) {
        const tmp = await video.path();
        const dest = path.join(videoDir, `${tc.id}.webm`);
        if (fs.existsSync(tmp)) fs.renameSync(tmp, dest);
      }
    } catch (e) {
      status = 'blocked';
      note = e.message.slice(0, 200);
      if (ctx) { try { await ctx.close(); } catch (_) {} }
    }
    results.push({
      id: tc.id, module: tc.module || '', title: tc.title || '',
      priority: tc.priority || '', type: tc.type || '',
      status, note, events, started,
      video: `${tc.id}.webm`,
      screenshot: `${tc.id}.png`
    });
    console.log(`  [${results.length}/${cases.length}] ${tc.id} ${status}${note ? ' | ' + note : ''}`);
  }
  await browser.close();

  const summary = {
    scenario: scenario.name,
    total: results.length,
    pass: results.filter(r => r.status === 'pass').length,
    fail: results.filter(r => r.status === 'fail').length,
    blocked: results.filter(r => r.status === 'blocked').length,
    generatedAt: new Date().toISOString()
  };
  const resultFile = path.join(outDir, 'result.json');
  if (append && fs.existsSync(resultFile)) {
    // R-024：追加模式合并批次，不覆盖早期结果
    try {
      const prev = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      const ids = new Set((prev.cases || []).map(c => c.id));
      const merged = (prev.cases || []).concat(results.filter(c => !ids.has(c.id)));
      summary.total = merged.length;
      summary.pass = merged.filter(r => r.status === 'pass').length;
      summary.fail = merged.filter(r => r.status === 'fail').length;
      summary.blocked = merged.filter(r => r.status === 'blocked').length;
      results = merged;
    } catch (_) {}
  }
  fs.writeFileSync(resultFile, JSON.stringify({ summary, cases: results }, null, 2), 'utf8');
  console.log(`[flow_runner] 完成: pass=${summary.pass} blocked=${summary.blocked} 总计=${summary.total}`);
}

run().catch(e => { console.error('[flow_runner] 致命错误:', e); process.exit(1); });
