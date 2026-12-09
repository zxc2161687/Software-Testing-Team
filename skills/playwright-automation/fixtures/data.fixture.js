/**
 * fixtures/data.fixture.js — 造数 fixture（机制化 R-019 / R-021 / R-022）
 *
 * 策略：优先接口造数（仅造数/清理，严禁用于业务功能验证 —— UI 红线不变）；
 * 接口不可用则降级为模板化 UI 造数（按必填项清单逐项填写并自检）。
 * 所有造数对象强制带配置中的造数前缀（data_prefix），登记台账，不自动删除（R-022）。
 * 状态流转测试必须「一对象一流转」，禁止复用终态对象（R-019）。
 */
const fs = require('fs');
const path = require('path');
const { getConfig, resolvePath, getRequiredFields } = require('../config');
const { formFieldByLabel, confirmDialog, visibleFirst } = require('../helpers/selectors');
const { assertFormReady } = require('../helpers/assert');
const { waitForText } = require('../helpers/wait');

const ledger = [];
const FINAL_STATES = ['已终止', '已淘汰', '已完成', '已作废', '已关闭', '已取消'];

/** 写操作前前缀校验（R-022） */
function assertSeededPrefix(name, opts) {
  const cfg = getConfig();
  const prefix = (opts && opts.prefix) || cfg.data_prefix;
  const s = String(name == null ? '' : name);
  if (s.indexOf(prefix) !== 0) {
    throw new Error('[seed] 对象名必须以「' + prefix + '」开头（R-022），实际：' + s);
  }
  return s;
}

/** 登记造数台账（内存 + 可选归档文件） */
function register(record) {
  const cfg = getConfig();
  const entry = Object.assign({
    createdAt: new Date().toISOString(),
    prefixed: true,
    status: '新建',
    reusable: true
  }, record);
  assertSeededPrefix(entry.name);
  ledger.push(entry);
  const file = resolvePath((cfg.paths.seed_ledger) || 'out/seed-ledger.json');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let all = [];
    if (fs.existsSync(file)) all = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(all)) all = [];
    all.push(entry);
    fs.writeFileSync(file, JSON.stringify(all, null, 2), 'utf8');
  } catch (_) {}
  return entry;
}

function getLedger(filter) {
  if (!filter) return ledger.slice();
  return ledger.filter(function (r) { return Object.keys(filter).every(function (k) { return r[k] === filter[k]; }); });
}

function isFinalState(state) {
  return FINAL_STATES.some(function (s) { return String(state || '').indexOf(s) >= 0; });
}

/** 从 auth 文件提取造数接口调用所需的 cookie 与 token */
function authHeaders(opts) {
  const cfg = getConfig();
  const o = opts || {};
  const file = resolvePath(o.authFile || cfg.auth_file);
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const cookies = (state.cookies || []).map(function (c) { return c.name + '=' + c.value; }).join('; ');
  let token = '';
  (state.origins || []).forEach(function (origin) {
    (origin.localStorage || []).forEach(function (kv) {
      if (kv.name === cfg.auth.token_storage_key) token = kv.value;
    });
  });
  const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
  if (cookies) headers['Cookie'] = cookies;
  if (token) headers['Authorization'] = 'Bearer ' + token;
  return headers;
}

/**
 * 通用接口造数（仅造数/清理，禁止用于验证业务功能）。
 * 接口未启用或调用失败时抛出，调用方自动降级为 UI 造数。
 */
async function apiSeed(apiPath, payload, opts) {
  const cfg = getConfig();
  const o = opts || {};
  if (!cfg.api.enabled || !cfg.api.seed_base_url) {
    throw new Error('[seed] 接口造数未启用（config/env.json api.enabled=false），降级 UI 造数');
  }
  const url = String(cfg.api.seed_base_url).replace(/\/+$/, '') + '/' + String(apiPath).replace(/^\/+/, '');
  const method = o.method || 'POST';
  const resp = await fetch(url, {
    method: method,
    headers: Object.assign(authHeaders(o), o.headers || {}),
    body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(payload || {})
  });
  if (!resp.ok) throw new Error('[seed] 接口造数失败 ' + method + ' ' + url + ' -> HTTP ' + resp.status);
  const text = await resp.text();
  try { return JSON.parse(text); } catch (_) { return text; }
}

/** 模板化 UI 造数：按必填清单逐项填写，提交前自检（R-021） */
async function seedViaUI(page, formName, values, opts) {
  const o = opts || {};
  const required = getRequiredFields(formName);
  if (!page) throw new Error('[seed] UI 造数需要传入 page（opts.page）');
  await assertFormReady(page, formName, values, { fields: required });

  for (const field of required) {
    const v = values[field];
    if (v == null || String(v).trim() === '') continue;
    // 嵌套字段如「物料行.物料名称」按最后一段 label 定位
    const label = String(field).split('.').pop();
    const input = formFieldByLabel(page, label, { scope: o.scope });
    if (await input.count() === 0) continue;
    await input.fill(String(v)).catch(function () {});
  }
  if (o.screenshot) await page.screenshot({ path: o.screenshot });
  const save = o.saveSelector
    ? page.locator(o.saveSelector).filter({ visible: true }).first()
    : visibleFirst(page, 'button:has-text("保存"), button:has-text("提交"), button:has-text("确定")');
  await save.click();
  if (o.successText) await waitForText(page, o.successText, o.timeout);
  else if (o.confirmText) await confirmDialog(page, o.confirmText);
  return { via: 'ui', values: values };
}

/**
 * 统一造数入口：接口优先，失败自动降级 UI（保持 UI 红线：接口不参与验证）
 */
async function seed(formName, overrides, opts) {
  const cfg = getConfig();
  const o = opts || {};
  const name = String((overrides && overrides.name) || cfg.data_prefix + formName + '-' + Date.now());
  assertSeededPrefix(name, o);
  const payload = Object.assign({}, overrides || {}, { name: name });

  let result;
  let via = 'api';
  try {
    const apiPath = o.apiPath || (cfg.api.endpoints && cfg.api.endpoints[formName]);
    if (!apiPath) throw new Error('[seed] 未配置 ' + formName + ' 的造数接口路径');
    result = await apiSeed(apiPath, payload, o);
  } catch (e) {
    via = 'ui';
    result = await seedViaUI(o.page, formName, payload, o);
  }
  const id = (result && (result.id || result.data && result.data.id)) || (overrides && overrides.id) || '';
  return register({ type: formName, name: name, id: id, via: via, payload: payload, result: result, purpose: o.purpose || '' });
}

function seedSupplier(overrides, opts) { return seed('supplier', overrides, opts); }
function seedProject(overrides, opts) { return seed('project', overrides, opts); }
function seedPurchaseRequest(overrides, opts) { return seed('purchase_request', overrides, opts); }
function seedPurchaseOrder(overrides, opts) { return seed('purchase_order', overrides, opts); }
function seedInquiry(overrides, opts) { return seed('inquiry', overrides, opts); }
function seedInventory(overrides, opts) { return seed('inventory', overrides, opts); }

/** 取一个可流转的新对象：终态对象一律不复用（R-019） */
function pickReusable(type, filter) {
  const rows = getLedger(Object.assign({ type: type }, filter || {}));
  const usable = rows.filter(function (r) { return !isFinalState(r.status) && r.reusable !== false; });
  if (!usable.length) throw new Error('[seed] 没有可复用的 ' + type + ' 造数对象（R-019：请为每条流转链路单独造数）');
  return usable[0];
}

/** 标记对象为终态，防止后续复用（R-019） */
function markFinal(name, status) {
  const row = ledger.filter(function (r) { return r.name === name; })[0];
  if (!row) throw new Error('[seed] 台账中不存在对象：' + name);
  row.status = status || '已终止';
  row.reusable = false;
  return row;
}

/** 清理仅允许显式调用；默认不删除造数（R-022） */
async function cleanup(record, opts) {
  if (!opts || opts.confirm !== true) {
    throw new Error('[seed] 清理需显式 opts.confirm=true（R-022：默认保留造数，不自动删除）');
  }
  const o = opts || {};
  const pathname = o.apiPath || (getConfig().api.endpoints && getConfig().api.endpoints[record.type]);
  if (!pathname) throw new Error('[seed] 未配置清理接口路径，跳过');
  return apiSeed(pathname + '/' + encodeURIComponent(record.id), {}, { method: 'DELETE' });
}

module.exports = {
  apiSeed,
  seed,
  seedSupplier,
  seedProject,
  seedPurchaseRequest,
  seedPurchaseOrder,
  seedInquiry,
  seedInventory,
  assertSeededPrefix,
  getLedger,
  pickReusable,
  markFinal,
  cleanup,
  seedViaUI,
  isFinalState
};
