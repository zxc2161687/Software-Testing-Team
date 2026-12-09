#!/usr/bin/env node
/**
 * Multi-Browser Matrix Runner
 *
 * Run the same Playwright scenario across multiple browsers and generate
 * an aggregated cross-browser comparison report.
 *
 * Usage:
 *   node multi-browser-runner.js <scenario.json>
 *   node multi-browser-runner.js scenarios/login-flow.json --browsers chromium firefox webkit
 *   node multi-browser-runner.js scenarios/login-flow.json --browser-list "chromium,firefox"
 */

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const VALID_BROWSERS = ['chromium', 'firefox', 'webkit'];
const BROWSER_ICONS = { chromium: '🟢', firefox: '🔶', webkit: '🔵' };
const BROWSER_NAMES = { chromium: 'Chrome', firefox: 'Firefox', webkit: 'Safari/WebKit' };

// ============================================================
// Parse CLI args
// ============================================================
function parseArgs(argv) {
  const scenarioPath = argv.find(a => !a.startsWith('--'));
  const params = {};
  const flags = {
    browsers: null,
    headed: false,
    timeout: 15000,
    verbose: false,
    parallel: false,
    output: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--headed') flags.headed = true;
    else if (arg === '--verbose' || arg === '-v') flags.verbose = true;
    else if (arg === '--timeout') flags.timeout = parseInt(argv[++i], 10);
    else if (arg === '--output') flags.output = argv[++i];
    else if (arg === '--parallel' || arg === '-p') flags.parallel = true;
    else if (arg === '--browser' || arg === '--browsers') {
      const raw = argv[++i];
      flags.browsers = raw.split(',').map(s => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--browser=')) {
      flags.browsers = arg.slice(10).split(',').map(s => s.trim()).filter(Boolean);
    } else if (arg === '--param') {
      const [k, v] = argv[++i].split('=');
      params[k.trim()] = (v || '').trim();
    } else if (arg.startsWith('--param=')) {
      const [k, v] = arg.slice(8).split('=');
      params[k.trim()] = (v || '').trim();
    }
  }

  if (!scenarioPath || argv.includes('--help') || argv.includes('-h')) {
    printUsage();
    process.exit(scenarioPath ? 0 : 1);
  }
  return { scenarioPath, params, flags };
}

function printUsage() {
  console.log(`
Multi-Browser Matrix Runner
═══════════════════════════

Run a workflow scenario across Chromium, Firefox, and WebKit,
then generate a cross-browser comparison report.

Usage:
  node multi-browser-runner.js <scenario.json> [options]

Options:
  --browsers <list>     Comma-separated browsers: chromium,firefox,webkit (default: all 3)
  --headed              Show browser windows
  --timeout <ms>        Step timeout (default: 15000)
  --parallel, -p        Run browsers concurrently (faster but harder to debug)
  --output <dir>        Custom output directory
  --verbose, -v         Detailed per-step logs
  --param key=value     Pass scenario variables (repeatable)

Example:
  node multi-browser-runner.js scenarios/login-flow.json
  node multi-browser-runner.js scenarios/crud-operations.json ^
    --browsers chromium,firefox ^
    --param username=qa@test.com ^
    --param password=Test@123
`);
}

// ============================================================
// Discover scenario (may define browsers internally)
// ============================================================
function loadScenarioBrowsers(scenarioPath, cliBrowsers) {
  const scenarioPathResolved = path.resolve(scenarioPath);
  if (!fs.existsSync(scenarioPathResolved)) {
    console.error(`Scenario not found: ${scenarioPathResolved}`);
    process.exit(1);
  }
  const scenario = JSON.parse(fs.readFileSync(scenarioPathResolved, 'utf8'));

  // Merge CLI browsers with scenario.matrix.browsers (CLI wins)
  const browsers = cliBrowsers
    || scenario.matrix?.browsers
    || VALID_BROWSERS.slice();

  // Validate
  for (const b of browsers) {
    if (!VALID_BROWSERS.includes(b)) {
      console.error(`Unknown browser: ${b}. Valid: ${VALID_BROWSERS.join(', ')}`);
      process.exit(1);
    }
  }
  return { scenario, browsers };
}

// ============================================================
// Single-browser run (spawn workflow-runner as subprocess)
// ============================================================
function runOneBrowser(scenarioPath, browser, flags, params, runnerScript, outputDir) {
  return new Promise((resolve, reject) => {
    const args = [runnerScript, scenarioPath, '--browser', browser];
    if (flags.headed) args.push('--headed');
    if (flags.timeout) args.push('--timeout', String(flags.timeout));
    if (flags.verbose) args.push('--verbose');
    args.push('--output', outputDir);
    for (const [k, v] of Object.entries(params)) args.push('--param', `${k}=${v}`);

    console.log(`\n${'='.repeat(60)}`);
    console.log(`🌐 Running on ${browser.toUpperCase()}`);
    console.log(`${'='.repeat(60)}`);

    const child = spawn('node', args, {
      stdio: ['pipe', 'inherit', 'inherit'],
      shell: process.platform === 'win32',
    });

    child.on('error', reject);
    child.on('close', code => {
      const reportPath = path.resolve(outputDir, 'report.json');
      let summary = null;
      if (fs.existsSync(reportPath)) {
        try {
          const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
          summary = report.summary;
        } catch (_) { /* ignore */ }
      }
      resolve({ browser, code: code ?? 0, summary, outputDir });
    });
  });
}

// ============================================================
// Aggregate results + generate cross-browser report
// ============================================================
function generateMatrixReport(results, scenario, matrixDir, totalDuration) {
  const browserIcons = BROWSER_ICONS;
  const browserNames = BROWSER_NAMES;

  // Overall stats
  const allPassed = results.every(r => r.code === 0 && r.summary?.failed_steps === 0);
  const totalSteps = results[0]?.summary?.total_steps || 0;

  // Cross-browser step matrix
  // We need to read individual report.json for detailed step results
  const perBrowserData = {};
  for (const r of results) {
    const reportPath = path.resolve(r.outputDir, 'report.json');
    if (fs.existsSync(reportPath)) {
      try {
        const data = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
        perBrowserData[r.browser] = data;
      } catch (_) { /* ignore */ }
    }
  }

  // Build step-level comparison
  const stepCompare = [];
  const firstBrowser = results[0]?.browser;
  if (perBrowserData[firstBrowser]) {
    const firstResults = perBrowserData[firstBrowser].results;
    for (let i = 0; i < firstResults.length; i++) {
      const step = firstResults[i];
      const row = {
        index: step.index,
        label: step.label,
        type: step.type,
        byBrowser: {},
      };
      for (const r of results) {
        const br = perBrowserData[r.browser];
        const s = br?.results?.[i];
        if (s) {
          const pass = s.ok && s.assertions.failed === 0;
          row.byBrowser[r.browser] = {
            pass,
            asserts: `${s.assertions.passed}/${s.assertions.passed + s.assertions.failed}`,
            error: s.error,
            note: s.note,
          };
        } else {
          row.byBrowser[r.browser] = { pass: null, asserts: '—', error: 'Step missing', note: null };
        }
      }
      stepCompare.push(row);
    }
  }

  // Find regressions — steps that pass on at least one but fail on another
  const regressions = stepCompare.filter(row => {
    const passVals = Object.values(row.byBrowser).map(b => b.pass);
    return passVals.includes(true) && passVals.includes(false);
  });

  console.log(`\n${'='.repeat(60)}`);
  console.log(`📊 Cross-Browser Summary`);
  console.log(`${'='.repeat(60)}`);

  for (const r of results) {
    const icon = browserIcons[r.browser] || '❓';
    const name = browserNames[r.browser] || r.browser;
    const s = r.summary;
    if (s) {
      console.log(`  ${icon} ${name.padEnd(14)} ${s.success_steps}/${s.total_steps} steps passed · ${s.passed_assertions}/${s.total_assertions} asserts · ${s.duration_ms}ms`);
    } else {
      console.log(`  ${icon} ${name.padEnd(14)} ❌ Run failed (exit ${r.code})`);
    }
  }

  if (regressions.length > 0) {
    console.log(`\n  ⚠️  ${regressions.length} cross-browser regression(s) found:`);
    for (const row of regressions) {
      const failing = results.filter(r => row.byBrowser[r.browser]?.pass === false);
      console.log(`     Step ${row.index} "${row.label}": fails on ${failing.map(f => browserNames[f.browser]).join(', ')}`);
    }
  } else {
    console.log(`\n  ✅ No cross-browser regressions detected`);
  }

  // Write JSON summary
  const matrixSummary = {
    scenario: scenario.name,
    timestamp: new Date().toISOString(),
    total_duration_ms: totalDuration,
    overall_passed: allPassed,
    browsers: results.map(r => ({
      name: r.browser,
      displayName: browserNames[r.browser],
      icon: browserIcons[r.browser],
      exitCode: r.code,
      summary: r.summary,
      regressions: regressions.length > 0
        ? regressions.filter(row => row.byBrowser[r.browser]?.pass === false).map(row => ({ index: row.index, label: row.label }))
        : [],
    })),
    cross_browser_regressions: regressions.map(row => ({
      index: row.index,
      label: row.label,
      byBrowser: Object.fromEntries(
        Object.entries(row.byBrowser).map(([k, v]) => [k, v.pass])
      ),
    })),
    step_comparison: stepCompare.map(row => ({
      index: row.index,
      label: row.label,
      type: row.type,
      byBrowser: Object.fromEntries(
        Object.entries(row.byBrowser).map(([k, v]) => [k, { pass: v.pass, asserts: v.asserts }])
      ),
    })),
  };

  fs.writeFileSync(
    path.resolve(matrixDir, 'matrix-summary.json'),
    JSON.stringify(matrixSummary, null, 2),
    'utf8'
  );

  // Write HTML matrix report
  const htmlPath = path.resolve(matrixDir, 'matrix-report.html');
  fs.writeFileSync(htmlPath, buildMatrixHtmlReport(matrixSummary, results, scenario), 'utf8');

  console.log(`\n📊 Matrix report: ${path.relative(matrixDir, htmlPath)}`);
  console.log(`📊 Matrix JSON:  ${path.relative(matrixDir, 'matrix-summary.json')}`);

  // Exit code: 0 if all passed, 1 otherwise
  if (!allPassed) process.exitCode = 1;
}

function buildMatrixHtmlReport(summary, results, scenario) {
  const allPass = summary.overall_passed;
  const browserPassCount = summary.browsers.filter(b => b.summary?.failed_steps === 0).length;
  const pct = Math.round((browserPassCount / summary.browsers.length) * 100);
  const durationSec = (summary.total_duration_ms / 1000).toFixed(1);
  const regressionCount = summary.cross_browser_regressions.length;

  function ringSvg(percent, size = 130, stroke = 12, color = '#1a7f37') {
    const r = (size - stroke) / 2;
    const c = 2 * Math.PI * r;
    const offset = c - (percent / 100) * c;
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">
      <circle cx="${size/2}" cy="${size/2}" r="${r}" fill="none" stroke="#eaeef2" stroke-width="${stroke}"/>
      <circle cx="${size/2}" cy="${size/2}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}"
        stroke-dasharray="${c}" stroke-dashoffset="${offset}" stroke-linecap="round"
        transform="rotate(-90 ${size/2} ${size/2})"/>
      <text x="50%" y="48%" text-anchor="middle" font-size="${size * 0.22}" font-weight="700" fill="${color}">${percent}%</text>
      <text x="50%" y="66%" text-anchor="middle" font-size="${size * 0.095}" fill="#656d76">浏览器通过率</text>
    </svg>`;
  }

  function stepTypeZh(t) {
    const map = { goto: '页面跳转', click: '点击操作', fill: '填写输入', type: '模拟打字',
      press: '按键操作', select: '下拉选择', hover: '鼠标悬停', scroll: '页面滚动',
      wait: '条件等待', screenshot: '屏幕截图', eval: '脚本执行', extract: '数据提取',
      export: '数据导出', session: '会话管理', 'assert-only': '仅验证', log: '日志输出', loop: '循环操作' };
    return map[t] || t;
  }

  // ===== 浏览器卡片 =====
  const browserCards = summary.browsers.map(b => {
    const ok = b.summary?.failed_steps === 0;
    const bPct = b.summary && b.summary.total_steps > 0
      ? Math.round((b.summary.success_steps / b.summary.total_steps) * 100) : 0;
    const durSec = b.summary ? (b.summary.duration_ms / 1000).toFixed(1) : '—';
    const bResult = results.find(r => r.browser === b.name);
    return `
    <div class="b-card ${ok ? 'pass' : 'fail'}">
      <div class="b-top">
        <div class="b-icon">${b.icon}</div>
        <div>
          <div class="b-name">${escapeHtml(b.displayName)}</div>
          <div class="b-tag ${ok ? 'tag-pass' : 'tag-fail'}">${ok ? '全部通过' : `${b.summary?.failed_steps || 0} 项异常`}</div>
        </div>
      </div>
      ${b.summary ? `
      <div class="b-progress-bg"><div class="b-progress" style="width:${bPct}%"></div></div>
      <div class="b-stats">
        <div class="b-stat-item"><b>${b.summary.success_steps}</b><span class="sep">/</span><span>${b.summary.total_steps}</span><span class="b-stat-label">步骤</span></div>
        <div class="b-stat-item"><b>${b.passed_assertions}</b><span class="sep">/</span><span>${b.summary.total_assertions}</span><span class="b-stat-label">验证点</span></div>
        <div class="b-stat-item"><b>${durSec}</b><span class="b-stat-label">秒</span></div>
      </div>
      ${bResult ? `<a class="b-report-link" href="${path.basename(bResult.outputDir)}/report.html" target="_blank">📄 查看详细报告</a>` : ''}
      ` : `<div class="b-fail-text">❌ 浏览器运行失败</div>`}
    </div>`;
  }).join('');

  // ===== 回归列表 =====
  const regressionHtml = regressionCount > 0
    ? `
    <div class="regression-box">
      <h3>⚠️ 跨浏览器兼容性风险（${regressionCount} 项）</h3>
      <div class="regression-table">
        <div class="reg-header"><span>#</span><span>步骤名称</span>${summary.browsers.map(b => `<span>${b.icon} ${escapeHtml(b.displayName)}</span>`).join('')}</div>
        ${summary.cross_browser_regressions.map(r => `
          <div class="reg-row">
            <span class="reg-idx">${r.index}</span>
            <span class="reg-label">${escapeHtml(r.label)}</span>
            ${summary.browsers.map(b => {
              const pass = r.byBrowser[b.name];
              return `<span class="reg-cell ${pass === true ? 'ok' : pass === false ? 'bad' : 'na'}">${pass === true ? '✅' : pass === false ? '❌' : '—'}</span>`;
            }).join('')}
          </div>
        `).join('')}
      </div>
    </div>`
    : `<div class="regression-box clean"><h3>✅ 跨浏览器兼容性良好（无风险）</h3><p>所有浏览器表现一致，未发现跨浏览器差异。</p></div>`;

  // ===== 步骤对比表 =====
  const stepRows = summary.step_comparison.map(step => {
    const passes = Object.values(step.byBrowser).map(b => b.pass);
    const isRegression = passes.includes(true) && passes.includes(false);
    const rowClass = isRegression ? 'row-regression' : (passes.every(p => p === true) ? 'row-all-pass' : 'row-some-fail');
    const cells = summary.browsers.map(b => {
      const info = step.byBrowser[b.name];
      if (!info) return `<td class="bc-na">—</td>`;
      if (info.pass === true) return `<td class="bc-pass">✅ ${info.asserts}</td>`;
      if (info.pass === false) return `<td class="bc-fail">❌</td>`;
      return `<td class="bc-na">—</td>`;
    }).join('');
    return `<tr class="${rowClass}">
      <td class="step-idx">${step.index + 1}</td>
      <td class="step-label">${isRegression ? '⚠️ ' : ''}${escapeHtml(step.label)}</td>
      <td class="step-type">${stepTypeZh(step.type)}</td>
      ${cells}
    </tr>`;
  }).join('\n');

  const reportTime = new Date(summary.timestamp).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
  const summaryText = regressionCount === 0
    ? `本次跨浏览器矩阵测试覆盖了 <b>${summary.browsers.length}</b> 个主流浏览器，共执行 <b>${summary.step_comparison.length}</b> 个测试步骤，整体通过率 <b>${pct}%</b>。所有浏览器行为一致，未发现兼容性问题。`
    : `本次跨浏览器矩阵测试发现 <b style="color:#bf8700">${regressionCount}</b> 个兼容性风险点，集中在 ${summary.browsers.filter(b => b.summary?.failed_steps !== 0).length} 个浏览器上。请重点关注下方风险列表。`;

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>跨浏览器兼容性测试报告 — ${escapeHtml(summary.scenario)}</title>
<style>
* { box-sizing: border-box; }
body { font-family: -apple-system, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', sans-serif; margin: 0; background: linear-gradient(135deg, #f6f8fa 0%, #eef2f7 100%); color: #24292f; min-height: 100vh; }
.container { max-width: 1400px; margin: 0 auto; padding: 32px 24px; }

.banner { text-align: center; font-size: 26px; font-weight: 700; padding: 24px; border-radius: 16px; margin-bottom: 28px; box-shadow: 0 4px 12px rgba(0,0,0,0.08); }
.banner.pass { background: linear-gradient(135deg, #dafbe1 0%, #aceebb 100%); color: #1a7f37; }
.banner.fail { background: linear-gradient(135deg, #ffebe9 0%, #ffcecb 100%); color: #cf222e; }
.banner .sub { font-size: 14px; font-weight: 400; opacity: 0.8; margin-top: 6px; }
.banner .emoji { font-size: 40px; margin-right: 10px; vertical-align: middle; }

.header { background: white; border-radius: 16px; padding: 20px 28px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); margin-bottom: 20px; }
.header h1 { margin: 0 0 8px 0; font-size: 20px; font-weight: 700; }
.header .meta-row { display: flex; flex-wrap: wrap; gap: 20px; font-size: 13px; color: #656d76; }

.kpi-row { display: grid; grid-template-columns: 1fr 2fr; gap: 20px; margin-bottom: 20px; }
.kpi-main { background: white; border-radius: 16px; padding: 24px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); display: flex; align-items: center; gap: 20px; }
.kpi-main h3 { margin: 0 0 4px 0; font-size: 14px; color: #656d76; font-weight: 500; }
.kpi-main .big { font-size: 36px; font-weight: 700; color: ${allPass ? '#1a7f37' : '#cf222e'}; line-height: 1; }
.kpi-main .desc { font-size: 13px; color: #656d76; margin-top: 8px; }

.browser-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; }
.b-card { background: white; border-radius: 16px; padding: 20px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); border-top: 4px solid; }
.b-card.pass { border-top-color: #1a7f37; }
.b-card.fail { border-top-color: #cf222e; }
.b-top { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
.b-icon { font-size: 36px; }
.b-name { font-weight: 700; font-size: 16px; }
.b-tag { display: inline-block; font-size: 11px; padding: 2px 8px; border-radius: 10px; margin-top: 2px; }
.tag-pass { background: #dafbe1; color: #1a7f37; }
.tag-fail { background: #ffebe9; color: #cf222e; }
.b-progress-bg { height: 6px; background: #eaeef2; border-radius: 3px; margin-bottom: 12px; overflow: hidden; }
.b-progress { height: 100%; background: #1a7f37; border-radius: 3px; transition: width 0.6s; }
.b-stats { display: flex; gap: 12px; margin-bottom: 12px; }
.b-stat-item { display: flex; flex-direction: column; flex: 1; text-align: center; }
.b-stat-item b { font-size: 18px; font-weight: 700; color: #24292f; }
.b-stat-item .sep { color: #c5cdd5; font-size: 12px; margin: 0 2px; }
.b-stat-label { font-size: 11px; color: #8b949e; margin-top: 2px; }
.b-report-link { display: block; text-align: center; font-size: 12px; color: #0969da; padding: 6px; background: #f6f8fa; border-radius: 8px; text-decoration: none; }
.b-report-link:hover { background: #eaeef2; text-decoration: none; }
.b-fail-text { color: #cf222e; font-size: 13px; text-align: center; padding: 12px; }

.summary-box { background: white; border-radius: 16px; padding: 20px 24px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); margin-bottom: 20px; }
.summary-box h3 { margin: 0 0 12px 0; font-size: 15px; font-weight: 600; }
.summary-box p { margin: 0; font-size: 14px; color: #3d4750; line-height: 1.8; }

.regression-box { background: white; border-radius: 16px; padding: 20px 24px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); margin-bottom: 20px; }
.regression-box h3 { margin: 0 0 16px 0; font-size: 15px; font-weight: 600; color: #bf8700; }
.regression-box.clean h3 { color: #1a7f37; }
.regression-box p { margin: 0; font-size: 14px; color: #656d76; }
.regression-table { background: #fffbea; border-radius: 10px; padding: 8px; overflow-x: auto; }
.reg-header { display: grid; grid-template-columns: 50px minmax(180px, 1fr) repeat(${Math.max(summary.browsers.length, 1)}, 90px); font-weight: 600; font-size: 12px; color: #656d76; padding: 6px 8px; border-bottom: 1px solid #f0d860; text-align: center; }
.reg-header span { text-align: center; }
.reg-header span:nth-child(2) { text-align: left; }
.reg-row { display: grid; grid-template-columns: 50px minmax(180px, 1fr) repeat(${Math.max(summary.browsers.length, 1)}, 90px); font-size: 13px; padding: 8px; border-bottom: 1px solid #fde68a; align-items: center; }
.reg-row:last-child { border-bottom: none; }
.reg-idx { color: #8b949e; font-family: 'SF Mono', Consolas, monospace; text-align: center; }
.reg-label { color: #24292f; padding: 0 8px; }
.reg-cell { text-align: center; font-weight: 600; }
.reg-cell.ok { color: #1a7f37; }
.reg-cell.bad { color: #cf222e; }
.reg-cell.na { color: #c5cdd5; }

.detail-box { background: white; border-radius: 16px; padding: 20px 24px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); margin-bottom: 20px; overflow-x: auto; }
.detail-box h3 { margin: 0 0 16px 0; font-size: 15px; font-weight: 600; }
table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; }
thead th { background: #f6f8fa; font-weight: 600; text-align: center; padding: 12px 8px; color: #57606a; border-bottom: 2px solid #eaeef2; font-size: 12px; min-width: 80px; white-space: nowrap; }
thead th:nth-child(2) { text-align: left; min-width: 200px; }
thead th:nth-child(3) { min-width: 100px; }
tbody tr { transition: background 0.15s; }
tbody tr:hover { background: #f6f8fa; }
tbody tr.row-all-pass td { border-bottom: 1px solid #eaeef2; padding: 10px 8px; text-align: center; }
tbody tr.row-some-fail td { background: #fffbfb; border-bottom: 1px solid #ffebe9; padding: 10px 8px; text-align: center; }
tbody tr.row-regression td { background: #fffbea; border-bottom: 1px solid #fde68a; padding: 10px 8px; text-align: center; font-weight: 500; }
.step-idx { color: #8b949e; font-family: 'SF Mono', Consolas, monospace; width: 50px; text-align: center !important; }
.step-label { text-align: left !important; font-weight: 500; padding-left: 10px !important; }
.step-type { text-align: left !important; color: #656d76; font-size: 12px; width: 100px; padding-left: 10px !important; }
.bc-pass { color: #1a7f37; font-weight: 600; }
.bc-fail { color: #cf222e; font-weight: 600; background: #ffebe9; }
.bc-na { color: #c5cdd5; }

.footer { background: white; border-radius: 12px; padding: 14px 20px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); text-align: center; font-size: 12px; color: #8b949e; }
.footer .sep { margin: 0 10px; color: #d0d7de; }

@media (max-width: 900px) {
  .kpi-row { grid-template-columns: 1fr; }
  .banner { font-size: 20px; padding: 18px; }
  .container { padding: 16px; }
}
</style></head><body><div class="container">

<div class="banner ${allPass ? 'pass' : 'fail'}">
  <span class="emoji">${allPass ? '🎉' : '⚠️'}</span>
  ${allPass ? '跨浏览器兼容性全部通过' : `发现 ${regressionCount} 项兼容性风险，${summary.browsers.filter(b => b.summary?.failed_steps !== 0).length} 个浏览器有异常`}
  <div class="sub">${escapeHtml(summary.scenario)} · ${summary.browsers.length} 个浏览器 · 总耗时 ${durationSec} 秒</div>
</div>

<div class="header">
  <h1>🌐 跨浏览器兼容性测试报告</h1>
  <div class="meta-row">
    <span>📅 报告时间：${reportTime}</span>
    <span>🔧 测试框架：Playwright</span>
    <span>📂 报告版本：v1.0</span>
  </div>
</div>

<div class="kpi-row">
  <div class="kpi-main">
    ${ringSvg(pct, 130, 12, allPass ? '#1a7f37' : '#cf222e')}
    <div>
      <h3>浏览器整体通过率</h3>
      <div><span class="big" style="color:${allPass ? '#1a7f37' : '#cf222e'}">${pct}%</span></div>
      <div class="desc">${browserPassCount}/${summary.browsers.length} 个浏览器全部通过 · ${regressionCount} 个兼容性风险点</div>
    </div>
  </div>
  <div class="browser-grid">${browserCards}</div>
</div>

<div class="summary-box">
  <h3>📝 测试摘要</h3>
  <p>${summaryText}</p>
</div>

${regressionHtml}

<div class="detail-box">
  <h3>📋 步骤逐浏览器对比（${summary.step_comparison.length} 个步骤）</h3>
  <table>
  <thead><tr>
    <th>#</th><th>步骤名称</th><th>类型</th>
    ${summary.browsers.map(b => `<th>${b.icon} ${escapeHtml(b.displayName)}</th>`).join('')}
  </tr></thead>
  <tbody>${stepRows}</tbody>
  </table>
</div>

<div class="footer">
  本报告由 Playwright 自动化测试框架自动生成 <span class="sep">·</span> 数据时间：${reportTime}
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
  const { scenario, browsers } = loadScenarioBrowsers(scenarioPath, flags.browsers);

  const runnerScript = path.resolve(__dirname, 'workflow-runner.js');
  if (!fs.existsSync(runnerScript)) {
    console.error(`workflow-runner.js not found at ${runnerScript}`);
    process.exit(1);
  }

  // Output: matrix directory with per-browser subdirs
  const runId = scenario.slug || scenario.name?.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'scenario';
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const matrixDir = flags.output
    ? path.resolve(flags.output)
    : path.resolve(process.cwd(), 'workflow-output', `${runId}-matrix-${ts}`);
  fs.mkdirSync(matrixDir, { recursive: true });

  console.log(`\n🧪 Multi-Browser Matrix Runner`);
  console.log(`📋 Scenario: ${scenario.name}`);
  console.log(`🌐 Browsers: ${browsers.join(', ')}`);
  console.log(`📁 Output:   ${matrixDir}`);
  console.log(`⚡ Parallel:  ${flags.parallel ? 'yes' : 'no'}`);

  // Run
  let results;
  if (flags.parallel) {
    results = await Promise.all(
      browsers.map(b => {
        const browserOutput = path.resolve(matrixDir, b);
        return runOneBrowser(path.resolve(scenarioPath), b, flags, params, runnerScript, browserOutput);
      })
    );
  } else {
    results = [];
    for (const b of browsers) {
      const browserOutput = path.resolve(matrixDir, b);
      const result = await runOneBrowser(path.resolve(scenarioPath), b, flags, params, runnerScript, browserOutput);
      results.push(result);
    }
  }

  // Aggregate
  const totalDuration = Date.now() - start;
  generateMatrixReport(results, scenario, matrixDir, totalDuration);
}

main().catch(err => {
  console.error('💥 Fatal:', err);
  process.exit(1);
});
