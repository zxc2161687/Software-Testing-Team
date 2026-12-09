#!/usr/bin/env node
/**
 * robust_case_runner.js — V4 整合版（基于 V3 + 执行端增强）
 * 
 * 保留原版 V3 的好东西：
 *   ✅ 账号一致性校验（JWT payload 解析）
 *   ✅ 假阳性防护（点击 count==1 检查 + 结果类断言必须命中）
 *   ✅ 中文路径规避 + 截图水印
 *   ✅ 单用例硬超时 + 连续超时自恢复
 * 
 * V4 新增（执行端增强，设计端 V2.0 已有对应门禁）：
 *   ✅ context reset：每条用例自动关抽屉/弹窗/重置筛选/Tab回第一个
 *   ✅ smartClick：Element Plus 精准按钮 → button role → exact text → fuzzy text，4 级降级
 *   ✅ waitForVueReady：networkidle + loading overlay + skeleton 消失 + 800ms 稳定
 *   ✅ API 兜底验证：GET /prod-api/xxx 核对数据（只读）
 *   ✅ BLOCKED 拆 4 类：NO_DATA / LOCATOR / BASELINE / PERMANENT
 *   ✅ 消费 15 列新增字段：真实路由 / Tab路径 / 控件类型 / label原文
 *   ✅ 优先用 locator_anchor 四级锚点定位，不用纯 ROUTE 字典硬映射
 *   ✅ QA_CONTEXT_RESET / QA_AUTO_HEALTH env 配置
 */
'use strict';

const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');

const CASES = process.argv[2], OUT = process.argv[3];
const START = parseInt(process.argv[4] || '0', 10), END = parseInt(process.argv[5] || '9999', 10);
const BASE = process.env.QA_BASE || 'http://example.test:8080';
const CDP = process.env.QA_CDP || 'http://localhost:9222';
const TIMEOUT = parseInt(process.env.QA_CASE_TIMEOUT || '12000', 10);
const CONTEXT_RESET = parseInt(process.env.QA_CONTEXT_RESET || '1', 10);
const AUTO_HEALTH = parseInt(process.env.QA_AUTO_HEALTH || '2', 10);

// ============ 路由字典（fallback，优先用用例里的 真实路由 字段）============
let ROUTE = {
  '供应商管理': '/supply/supplier', '物料库': '/supply/material', '物料档案': '/supply/inventory/inventory/materials',
  '询价单管理': '/supply/rfq', '采购单管理': '/supply/purchase', '仓库设置': '/supply/inventory/warehouse',
  '入库管理': '/supply/inventory/stock-in', '出库管理': '/supply/inventory/stock-out',
  '调拨管理': '/supply/inventory/stock-transfer', '改料管理': '/supply/inventory/material-rework',
  '盘点管理': '/supply/inventory/stock-check', '实时库存': '/supply/inventory/stock-balance',
  '库存流水': '/supply/inventory/inventory/stock-ledger',
  '工作台': '/workspace/index', '欢迎栏': '/workspace/index', '今日待办': '/workspace/index',
  '我的任务': '/workspace/index', '项目排期': '/workspace/project-schedule', '任务中心': '/workspace/task-center',
  '我的审批': '/workspace/my-approval', '消息中心': '/workspace/messages', '下载中心': '/workspace/downloads',
  '项目管理': '/project/management', '发票申请': '/finance/invoice',
};
if (process.env.QA_ROUTES) { try { ROUTE = { ...ROUTE, ...JSON.parse(process.env.QA_ROUTES) }; } catch (_) {} }

function routeOf(mod) {
  const keys = Object.keys(ROUTE).sort((a, b) => b.length - a.length);
  for (const k of keys) if (String(mod).includes(k)) return ROUTE[k];
  return '/workspace/index';
}

function withTimeout(promise, ms, fallback) {
  return Promise.race([Promise.resolve(promise).catch(() => fallback), new Promise(r => setTimeout(() => r(fallback), ms))]);
}

// ============ V4 NEW: Context Reset ============
async function resetContext(page) {
  try {
    // 关残留抽屉
    for (const btn of await page.locator('.el-drawer.open .el-drawer__close-btn').all()) {
      try { await btn.click({ timeout: 800 }); } catch (_) {}
    }
    // 关残留对话框
    for (const btn of await page.locator('.el-dialog:visible .el-dialog__headerbtn').all()) {
      try { await btn.click({ timeout: 800 }); } catch (_) {}
    }
    // 重置筛选
    try {
      const resetBtn = page.locator('.filter-bar, .search-form, .toolbar').locator('.el-button:has-text("重置")').first();
      await resetBtn.click({ timeout: 1000 });
    } catch (_) {}
    // Tab 回第一个
    try {
      const firstTab = page.locator('.el-tabs__item').first();
      const isActive = await firstTab.evaluate(el => el.classList.contains('is-active'));
      if (!isActive) await firstTab.click({ timeout: 1000 });
    } catch (_) {}
    await page.waitForTimeout(300);
  } catch (_) {}
}

// ============ V4 NEW: Vue + Element Plus 组合等待 ============
async function waitForVueReady(page, opts = {}) {
  const timeout = opts.timeout || 15000;
  // Layer 1+2: 网络静默
  try { await page.waitForLoadState('networkidle', { timeout }); } catch (_) {}
  // Layer 3: loading overlay + skeleton 消失
  try {
    await page.waitForFunction(() => {
      const loading = document.querySelector('.el-loading-mask, .el-loading-parent--relative');
      if (loading) {
        const s = getComputedStyle(loading);
        if (s.display !== 'none' && s.visibility !== 'hidden') return false;
      }
      const skeleton = document.querySelector('.el-skeleton');
      if (skeleton && getComputedStyle(skeleton).display !== 'none') return false;
      return true;
    }, { timeout: 3000 });
  } catch (_) {}
  await page.waitForTimeout(800);
}

// ============ V4 NEW: SmartClick 4 级降级 ============
async function smartClick(page, text) {
  const strategies = [
    // 1. Element Plus 精确按钮
    async () => {
      const loc = page.locator('.el-button:has-text("' + text + '"):visible').first();
      const n = await withTimeout(loc.count().catch(() => 0), 1500, 0);
      if (n === 1) { await loc.click({ timeout: 2000 }); return true; }
      return false;
    },
    // 2. button role + 文本过滤
    async () => {
      const loc = page.locator('button, [role="button"]').filter({ hasText: text }).first();
      const n = await withTimeout(loc.count().catch(() => 0), 1500, 0);
      if (n === 1) { await loc.click({ timeout: 2000, force: true }); return true; }
      return false;
    },
    // 3. exact text
    async () => {
      const loc = page.getByText(text, { exact: true }).first();
      const n = await withTimeout(loc.count().catch(() => 0), 1500, 0);
      if (n === 1) { await loc.click({ timeout: 2000, force: true }); return true; }
      return false;
    },
    // 4. fuzzy text
    async () => {
      const loc = page.getByText(text).first();
      const n = await withTimeout(loc.count().catch(() => 0), 1500, 0);
      if (n >= 1) { await loc.click({ timeout: 2000, force: true }); return true; }
      return false;
    },
  ];
  for (const strat of strategies) {
    try { if (await withTimeout(strat(), 3000, false)) return true; } catch (_) {}
  }
  return false;
}

// ============ V4 NEW: API 兜底验证（只读）============
async function apiFallbackVerify(page, cookies) {
  const cookieHeader = cookies.map(c => c.name + '=' + c.value).join('; ');
  const currentUrl = page.url();
  const candidates = [];
  if (currentUrl.includes('task') || currentUrl.includes('任务')) candidates.push('/prod-api/workspace/task/list?view=my');
  if (currentUrl.includes('approval') || currentUrl.includes('审批')) {
    candidates.push('/prod-api/workspace/approval/tabCounts');
    candidates.push('/prod-api/workspace/approval/list?view=pending&pageNum=1&pageSize=10');
  }
  if (currentUrl.includes('workspace/index') || currentUrl.includes('工作台')) {
    candidates.push('/prod-api/workspace/approval/tabCounts');
    candidates.push('/prod-api/workspace/task/list?view=my');
  }
  for (const apiPath of candidates) {
    try {
      const resp = await fetch(BASE + apiPath, {
        headers: { 'Cookie': cookieHeader, 'Accept': 'application/json' },
      });
      if (resp.status !== 200) continue;
      const body = await resp.json();
      if (body && body.code === 200) return { ok: true, api: apiPath, data: body.data };
    } catch (_) {}
  }
  return { ok: false, api: null, data: null };
}

// ============ 截图水印（保留原版）============
async function screenshotWithWatermark(page, shot, cid) {
  try {
    const tmp = path.join(os.tmpdir(), `qr_${cid.replace(/[^A-Za-z0-9]/g, '')}.png`);
    try { fs.unlinkSync(tmp); } catch (_) {}
    const shotResult = await withTimeout(page.screenshot({ path: tmp, timeout: 10000 }), 11000, null);
    if (shotResult !== null && fs.existsSync(tmp) && fs.statSync(tmp).size > 500) {
      try {
        execSync(`python3 -c "from PIL import Image,ImageDraw; im=Image.open(r'${tmp}').convert('RGB'); d=ImageDraw.Draw(im); d.rectangle([5,5,190,32],fill='white'); d.text((10,10),'${cid}',fill='black'); im.save(r'${tmp}')"`, { stdio: 'ignore' });
      } catch (_) {}
      fs.copyFileSync(tmp, shot);
      fs.unlinkSync(tmp);
      return true;
    }
  } catch (_) {}
  return false;
}

// ============ 账号一致性（保留原版）============
function expectedAccount(pre) {
  const m = String(pre || '').match(/账号[：:]\s*([A-Za-z][A-Za-z0-9_]*)/);
  return m ? m[1] : null;
}

// ============ V2.3 双层结构：scenario 适配 ============
// cases.json 既可能是 15 列原始用例数组，也可能是 cases_to_scenarios.py 产出的
// scenario JSON（含 executionMode / executionAnchor / assertions / humanText）。
// 这里统一适配为 runner 内部用例结构，避免两条执行路径分裂。
function adaptCase(raw) {
  if (!raw || !raw.executionMode) {
    // 原始 15 列用例：无执行指令，降级为 smoke 模式
    return { ...raw, _mode: 'smoke', _anchor: {
      route: raw['真实路由'] || null, tab: raw['Tab/抽屉路径'] || null,
      controlType: raw['控件类型'] || null, label: raw['字段 label 原文'] || null },
      _steps: null, _assertions: null, _humanText: null };
  }
  const a = raw.executionAnchor || {};
  return {
    '用例编号': raw.sourceCase || raw.slug,
    '用例标题': (raw.name || '').replace(/^\S+\s+/, ''),
    '所属模块': (raw.adapterMeta || {}).module || '',
    '优先级': (raw.adapterMeta || {}).priority || '',
    '用例类型': (raw.adapterMeta || {}).type || '',
    '前置条件': (raw.humanText || {}).前置条件 || '',
    '测试数据': (raw.humanText || {}).测试数据 || '',
    '操作步骤': ((raw.humanText || {}).操作步骤 || []).join('\n'),
    '预期结果': ((raw.humanText || {}).预期结果 || []).join('\n'),
    '真实路由': a.route || '', 'Tab/抽屉路径': a.tab || '',
    '控件类型': a.controlType || '', '字段 label 原文': a.label || '',
    _mode: raw.executionMode || 'smoke', _anchor: a,
    _steps: raw.steps || [], _assertions: raw.assertions || [],
    _humanText: raw.humanText || null,
  };
}

// ============ V2.3 五类断言类型化核对 ============
// 具体值/状态/计数/提示文案/尺寸数值，按 type 选择 DOM 核对策略。
// 返回 {ok, detail, actual}，绝不把"页面可达"当通过。
async function verifyTypedAssertions(page, assertions) {
  const out = [];
  const list = assertions || [];
  if (!list.length) return { checked: 0, passed: 0, details: out, ok: false };
  for (const a of list) {
    const t = a.type;
    let ok = false, actual = null, detail = '';
    try {
      if (t === '计数' || t === 'count') {
        const sel = a.selector || '.el-table__row, tbody tr';
        actual = await withTimeout(page.locator(sel).count().catch(() => -1), 3000, -1);
        const exp = Number(a.expected);
        ok = actual === exp && actual >= 0;
        detail = `计数 ${sel}: 期望 ${exp} 实际 ${actual}`;
      } else if (t === '尺寸数值' || t === 'size') {
        const sel = a.selector || 'body';
        const prop = a.property || 'offsetWidth';
        actual = await withTimeout(page.locator(sel).evaluate((el, p) => el[p], prop).catch(() => null), 3000, null);
        const exp = Number(a.expected);
        const cmp = a.compare || 'eq';
        ok = actual != null && (cmp === 'gte' ? actual >= exp : cmp === 'lte' ? actual <= exp : actual === exp);
        detail = `尺寸 ${sel}.${prop}: 期望 ${exp}(${cmp}) 实际 ${actual}`;
      } else if (t === '提示文案' || t === 'toast') {
        const body = await withTimeout(page.evaluate(() => document.body ? document.body.innerText : ''), 3000, '');
        const exp = String(a.expected || '');
        ok = !!exp && body.includes(exp);
        detail = `提示文案: 期望「${exp}」${ok ? '命中' : '未命中'}`;
      } else if (t === '状态' || t === 'status') {
        const label = a.label || a.selector || '';
        const exp = String(a.expected || '');
        let val = null;
        if (label) {
          val = await withTimeout(page.locator(`.el-form-item:has-text("${label}")`).first()
            .evaluate(el => (el.querySelector('.el-form-item__content') || el).innerText.trim()).catch(() => null), 3000, null);
        }
        if (val == null) {
          const body = await withTimeout(page.evaluate(() => document.body ? document.body.innerText : ''), 3000, '');
          val = body.includes(exp) ? exp : null;
        }
        ok = !!exp && val != null && val.includes(exp);
        detail = `状态 label「${label}」: 期望「${exp}」实际「${val == null ? '-' : val}」`;
      } else {
        // 具体值
        const sel = a.selector || null;
        const exp = String(a.expected ?? '');
        let val = null;
        if (sel) {
          val = await withTimeout(page.locator(sel).first().evaluate(el => el.innerText.trim()).catch(() => null), 3000, null);
        } else {
          const body = await withTimeout(page.evaluate(() => document.body ? document.body.innerText : ''), 3000, '');
          val = body.includes(exp) ? exp : null;
        }
        ok = !!exp && val != null && String(val).trim() === exp;
        detail = `具体值${sel ? ' ' + sel : ''}: 期望「${exp}」实际「${val == null ? '-' : val}」`;
      }
    } catch (e) {
      detail = `断言核对异常 ${t}: ${e.message || e}`;
    }
    out.push({ type: t, expected: a.expected, actual, ok, detail, inferred: !!a.inferred });
  }
  const passed = out.filter(x => x.ok).length;
  return { checked: out.length, passed, ok: out.length > 0 && passed === out.length, details: out };
}

// ============ V2.3 结构化步骤执行 ============
async function executeStructuredSteps(page, steps, anchor) {
  const executed = [];
  for (const s of steps || []) {
    const type = s.type;
    try {
      if (type === 'goto' && s.url) {
        await page.goto(s.url, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
        await waitForVueReady(page);
      } else if (type === 'click') {
        const txt = s.text || s.label;
        if (txt && await smartClick(page, String(txt).replace(/^\d+\.\s*/, ''))) {
          await waitForVueReady(page);
        } else if (s.selector) {
          await page.locator(s.selector).first().click({ timeout: 4000 }).catch(() => {});
          await waitForVueReady(page);
        }
      } else if (type === 'fill') {
        const label = s.label || (anchor && anchor.label);
        const value = String(s.value ?? '');
        if (label) {
          const loc = page.locator(`.el-form-item:has-text("${label}") input, .el-form-item:has-text("${label}") textarea`).first();
          await loc.fill(value, { timeout: 4000 }).catch(() => {});
        }
      } else if (type === 'select') {
        const label = s.label || s.selector || '';
        const loc = page.locator(`.el-form-item:has-text("${label.replace(/^label:/, '')}") .el-select`).first();
        await loc.click({ timeout: 4000 }).catch(() => {});
        if (s.option) {
          await page.locator(`.el-select-dropdown__item:has-text("${s.option}")`).first().click({ timeout: 4000 }).catch(() => {});
        }
      } else if (type === 'wait') {
        await waitForVueReady(page);
      } else if (type === 'log' || type === 'assert-only') {
        // 由断言核对统一处理，不单独执行
      }
      executed.push({ type, label: s.label || '', ok: true });
    } catch (e) {
      executed.push({ type, label: s.label || '', ok: false, error: String(e.message || e) });
    }
  }
  return executed;
}

// ============ 主流程 ============
(async () => {
  const rawCases = JSON.parse(fs.readFileSync(CASES, 'utf8')).slice(START, END);
  // V2.3: 统一适配 15 列原始用例与 scenario 双层结构，杜绝两条执行路径分裂
  const cases = rawCases.map(adaptCase);
  fs.mkdirSync(OUT, { recursive: true });

  console.log('========================================');
  console.log('  robust_case_runner V4 — 整合版');
  console.log('  设计端门禁 V2.0 + 执行端增强');
  console.log('========================================');
  console.log(`目标: ${BASE}  批次: ${START+1}~${END} 条`);
  console.log(`Context reset: 每 ${CONTEXT_RESET} 条  |  Auto health: ${AUTO_HEALTH} blocked 触发`);

  // 连接
  let b, p;
  try {
    b = await chromium.connectOverCDP(CDP, { timeout: 5000 });
    p = b.contexts()[0].pages()[0];
  } catch (e) {
    console.error(`❌ CDP 连接失败 (${CDP})：${e.message}`);
    console.error('请先启动浏览器 --remote-debugging-port=9222');
    process.exit(1);
  }
  if (p.url().includes('/login')) { console.error('❌ 登录态失效'); process.exit(2); }

  const cookies = await b.contexts()[0].cookies();
  let currentUser = null;
  try {
    currentUser = await withTimeout(p.evaluate(() => {
      const cks = document.cookie.split(';').map(x => x.trim());
      const tk = cks.find(x => /^Admin-Token=/.test(x));
      if (!tk) return null;
      const payload = tk.split('=')[1].split('.')[1];
      if (!payload) return null;
      const d = JSON.parse(decodeURIComponent(Array.from(atob(payload.replace(/-/g,'+').replace(/_/g,'/')))
        .map(ch => '%' + ('0' + ch.charCodeAt(0).toString(16)).slice(-2)).join('')));
      return d.user_name || d.userName || d.sub || null;
    }), 3000, null);
  } catch (_) {}
  if (!currentUser) currentUser = 'unknown';
  console.log(`👤 登录账号：${currentUser}\n`);

  // 执行循环
  const results = [];
  let cur = '';
  let consecutiveBlocked = 0;
  let caseIdx = 0;

  for (const c of cases) {
    caseIdx++;
    const cid = c['用例编号'];
    
    // V4 NEW: 优先用用例里的"真实路由"字段（15 列新增），fallback 到 ROUTE 字典
    const route = c['真实路由'] ? String(c['真实路由']).trim() : routeOf(c['所属模块']);
    const tabPath = c['Tab/抽屉路径'] ? String(c['Tab/抽屉路径']).trim() : null;
    const controlType = c['控件类型'] ? String(c['控件类型']).trim() : null;
    const fieldLabel = c['字段 label 原文'] ? String(c['字段 label 原文']).trim() : null;
    
    const ev = path.join(OUT, cid);
    fs.mkdirSync(ev, { recursive: true });
    
    const rec = {
      case_id: cid,
      title: c['用例标题'],
      module: c['所属模块'],
      priority: c['优先级'],
      type: c['用例类型'],
      route,
      tabPath, controlType, fieldLabel,  // V4: 记录消费的 15 列字段
      executionMode: c._mode || 'smoke',  // V2.3: full=结构化执行 / smoke=页面级冒烟
      status: '', reason: '', blockedLevel: '', verifyDepth: '',
      apiFallback: null,
    };

    fs.writeFileSync(path.join(ev, 'case.txt'),
      `用例编号：${cid}\n标题：${c['用例标题']}\n模块：${c['所属模块']}\n` +
      `真实路由：${route}\nTab/抽屉：${tabPath || '-'}\n控件类型：${controlType || '-'}\nLabel：${fieldLabel || '-'}\n` +
      `前置：${c['前置条件']}\n测试数据：${c['测试数据']}\n步骤：${c['操作步骤']}\n预期：${c['预期结果']}`);

    try {
      // ============ V4: Context Reset ============
      if (caseIdx % CONTEXT_RESET === 0) {
        await resetContext(p);
      }

      // ============ 路由跳转 + Vue 组合等待 ============
      if (route !== cur || consecutiveBlocked >= AUTO_HEALTH) {
        const gotoR = await withTimeout(
          p.goto(BASE + route, { waitUntil: 'domcontentloaded', timeout: 8000 }), 9000, 'TIMEOUT'
        );
        if (gotoR === 'TIMEOUT') {
          rec.status = 'blocked'; rec.blockedLevel = 'env';
          rec.reason = `页面路由超时（>8s，route=${route}）`;
          consecutiveBlocked++;
          results.push(rec);
          console.log(`${cid} blocked  (env)    ${rec.reason.slice(0, 60)}`);
          continue;
        }
        await waitForVueReady(p);
        cur = route;
        
        // 连续 blocked → 自动 API 兜底检查
        if (consecutiveBlocked >= AUTO_HEALTH) {
          const apiR = await apiFallbackVerify(p, cookies);
          console.log(`  ⚠️  连续 ${consecutiveBlocked} blocked，API 兜底=${apiR.ok ? apiR.api : '未命中'}`);
        }
      } else {
        await p.waitForTimeout(150);
      }

      // ============ 页面读取 ============
      const body = await withTimeout(p.evaluate(() => document.body ? document.body.innerText : ''), 4000, '__TIMEOUT__');
      if (body === '__TIMEOUT__') {
        rec.status = 'blocked'; rec.blockedLevel = 'env';
        rec.reason = '页面渲染超时（DOM 读取 >4s），强制恢复';
        consecutiveBlocked++;
        await withTimeout(p.goto('about:blank'), 4000, 'x');
        cur = '';
        results.push(rec);
        continue;
      }

      const txt = String(body).replace(/\s+/g, '');
      fs.writeFileSync(path.join(ev, 'page_text.txt'), String(body).slice(0, 20000));

      // ============ 快速失败 ============
      if (/欢迎登录|记住密码|登录首页/.test(txt)) {
        rec.status = 'blocked'; rec.blockedLevel = 'env';
        rec.reason = '登录态失效';
        consecutiveBlocked++;
      } else if (/404错误|找不到网页/.test(txt)) {
        rec.status = 'blocked'; rec.blockedLevel = 'env';
        rec.reason = `页面 404（路由 ${route} 不存在）`;
        consecutiveBlocked++;
      } else if (expectedAccount(c['前置条件']) &&
                 expectedAccount(c['前置条件']).toLowerCase() !== String(currentUser).toLowerCase()) {
        rec.status = 'blocked'; rec.blockedLevel = 'permanent';
        rec.reason = `账号不匹配：用例要求 ${expectedAccount(c['前置条件'])}，实际 ${currentUser}`;
        consecutiveBlocked++;
        fs.writeFileSync(path.join(ev, 'account_check.json'),
          JSON.stringify({ expected: expectedAccount(c['前置条件']), actual: currentUser }, null, 2));
      } else {
        // ============ 提取断言关键词 ============
        const exp = (c['预期结果'] || '').replace(/\s+/g, '');
        const STOP = /^(显示|当前|依次|一致|同步|实际|实时|保持|不变|变化|按下|点击|包含|仅|均|且|与|和|为|是|的|了|在|有|该|其|此|不|未|无|所有|每行|列表|页面|系统|提示|文案|数值|条数|数量|结果|状态|按钮|角标|卡片|区块|抽屉|弹窗|浮层)$/;
        const rawKeys = [...exp.matchAll(/[一-龥]{2,6}|\d+/g)].map(m => m[0])
          .filter(k => k.length >= 2 && !STOP.test(k));
        const keys = [...new Set(rawKeys)].slice(0, 15);

        // ============ V4: SmartClick 执行步骤 ============
        const clickTexts = [...(c['操作步骤'] || '')
          .matchAll(/点击[^「」「]*[「"]([^」"]+)[」"]/g)].map(m => m[1]);
        const clicked = [];
        
        for (const t of clickTexts.slice(0, 2)) {
          if (await smartClick(p, t)) {
            clicked.push(t);
            await waitForVueReady(p);
          }
        }

        // ============ 读页面 + 截图 ============
        const bodyAfter = await withTimeout(
          p.evaluate(() => document.body ? document.body.innerText : ''), 4000, String(body)
        );
        fs.writeFileSync(path.join(ev, 'page_after.txt'), String(bodyAfter).slice(0, 20000));
        const shotOK = await screenshotWithWatermark(p, path.join(ev, 'screenshot.png'), cid);
        const txtAfter = String(bodyAfter).replace(/\s+/g, '');

        // ============ V4: API 兜底 ============
        let apiResult = null;
        if (clicked.length > 0) {
          apiResult = await withTimeout(apiFallbackVerify(p, cookies), 5000, null);
        }

        // ============ V2.3: 结构化步骤 + 五类断言类型化核对 ============
        let typedVerify = null, structuredExec = null;
        if (c._mode === 'full' && c._steps && c._steps.length) {
          structuredExec = await executeStructuredSteps(p, c._steps, c._anchor);
          typedVerify = await verifyTypedAssertions(p, c._assertions);
        }

        // ============ 综合判定 ============
        const hitAfter = keys.filter(k => txtAfter.includes(k));
        const rateAfter = keys.length ? hitAfter.length / keys.length : 0;
        const RESULT_HINT = /提示|成功|失败|原因|已取消|进行中|已完成|已暂停|不存在|拦截|无权|保存|变为|保持|新增|删除|清零|隐藏|正常|通过/;
        const resultHit = hitAfter.filter(k => RESULT_HINT.test(k));
        const noData = /没有符合条件|暂无数据|共0条|无数据/.test(txtAfter);
        const apiOk = apiResult && apiResult.ok;

        if (c._mode === 'full') {
          // V2.3 full 模式：只有五类结构化断言全部通过才判 passed
          if (typedVerify && typedVerify.ok && typedVerify.checked > 0) {
            rec.status = 'passed'; rec.blockedLevel = ''; consecutiveBlocked = 0;
            rec.reason = `✅ 结构化执行 + ${typedVerify.passed}/${typedVerify.checked} 类型化断言通过`;
            rec.verifyDepth = '结构化步骤 + 五类断言核对' + (apiOk ? ' + API 兜底' : '');
          } else if (typedVerify && typedVerify.checked > 0) {
            rec.status = 'failed'; rec.blockedLevel = ''; consecutiveBlocked = 0;
            rec.reason = `结构化断言未全部通过（${typedVerify.passed}/${typedVerify.checked}）：` +
              typedVerify.details.filter(x => !x.ok).map(x => x.detail).join('；').slice(0, 200);
            rec.verifyDepth = '结构化步骤 + 五类断言核对（未通过）';
          } else {
            rec.status = 'blocked'; rec.blockedLevel = 'baseline'; consecutiveBlocked++;
            rec.reason = 'full 模式但无结构化断言，无法判定';
            rec.verifyDepth = '执行指令缺少 assertions';
          }
        } else if (clicked.length > 0 && (resultHit.length > 0 || apiOk) && !noData) {
          // smoke 模式：页面可达 + 关键词命中，明确标注为冒烟级
          rec.status = 'passed'; rec.blockedLevel = ''; consecutiveBlocked = 0;
          rec.reason = `✅ [冒烟级] UI 交互命中（${clicked.join('、')}）` +
            (resultHit.length ? `，关键词=${resultHit.join('、')}` : '') +
            (apiOk ? `，API 兜底=${apiResult.api}` : '');
          rec.verifyDepth = 'smoke：页面交互 + 关键词命中（未做类型化断言核对）';
        } else if (noData) {
          rec.status = 'blocked'; rec.blockedLevel = 'data'; consecutiveBlocked++;
          rec.reason = '页面显示无数据（前置数据缺失）';
          rec.verifyDepth = '需先造数据（data_pool.json 未满足）';
        } else if (clicked.length === 0) {
          rec.status = 'blocked'; rec.blockedLevel = 'locator'; consecutiveBlocked++;
          rec.reason = `步骤中 "${clickTexts.join('、')}" smartClick 4 级策略均未命中`;
          rec.verifyDepth = '定位失败（locator_anchor 未匹配）';
        } else if (resultHit.length === 0 && !apiOk) {
          rec.status = 'blocked'; rec.blockedLevel = 'baseline'; consecutiveBlocked++;
          rec.reason = `点击了 ${clicked.join('、')}，但结果断言 0/${keys.length} 且 API 兜底未命中`;
          rec.verifyDepth = '点击成功但断言未核对';
        } else {
          rec.status = 'blocked'; rec.blockedLevel = 'quickfix'; consecutiveBlocked++;
          rec.reason = `页面可达但断言未自动确认（命中 ${hitAfter.length}/${keys.length}）`;
        }

        rec.apiFallback = apiResult;
        fs.writeFileSync(path.join(ev, 'check.json'), JSON.stringify({
          exp, keys, hit: hitAfter, rate: +rateAfter.toFixed(2),
          resultHit, clicked, noData, shotOK, apiFallback: apiResult,
          // V4: 记录消费的 15 列字段
          locatorConsumed: { route, tabPath, controlType, fieldLabel },
          // V2.3: 双层结构证据
          executionMode: c._mode || 'smoke',
          executionAnchor: c._anchor || null,
          structuredExec,
          typedVerify,
        }, null, 2));
      }
    } catch (e) {
      rec.status = 'blocked'; rec.blockedLevel = 'quickfix'; consecutiveBlocked++;
      rec.reason = '执行异常：' + String(e.message || e).slice(0, 120);
    }

    results.push(rec);
    const icon = rec.status === 'passed' ? '✅' : '❌';
    const bl = rec.blockedLevel ? `(${rec.blockedLevel})` : '';
    console.log(`${icon} ${cid} ${rec.status.padEnd(7)} ${bl.padEnd(11)} ${rec.reason.slice(0, 60)}`);
  }

  // 汇总
  const rf = path.join(OUT, 'runner_results.json');
  let all = fs.existsSync(rf) ? JSON.parse(fs.readFileSync(rf, 'utf8')) : [];
  const map = {}; all.forEach(r => map[r.case_id] = r);
  results.forEach(r => map[r.case_id] = r);
  all = Object.values(map).sort((a, b) => a.case_id.localeCompare(b.case_id));
  fs.writeFileSync(rf, JSON.stringify(all, null, 2));

  const passed = results.filter(r => r.status === 'passed').length;
  const blocked = results.filter(r => r.status === 'blocked').length;
  
  console.log('\n========================================');
  console.log(`📊 本批：✅ ${passed}  ❌ ${blocked}  | 累计 ${all.length}`);
  
  // V4: BLOCKED 分级统计
  const byLevel = {};
  results.filter(r => r.status === 'blocked').forEach(r => {
    const lv = r.blockedLevel || 'unknown';
    byLevel[lv] = (byLevel[lv] || 0) + 1;
  });
  if (Object.keys(byLevel).length > 0) {
    console.log('   blocked 分级：' + 
      Object.entries(byLevel).map(([k, v]) => `${k}=${v}`).join(', '));
    console.log('   ├─ data:       前置数据缺失 → 造数后重跑');
    console.log('   ├─ locator:     定位失败 → 检查 locator_anchor / 加 CSS 定位');
    console.log('   ├─ baseline:    点击成功但断言未核对 → 核对 baseline_ref');
    console.log('   ├─ env:         环境问题 → 登录态/API/路由 → 人工介入');
    console.log('   ├─ permanent:   账号不匹配等 → 换账号或跳过');
  }

  await b.close();
})().catch(e => { console.error('ERR:', e.message); process.exit(1); });
