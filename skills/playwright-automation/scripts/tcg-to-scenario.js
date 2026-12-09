#!/usr/bin/env node
/**
 * [DEPRECATED V2.3 — 请勿使用]
 * 11 列旧格式历史转换器，已被 testcase-generator/scripts/cases_to_scenarios.py 取代。
 * 保留仅为历史追溯，不再维护。
 *
 * testcase-generator -> Scenario Adapter
 *
 * Converts the 11-column test cases produced by the `testcase-generator` skill
 * (用例编号/所属模块/用例标题/.../操作步骤/预期结果/...) into scenario JSON
 * executable by workflow-runner.js.
 *
 * It does three things the generic converter cannot:
 *   1. Maps the 11-column contract to converter columns
 *   2. Splits multi-line numbered steps into one row per step
 *   3. Infers semantic locators + assertions from Chinese step/expectation text
 *
 * Usage:
 *   node tcg-to-scenario.js cases.csv -o ./generated [--base-url URL] [--limit 10] [--run]
 *
 * Output includes a locator-coverage report so unresolved steps can be reviewed.
 */

const fs = require('fs');
const path = require('path');

// ============================================================
// CLI
// ============================================================
function parseArgs(argv) {
  const o = { cases: null, out: null, baseUrl: null, limit: null, run: false, browser: 'chromium', params: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--run') o.run = true;
    else if (a === '--base-url') o.baseUrl = argv[++i];
    else if (a === '--limit') o.limit = parseInt(argv[++i], 10);
    else if (a === '--browser') o.browser = argv[++i];
    else if (a === '--output' || a === '-o') o.out = argv[++i];
    else if (a === '--param') o.params.push(argv[++i]);
    else if (!a.startsWith('--') && !o.cases) o.cases = a;
  }
  return o;
}

// ============================================================
// CSV reader (RFC4180-ish, handles BOM + quoted multiline)
// ============================================================
function parseCsv(text) {
  const rows = []; let row = []; let field = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else {
      if (c === '"') q = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else if (c !== '\r') field += c;
    }
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}

const TCG_HEADER = ['用例编号','所属模块','用例标题','用例类型','优先级','前置条件','测试数据','操作步骤','预期结果','执行结果','备注'];

function readTcgCsv(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const rows = parseCsv(raw);
  if (!rows.length) throw new Error('empty CSV');
  const header = rows[0].map(h => h.trim());
  const idx = {};
  header.forEach((h, i) => idx[h] = i);
  const need = ['用例编号','用例标题','操作步骤','预期结果'];
  for (const n of need) if (idx[n] === undefined) throw new Error(`missing column: ${n} (found: ${header.join(', ')})`);
  const get = (r, n) => (r[idx[n]] || '').trim();
  let cases = rows.slice(1).map(r => ({
    id: get(r, '用例编号'),
    module: get(r, '所属模块'),
    title: get(r, '用例标题'),
    type: get(r, '用例类型'),
    priority: get(r, '优先级'),
    precondition: get(r, '前置条件'),
    testData: get(r, '测试数据'),
    steps: get(r, '操作步骤'),
    expected: get(r, '预期结果'),
    note: get(r, '备注'),
  })).filter(c => c.id);
  return cases;
}

// ============================================================
// Split numbered text blocks
// ============================================================
function splitNumbered(text) {
  if (!text) return [];
  // testcase-generator writes 操作步骤 with real newlines, but 预期结果 as a single
  // line joined by Chinese semicolons: "1. ...；2. ...；3. ...". Normalize both.
  const normalized = String(text)
    .replace(/<(br|\/p|\/div)>/gi, '\n')
    .replace(/[；;]\s*(?=\d+[.、．)）])/g, '\n');
  const parts = normalized
    .split(/\n+/)
    .map(s => s.trim())
    .filter(Boolean);
  const out = [];
  for (const p of parts) {
    const m = p.match(/^(\d+)[.、．)）]\s*(.*)$/);
    if (m) out.push(m[2].trim());
    else if (out.length) out[out.length - 1] += ' ' + p;
    else out.push(p);
  }
  return out.filter(Boolean);
}

// ============================================================
// Infer action + locator from a Chinese step sentence
// ============================================================
const LOC = {
  // page-level navigation hints derived from module names
  goto: (mod) => `{{baseUrl}}/${slug(mod)}`,
};

function slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
}

function q(s) { return String(s).replace(/[「」"'"']/g, ''); }

// Extract quoted text (「」 or "" or "") — the most common locator hint in TCG cases
function quoted(text) {
  const out = [];
  const re = /「([^」]+)」|"([^"]+)"|"([^"]+)"/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1] || m[2] || m[3]);
  return out;
}

/**
 * Returns { type, selector, value, option, condition, confidence, note }
 * confidence: high | medium | low | manual
 */
function inferStep(text, ctx) {
  const t = text.trim();
  const quotes = quoted(t);

  // --- open an edit dialog: 打开「X」编辑弹窗 / 打开该任务「编辑」弹窗 ---
  if (/打开/.test(t) && /编辑/.test(t)) {
    const rowName = quotes[0] || '目标行';
    return { type: 'click', selector: `tr:has-text("${q(rowName)}") >> button:has-text("编辑")`, confidence: 'medium',
      note: '按行文本 + 编辑按钮定位' };
  }
  // --- open a related record: 打开来源商机「X」详情 ---
  if (/^(打开|进入)/.test(t) && quotes.length && /(详情|详情页面|详情查看)/.test(t)) {
    return { type: 'click', selector: `text:${q(quotes[0])}`, confidence: 'low',
      note: '按名称点击，需确认是否可点击' };
  }
  // --- navigation ---
  if (/^(进入|打开|访问|跳转至?)/.test(t) && /(模块|工作台|任务中心|页面|视图)/.test(t)) {
    return { type: 'goto', url: LOC.goto(ctx.module), confidence: 'medium',
      note: '入口 URL 为占位，需按真实路由替换' };
  }
  if (/切换.*(Tab|标签)/.test(t) || /切换至/.test(t)) {
    const target = quotes[0] || (t.match(/切换至([^\s，。]+)/) || [])[1];
    return target
      ? { type: 'click', selector: `role:tab|${q(target)}`, confidence: 'medium', note: 'Tab 名称来自步骤文本' }
      : { type: 'log', message: `[待补定位] ${t}`, confidence: 'low' };
  }
  if (/筛选/.test(t)) {
    const m = t.match(/筛选\s*([^=＝]+)[=＝]\s*(.+)/);
    if (m) return { type: 'select', selector: `label:${q(m[1].trim())}`, option: q(m[2].trim()),
      confidence: 'medium', note: '筛选项标签来自步骤文本' };
  }

  // --- row + column action: 「X」行，点击操作列「Y」 ---
  const rowAct = t.match(/定位「([^」]+)」行[，,]?\s*点击(操作列)?「([^」]+)」/);
  if (rowAct) {
    // Scope to the whole <tr>, not the name cell: the action button lives in a sibling <td>.
    // Use native Playwright CSS on both sides of >> (runner's custom role: prefix is
    // only interpreted at the start of a selector string).
    return { type: 'click', selector: `tr:has-text("${q(rowAct[1])}") >> button:has-text("${q(rowAct[3])}")`,
      confidence: 'medium', note: '按行文本 + 操作名定位（Playwright 行内按钮）' };
  }

  // --- fill / input / modify a field ---
  const fillM = t.match(/^(任务)?(名称|说明|标题|描述|负责人|协作人|截止日期|邮箱|密码|手机号|地址|备注).*(改为|输入|填写|录入|置为|改为)\s*[「"']?([^」"'，。]+)/);
  if (fillM) {
    const field = q(fillM[2]);
    const value = q(fillM[4] || quotes[0] || '');
    return { type: 'fill', selector: `label:${field}`, value, confidence: 'medium',
      note: `字段标签「${field}」来自步骤文本` };
  }
  const genericFill = t.match(/(输入|填写|录入)\s*[「"']?([^」"'，。]+)/);
  if (genericFill && !/搜索框输入/.test(t)) {
    return { type: 'fill', selector: `placeholder:${q(quotes[0] || genericFill[2])}`,
      value: q(quotes[0] || genericFill[2]), confidence: 'low',
      note: '占位符推测，需核对页面' };
  }
  if (/清空/.test(t) && quotes.length) {
    return { type: 'fill', selector: `label:${q(quotes[0])}`, value: '', confidence: 'medium', note: '清空字段' };
  }
  // 清空搜索，输入「X」并选中
  const searchM = t.match(/清空搜索[，,]?\s*输入「([^」]+)」/);
  if (searchM) return { type: 'fill', selector: 'placeholder:搜索', value: q(searchM[1]),
    confidence: 'medium', note: '选择器搜索框' };
  if (/保存表单|再次点击「保存」/.test(t)) {
    return { type: 'click', selector: 'role:button|保存', confidence: 'high', note: '保存按钮' };
  }
  // 重新打开弹窗 -> re-enter edit
  if (/重新打开弹窗/.test(t)) {
    return { type: 'click', selector: 'text=编辑', confidence: 'low', note: '需确认重新打开入口' };
  }
  // 粘贴追加字符 -> fill with long value
  if (/粘贴追加/.test(t)) {
    return { type: 'log', message: `[需人工] ${t}`, confidence: 'manual', note: '超长文本边界需构造具体值' };
  }

  // --- select dropdown ---
  const selM = t.match(/(优先级|状态|类型|视角|方向|对象类型).*(改为|选择|设为)\s*[「"']?([^」"'，。]+)/);
  if (selM) return { type: 'select', selector: `label:${q(selM[1])}`, option: q(selM[3]),
    confidence: 'medium', note: '下拉标签来自步骤文本' };

  // --- upload ---
  if (/上传/.test(t)) {
    const file = quotes[0] || (t.match(/上传\s*([^\s（(，,]+)/) || [])[1];
    return { type: 'log', message: `[需人工] 文件上传: ${t}`,
      confidence: 'manual', note: file ? `文件「${file}」需准备到本地` : '文件未明确' };
  }

  // --- click a named control (button/link/menu) ---
  const clickM = t.match(/(点击|单击|选择|勾选|选中)\s*[「"']?([^」"'，。]+)/);
  if (clickM) {
    let name = q(clickM[2] || quotes[0] || '');
    name = name.replace(/^(操作列|按钮|链接|菜单|下拉)\s*/, '');
    if (/保存|提交|确定|确认|开始|暂停|恢复|取消|编辑|详情|更新|删除|添加|上传|提交完成/.test(name)) {
      return { type: 'click', selector: `role:button|${name}`, confidence: 'high', note: '按钮名来自步骤文本' };
    }
    if (name) return { type: 'click', selector: `text:${name}`, confidence: 'medium', note: '文本点击' };
  }
  if (/点击「保存」/.test(t)) return { type: 'click', selector: 'role:button|保存', confidence: 'high' };

  // --- observe / verify -> assert-only ---
  if (/^(观察|查看|检查|确认|验证)/.test(t)) {
    return { type: 'assert-only', confidence: 'manual', note: '观察类步骤，断言来自预期结果列' };
  }

  // --- interface mock / multi-terminal / concurrency: not automatable by browser alone ---
  if (/接口|mock|返回500|状态码|代理/.test(t)) {
    return { type: 'log', message: `[需人工/接口拦截] ${t}`, confidence: 'manual', note: '需 mock 接口或代理工具' };
  }
  if (/另一终端|另一台|两个终端|并发|双人|张伟.*李娜/.test(t)) {
    return { type: 'log', message: `[需人工/多会话] ${t}`, confidence: 'manual', note: '需两个独立浏览器上下文' };
  }
  if (/移动端|手机端/.test(t)) {
    return { type: 'log', message: `[需人工/移动端] ${t}`, confidence: 'manual', note: '需移动端环境或设备模拟' };
  }

  // --- wait ---
  if (/等待/.test(t)) return { type: 'wait', condition: 'networkidle', confidence: 'medium' };

  return { type: 'log', message: `[待补定位] ${t}`, confidence: 'low', note: '无法自动推断动作' };
}

// ============================================================
// Infer assertions from expected-result text
// ============================================================
function inferAssertions(expected) {
  const items = splitNumbered(expected);
  const assertions = [];
  for (const item of items) {
    const quotes = quoted(item);
    // Toast / text presence
    if (/Toast|提示|文案|显示|文案/.test(item) && quotes.length) {
      assertions.push({ type: 'text', contains: q(quotes[0]) });
      continue;
    }
    // count change like 3→2 / 由3变为2
    const chg = item.match(/由\s*(\d+)\s*(?:变|降|升|改)为\s*(\d+)|(\d+)\s*(?:→|->|至)\s*(\d+)/);
    if (chg) {
      assertions.push({ type: 'text', contains: String(chg[2] || chg[4]) });
      continue;
    }
    // field shows specific value
    if (/显示|值为|等于/.test(item) && quotes.length) {
      assertions.push({ type: 'text', contains: q(quotes[0]) });
      continue;
    }
    // operation record count
    if (/新增\s*(\d+)\s*条|操作记录/.test(item) && quotes.length) {
      assertions.push({ type: 'text', contains: q(quotes[0]) });
      continue;
    }
    if (quotes.length) assertions.push({ type: 'text', contains: q(quotes[0]) });
  }
  return assertions;
}

// ============================================================
// Build scenarios
// ============================================================
function buildScenario(c, opts) {
  const stepTexts = splitNumbered(c.steps);
  const expTexts = splitNumbered(c.expected);
  const steps = [];

  // context log: precondition + test data (critical for manual data prep)
  if (c.precondition || c.testData) {
    steps.push({ type: 'log', label: '用例上下文（数据准备）',
      message: `前置条件: ${c.precondition} | 测试数据: ${c.testData}` });
  }

  stepTexts.forEach((text, i) => {
    const inf = inferStep(text, c);
    const step = { label: `${i + 1}. ${text.slice(0, 60)}`, type: 'log', ...inf };
    if (inf.type === 'log' && inf.message) step.message = inf.message;
    delete step.confidence; delete step.note;
    steps.push(step);
  });

  // Expectations are a SEPARATE numbered list describing end state, not a 1:1 mapping
  // to steps. Attaching expectation[i] to step[i] produces wrong assertions. Put all
  // expectations in a final assert-only block instead.
  const allAssertions = expTexts.flatMap(x => inferAssertions(x));
  if (allAssertions.length) {
    steps.push({ type: 'assert-only', label: '预期结果（来自用例预期结果列）',
      assertions: allAssertions });
  }

  const scenario = {
    name: `${c.id} ${c.title}`,
    slug: slug(c.id),
    description: `模块: ${c.module} | 类型: ${c.type} | 优先级: ${c.priority} | 来源: ${c.note}`,
    alwaysScreenshot: true,
    sourceCase: c.id,
    adapterMeta: { priority: c.priority, module: c.module, type: c.type, note: c.note },
    steps,
  };
  return scenario;
}

// ============================================================
// Main
// ============================================================
function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o.cases || !o.out) {
    console.error('Usage: node tcg-to-scenario.js <cases.csv> -o <dir> [--base-url URL] [--limit N] [--run]');
    process.exit(1);
  }
  let cases;
  try { cases = readTcgCsv(o.cases); }
  catch (e) { console.error('Read failed:', e.message); process.exit(1); }
  if (o.limit) cases = cases.slice(0, o.limit);
  console.log(`Loaded ${cases.length} case(s) from ${o.cases}`);

  const outDir = path.resolve(o.out);
  fs.mkdirSync(outDir, { recursive: true });
  const report = [];
  let totalSteps = 0, high = 0, medium = 0, low = 0, manual = 0;

  for (const c of cases) {
    const stepTexts = splitNumbered(c.steps);
    const infs = stepTexts.map(t => inferStep(t, c));
    const counts = { high: 0, medium: 0, low: 0, manual: 0 };
    infs.forEach(x => counts[x.confidence]++);
    high += counts.high; medium += counts.medium; low += counts.low; manual += counts.manual;
    totalSteps += infs.length;

    const scenario = buildScenario(c, o);
    // apply base url from CLI if provided
    if (o.baseUrl) {
      scenario.steps.forEach(s => { if (s.type === 'goto' && s.url && s.url.startsWith('{{baseUrl}}')) {
        s.url = o.baseUrl + s.url.slice('{{baseUrl}}'.length);
      }});
    }
    const file = path.join(outDir, `${slug(c.id)}.json`);
    fs.writeFileSync(file, JSON.stringify(scenario, null, 2) + '\n', 'utf8');
    report.push({ id: c.id, priority: c.priority, title: c.title, steps: infs.length,
      ...counts, file: path.basename(file),
      unresolved: infs.map((x, i) => ({ step: i + 1, confidence: x.confidence, note: x.note || x.message, text: stepTexts[i] }))
        .filter(x => x.confidence === 'low' || x.confidence === 'manual') });
  }

  const summary = {
    generatedAt: new Date().toISOString(), totalCases: cases.length, totalSteps,
    locatorConfidence: { high, medium, low, manual },
    note: 'high/medium = 可直接执行或轻微调整；low/manual = 需人工补定位或环境',
    cases: report,
  };
  fs.writeFileSync(path.join(outDir, 'adapter-report.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.log(`Generated ${cases.length} scenario(s) in ${outDir}`);
  console.log(`Steps: ${totalSteps} | high ${high} | medium ${medium} | low ${low} | manual ${manual}`);
  console.log(`Report: ${path.join(outDir, 'adapter-report.json')}`);

  if (o.run) {
    const { spawnSync } = require('child_process');
    const runner = path.join(__dirname, 'workflow-runner.js');
    for (const c of cases) {
      const file = path.join(outDir, `${slug(c.id)}.json`);
      const args = [runner, file, '--output', path.join(outDir, 'runs', slug(c.id)), '--browser', o.browser];
      for (const p of o.params) args.push('--param', p);
      const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
      console.log(`${c.id}: exit ${r.status}`);
    }
  }
}

main();
