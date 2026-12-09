#!/usr/bin/env node
/**
 * [DEPRECATED V2.3 — 请勿使用]
 * 旧格式历史转换器，已被 testcase-generator/scripts/cases_to_scenarios.py 取代。
 * 保留仅为历史追溯，不再维护。
 *
 * Test Case -> Scenario Converter
 *
 * Converts structured test cases (JSON / CSV / XLSX) into scenario JSON files
 * that workflow-runner.js can execute directly. Optionally runs them immediately.
 *
 * Usage:
 *   node testcase-to-scenario.js <cases.json|csv|xlsx> -o ./generated
 *   node testcase-to-scenario.js cases.xlsx -o ./generated --run
 *   node testcase-to-scenario.js cases.csv -o ./generated --run --browser chromium --param baseUrl=https://staging.example.com
 *
 * Test case formats: see references/testcase-format.md
 */

const path = require('path');
const fs = require('fs');

// ============================================================
// CLI parsing
// ============================================================
function parseArgs(argv) {
  const opts = {
    casesPath: null,
    outputDir: null,
    run: false,
    browser: 'chromium',
    timeout: null,
    headed: false,
    verbose: false,
    params: [],
    skipEmpty: true,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--run') opts.run = true;
    else if (arg === '--headed') opts.headed = true;
    else if (arg === '--verbose' || arg === '-v') opts.verbose = true;
    else if (arg === '--browser') opts.browser = argv[++i];
    else if (arg === '--timeout') opts.timeout = parseInt(argv[++i], 10);
    else if (arg === '--output' || arg === '-o') opts.outputDir = argv[++i];
    else if (arg === '--param') {
      const raw = argv[++i] || '';
      const eq = raw.indexOf('=');
      if (eq > 0) opts.params.push({ key: raw.slice(0, eq).trim(), value: raw.slice(eq + 1).trim() });
    } else if (arg.startsWith('--param=')) {
      const raw = arg.slice(8);
      const eq = raw.indexOf('=');
      if (eq > 0) opts.params.push({ key: raw.slice(0, eq).trim(), value: raw.slice(eq + 1).trim() });
    } else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (!arg.startsWith('--') && !opts.casesPath) {
      opts.casesPath = arg;
    }
  }
  return opts;
}

function printHelp() {
  console.log(`
Test Case -> Scenario Converter
═══════════════════════════════

Usage:
  node testcase-to-scenario.js <cases.json|csv|xlsx> [options]

Options:
  -o, --output <dir>     Output directory for generated scenarios (required)
      --run              Execute all generated scenarios with workflow-runner.js
      --browser <type>   chromium | firefox | webkit (default: chromium)
      --timeout <ms>     Step timeout passed to runner
      --param key=value  Variable override, repeatable (e.g. baseUrl=...)
      --headed           Show browser window
  -v, --verbose          Detailed logs
  -h, --help             Show this help

Supported input formats:
  .json  Structured cases file (recommended) — see references/testcase-format.md
  .csv   Spreadsheet export with header row; Excel is supported via CSV export
  .xlsx  Excel workbook — requires 'xlsx' package (npm install xlsx)

Example:
  node testcase-to-scenario.js cases.xlsx -o ./generated --run \\
    --param baseUrl=https://staging.example.com
`);
}

// ============================================================
// Input readers
// ============================================================
function readCasesFile(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) throw new Error(`Cases file not found: ${resolved}`);
  const ext = path.extname(resolved).toLowerCase();
  if (ext === '.json') return readJsonCases(resolved);
  if (ext === '.csv') return readCsvCases(resolved);
  if (ext === '.xlsx' || ext === '.xls') return readXlsxCases(resolved);
  throw new Error(`Unsupported format: ${ext}. Use .json, .csv or .xlsx`);
}

function readJsonCases(filePath) {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  let cases;
  if (Array.isArray(raw)) cases = raw;
  else if (Array.isArray(raw.cases)) cases = raw.cases;
  else if (Array.isArray(raw.testCases)) cases = raw.testCases;
  else throw new Error('JSON cases must be an array or an object with "cases" array');

  // Top-level baseUrl applies to every case unless the case overrides it.
  const fileBaseUrl = !Array.isArray(raw) ? (raw.baseUrl || null) : null;

  return cases.map((c, i) => ({
    id: c.id || c.caseId || c.idCase || `TC${String(i + 1).padStart(3, '0')}`,
    name: c.name || c.title || c.caseName || `Case ${i + 1}`,
    description: c.description || '',
    storageState: c.storageState || null,
    baseUrl: c.baseUrl || fileBaseUrl || null,
    vars: c.vars || c.params || {},
    steps: Array.isArray(c.steps) ? c.steps : [],
  }));
}

// Minimal RFC4180 CSV parser: handles quoted fields, commas, escaped quotes, CRLF.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ',') { row.push(field); field = ''; }
      else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else if (ch === '\r') { /* skip */ }
      else field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

const COLUMN_ALIASES = {
  id: ['id', 'caseid', 'case_id', '用例id', '用例编号', '用例id号', '编号'],
  name: ['name', 'casename', 'case_name', 'title', '用例名称', '用例名', '标题', '名称'],
  description: ['description', 'desc', '描述', '说明', '用例描述'],
  stepNo: ['stepno', 'step', 'step_no', '序号', '步骤序号', '步骤号', '步骤编号'],
  action: ['action', 'operation', '操作', '操作类型', '动作', '步骤'],
  locator: ['locator', 'selector', 'target', '定位', '定位方式', '元素定位', '选择器'],
  value: ['value', 'input', '输入值', '填写内容', '值', '数据'],
  option: ['option', '选项', '下拉选项'],
  condition: ['condition', '等待条件', '条件'],
  assertionType: ['assertiontype', 'assert_type', '断言类型', '断言', '验证类型'],
  assertionTarget: ['assertiontarget', 'assert_target', '断言目标', '断言元素', '验证对象'],
  assertionExpected: ['assertionexpected', 'assert_expected', '预期结果', '预期值', '期望结果', '断言预期', '预期'],
  url: ['url', '网址', '地址', '链接'],
  key: ['key', '按键', '键'],
  direction: ['direction', '方向'],
  pixels: ['pixels', '像素'],
  name_: ['screenshotname', '截图名称', '截图名'],
  timeout: ['timeout', '超时'],
};

function normalizeHeader(header) {
  const h = String(header).trim().toLowerCase().replace(/[\s_\-]/g, '');
  for (const [canonical, aliases] of Object.entries(COLUMN_ALIASES)) {
    if (aliases.some(a => a.replace(/[\s_\-]/g, '') === h)) return canonical;
  }
  return h;
}

function readCsvCases(filePath) {
  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('CSV must contain a header row and at least one data row');
  const headers = rows[0].map(normalizeHeader);
  const records = rows.slice(1).map(r => {
    const o = {};
    headers.forEach((h, i) => { if (h) o[h] = (r[i] || '').trim(); });
    return o;
  });
  return groupRowsIntoCases(records);
}

function readXlsxCases(filePath) {
  let xlsx;
  try { xlsx = require('xlsx'); }
  catch {
    throw new Error("XLSX support requires the 'xlsx' package. Run: npm install xlsx  (or export the workbook to CSV and use that instead)");
  }
  const wb = xlsx.readFile(filePath);
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
  if (rows.length < 2) throw new Error('XLSX first sheet must contain a header row and at least one data row');
  const headers = rows[0].map(normalizeHeader);
  const records = rows.slice(1).map(r => {
    const o = {};
    headers.forEach((h, i) => { if (h) o[h] = String(r[i] ?? '').trim(); });
    return o;
  });
  return groupRowsIntoCases(records);
}

function groupRowsIntoCases(records) {
  const cases = [];
  const byId = new Map();
  let seq = 0;
  for (const r of records) {
    const id = r.id || `TC${String(++seq).padStart(3, '0')}`;
    if (!byId.has(id)) {
      const c = {
        id,
        name: r.name || id,
        description: r.description || '',
        storageState: null,
        vars: {},
        steps: [],
        _sort: [],
      };
      byId.set(id, c);
      cases.push(c);
    }
    const c = byId.get(id);
    if (r.name && c.name === id) c.name = r.name;
    if (r.description && !c.description) c.description = r.description;
    const stepNo = parseInt(r.stepNo, 10);
    c._sort.push(Number.isNaN(stepNo) ? c.steps.length + 1 : stepNo);
    c.steps.push(r);
  }
  for (const c of cases) {
    const order = c.steps.map((_, i) => ({ i, k: c._sort[i] })).sort((a, b) => a.k - b.k).map(x => x.i);
    c.steps = order.map(i => c.steps[i]);
    delete c._sort;
  }
  return cases;
}

// ============================================================
// Action / assertion mapping
// ============================================================
const ACTION_ALIASES = {
  goto: 'goto', open: 'goto', navigate: 'goto', visit: 'goto', '打开': 'goto', '访问': 'goto', '跳转': 'goto', '导航': 'goto',
  click: 'click', tap: 'click', '点击': 'click', '单击': 'click',
  doubleclick: 'click', '双击': 'click',
  fill: 'fill', input: 'fill', '填写': 'fill', '输入': 'fill', '填入': 'fill', '清空并输入': 'fill',
  type: 'type', '逐字输入': 'type', '模拟输入': 'type',
  press: 'press', '按键': 'press', '按下': 'press',
  select: 'select', dropdown: 'select', '选择': 'select', '下拉': 'select',
  hover: 'hover', '悬停': 'hover', '鼠标悬停': 'hover',
  scroll: 'scroll', '滚动': 'scroll',
  wait: 'wait', '等待': 'wait',
  screenshot: 'screenshot', shot: 'screenshot', '截图': 'screenshot',
  eval: 'eval', '执行脚本': 'eval',
  extract: 'extract', '提取': 'extract',
  export: 'export', '导出': 'export',
  session: 'session', '会话': 'session',
  assert: 'assert-only', verify: 'assert-only', check: 'assert-only', '断言': 'assert-only', '验证': 'assert-only', '检查': 'assert-only', '确认': 'assert-only',
};

const ASSERTION_ALIASES = {
  visible: 'visible', shown: 'visible', display: 'visible', '可见': 'visible', '显示': 'visible', '存在': 'visible',
  hidden: 'hidden', invisible: 'hidden', '隐藏': 'hidden', '不可见': 'hidden',
  text: 'text', containstext: 'text', '文本': 'text', '包含文本': 'text', '文本包含': 'text',
  url: 'url', currenturl: 'url', '网址': 'url', '地址': 'url',
  title: 'title', pagetitle: 'title', '标题': 'title',
  count: 'count', '数量': 'count', '个数': 'count',
  value: 'value', inputvalue: 'value', '值': 'value', '输入值': 'value',
  extracted: 'extracted', '提取值': 'extracted',
};

function normKey(s) {
  return String(s || '').trim().toLowerCase().replace(/[\s_\-]/g, '');
}

function mapAction(raw) {
  const k = normKey(raw);
  if (ACTION_ALIASES[k]) return ACTION_ALIASES[k];
  // fallback: substring match for phrases like "点击登录按钮"
  for (const [alias, type] of Object.entries(ACTION_ALIASES)) {
    if (alias.length >= 2 && k.includes(alias)) return type;
  }
  return null;
}

function mapAssertionType(raw) {
  const k = normKey(raw);
  if (ASSERTION_ALIASES[k]) return ASSERTION_ALIASES[k];
  for (const [alias, type] of Object.entries(ASSERTION_ALIASES)) {
    if (alias.length >= 2 && k.includes(alias)) return type;
  }
  return 'text';
}

const KNOWN_ASSERTION_TYPES = ['visible', 'hidden', 'text', 'url', 'title', 'count', 'value', 'extracted'];

function buildAssertion(raw) {
  if (!raw) return null;
  if (typeof raw !== 'object') {
    return { type: 'text', contains: String(raw) };
  }
  // Already a native assertion object.
  if (KNOWN_ASSERTION_TYPES.includes(raw.type)) return raw;

  // Only build an assertion when explicit assertion fields exist. Merely having
  // a locator/selector is NOT enough — otherwise every action step gets a bogus one.
  const hasAssertionFields =
    raw.assertionType || raw.assertionTarget || raw.assertionExpected ||
    raw.expected || raw.contains || raw.atLeast || raw.notEmpty;
  if (!hasAssertionFields) return null;

  const type = mapAssertionType(raw.assertionType || raw.type);
  const target = raw.assertionTarget || raw.selector || raw.locator || '';
  const expected = String(raw.assertionExpected ?? raw.expected ?? raw.contains ?? '');
  switch (type) {
    case 'visible':
    case 'hidden':
      return target ? { type, selector: target } : { type: 'text', contains: expected };
    case 'count':
      return { type: 'count', selector: target, atLeast: parseInt(expected, 10) || 1 };
    case 'value':
      return { type: 'value', selector: target, contains: expected };
    case 'extracted':
      return { type: 'extracted', name: target || expected, notEmpty: true };
    case 'url':
    case 'title':
    case 'text':
    default:
      return { type, contains: expected || target };
  }
}

function resolveUrl(url, baseUrl) {
  if (!url) return url;
  if (/^(https?:|file:|\{\{)/i.test(url)) return url;
  if (baseUrl) return String(baseUrl).replace(/\/$/, '') + '/' + String(url).replace(/^\//, '');
  return url;
}

function buildStep(raw, caseData, options, index) {
  const type = mapAction(raw.action);
  if (!type) throw new Error(`Unrecognized action "${raw.action}" (case ${caseData.id}, step ${index + 1})`);

  const step = { label: `步骤 ${index + 1}：${raw.action || type}`, type };
  const selector = raw.locator || raw.selector || '';
  const value = raw.value ?? '';
  const assertion = buildAssertion(raw.assertion || (raw.assertionType ? raw : null));

  switch (type) {
    case 'goto':
      step.url = resolveUrl(raw.url || value, caseData.baseUrl || options.baseUrl);
      step.waitUntil = raw.waitUntil || 'domcontentloaded';
      break;
    case 'click':
      step.selector = selector;
      if (normKey(raw.action).includes('double')) step.double = true;
      break;
    case 'fill':
    case 'type':
      step.selector = selector;
      step.value = String(value);
      if (type === 'type' && raw.delay) step.delay = parseInt(raw.delay, 10);
      break;
    case 'press':
      step.selector = selector;
      step.key = raw.key || String(value);
      break;
    case 'select':
      step.selector = selector;
      step.option = raw.option || String(value);
      break;
    case 'hover':
      step.selector = selector;
      break;
    case 'scroll':
      step.direction = raw.direction || 'down';
      step.pixels = parseInt(raw.pixels, 10) || 500;
      break;
    case 'wait':
      step.condition = raw.condition || String(value) || 'domcontentloaded';
      break;
    case 'screenshot':
      step.name = raw.name_ || String(value) || raw.name || `case-${caseData.id}-step-${index + 1}`;
      step.fullPage = raw.fullPage === true || String(raw.fullPage).toLowerCase() === 'true';
      break;
    case 'eval':
      step.code = String(value);
      if (raw.saveAs) step.saveAs = raw.saveAs;
      break;
    case 'extract':
      step.selector = selector;
      step.name = raw.name_ || raw.name || `data${index + 1}`;
      if (raw.multiple) step.multiple = true;
      if (raw.attr) step.attr = raw.attr;
      break;
    case 'export':
      step.format = raw.format || 'json';
      step.dataName = raw.dataName || raw.extracted || 'data1';
      step.path = raw.path || String(value);
      break;
    case 'session':
      step.action = normKey(raw.action).includes('load') || normKey(value) === 'load' ? 'load' : 'save';
      step.path = raw.path || String(value);
      break;
    case 'assert-only':
      break;
  }

  if (assertion && type !== 'assert-only') step.assertions = [assertion];
  else if (type === 'assert-only' && assertion) step.assertions = [assertion];

  if (raw.timeout || options.timeout) step.timeout = parseInt(raw.timeout, 10) || options.timeout;
  return step;
}

function buildScenario(caseData, options) {
  const steps = caseData.steps.map((s, i) => buildStep(s, caseData, options, i));
  const scenario = {
    name: caseData.name,
    slug: slugify(caseData.id),
    description: caseData.description || `Converted from test case ${caseData.id}`,
    alwaysScreenshot: true,
    steps,
  };
  if (caseData.storageState) scenario.storageState = caseData.storageState;
  return scenario;
}

function slugify(s) {
  return String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'case';
}

// ============================================================
// Output + execution
// ============================================================
function writeScenarios(cases, options) {
  const outDir = path.resolve(options.outputDir);
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const c of cases) {
    const scenario = buildScenario(c, options);
    if (scenario.steps.length === 0) {
      console.warn(`  ! Skip ${c.id}: no steps`);
      continue;
    }
    const file = path.join(outDir, `${slugify(c.id)}.json`);
    fs.writeFileSync(file, JSON.stringify(scenario, null, 2) + '\n', 'utf8');
    written.push({ id: c.id, name: c.name, file, steps: scenario.steps.length });
  }
  const indexFile = path.join(outDir, 'index.json');
  fs.writeFileSync(indexFile, JSON.stringify({
    generatedAt: new Date().toISOString(),
    total: written.length,
    cases: written.map(w => ({ id: w.id, name: w.name, scenario: path.basename(w.file), steps: w.steps })),
  }, null, 2) + '\n', 'utf8');
  return written;
}

function runScenarios(written, options) {
  const { spawnSync } = require('child_process');
  const runner = path.join(__dirname, 'workflow-runner.js');
  const outRoot = path.resolve(options.outputDir);
  const results = [];

  for (const w of written) {
    const outDir = path.join(outRoot, 'runs', slugify(w.id));
    const args = [runner, w.file, '--output', outDir, '--browser', options.browser];
    if (options.headed) args.push('--headed');
    if (options.verbose) args.push('--verbose');
    if (options.timeout) args.push('--timeout', String(options.timeout));
    for (const p of options.params) args.push('--param', `${p.key}=${p.value}`);

    console.log(`\n>>> Running ${w.id}: ${w.name}`);
    const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
    results.push({ id: w.id, ok: r.status === 0, code: r.status });
  }

  console.log('\n═══════════════════════════════════════');
  console.log('  Execution summary');
  for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.id} (exit ${r.code})`);
  const failed = results.filter(r => !r.ok).length;
  console.log(`  Total: ${results.length - failed}/${results.length} passed`);
  console.log('═══════════════════════════════════════');
  if (failed > 0) process.exitCode = 1;
}

// ============================================================
// Main
// ============================================================
function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.casesPath || !opts.outputDir) {
    console.error('Error: both <cases file> and -o <output dir> are required.\n');
    printHelp();
    process.exit(1);
  }

  const baseUrlParam = opts.params.find(p => p.key.toLowerCase() === 'baseurl');
  if (baseUrlParam) opts.baseUrl = baseUrlParam.value;

  let cases;
  try {
    cases = readCasesFile(opts.casesPath);
  } catch (e) {
    console.error(`Failed to read cases: ${e.message}`);
    process.exit(1);
  }
  console.log(`Loaded ${cases.length} case(s) from ${opts.casesPath}`);

  // A baseUrl declared in the case file is used only when no --param was given.
  if (!opts.baseUrl) {
    const fileBaseUrl = cases.find(c => c.baseUrl)?.baseUrl;
    if (fileBaseUrl) opts.baseUrl = fileBaseUrl;
  }

  let written;
  try {
    written = writeScenarios(cases, opts);
  } catch (e) {
    console.error(`Failed to build scenarios: ${e.message}`);
    process.exit(1);
  }
  console.log(`Generated ${written.length} scenario(s) in ${path.resolve(opts.outputDir)}`);
  for (const w of written) console.log(`  ${w.id}  ${w.steps} steps  ->  ${path.basename(w.file)}`);

  if (opts.run && written.length > 0) runScenarios(written, opts);
}

main();
