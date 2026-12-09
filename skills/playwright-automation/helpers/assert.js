/**
 * helpers/assert.js — 结果判定 helper（机制化 R-001 / R-021 / R-023）
 *
 * 铁律：
 * 1. 筛选类断言必须校验「结果集内容」，禁止「页面文本包含某字符串」的弱断言（R-001）。
 * 2. 列索引必须按表头文字定位，禁止硬编码列号（R-001）。
 * 3. 写操作后必须重新 goto 页面验证，禁止读当前页面的缓存假象（R-023）。
 */
const { getConfig } = require('../config');
const { gotoReady, waitForTableData } = require('./wait');
const { tableColumnIndex, collectFormErrors } = require('./selectors');

function toRegExp(text) {
  if (text instanceof RegExp) return text;
  return new RegExp(String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

/**
 * 类型化断言：支持 string/includes/regex/number/boolean。
 * @param {*} actual 实际值（通常是页面读到的文本）
 * @param {*} expected 期望值；RegExp 按正则匹配，number 按数值相等
 */
function assertResultText(actual, expected, opts) {
  const o = opts || {};
  const label = o.label || '结果文本';
  let pass = false;
  if (expected instanceof RegExp) pass = expected.test(String(actual));
  else if (typeof expected === 'number') pass = Number(actual) === expected;
  else if (typeof expected === 'boolean') pass = Boolean(actual) === expected;
  else if (o.exact) pass = String(actual).trim() === String(expected).trim();
  else pass = String(actual).indexOf(String(expected)) >= 0;
  if (!pass) {
    throw new Error('[assert] ' + label + '不符合预期：实际=' + JSON.stringify(actual) + ' 期望=' + String(expected));
  }
  return { pass: true, actual: actual, expected: expected };
}

/**
 * 筛选结果集断言：按表头定位列，逐行校验单元格内容（R-001）。
 * 用法：assertFilterResult(page, tableSelector, '业务类型', '采购入库')
 */
async function assertFilterResult(page, tableSelector, colHeader, expectedValue, opts) {
  const o = opts || {};
  const cfg = getConfig();
  const table = page.locator(tableSelector || cfg.selectors.table).first();
  await table.waitFor({ state: 'visible', timeout: o.timeout || cfg.timeouts.page_ms });
  await waitForTableData(page, { table: tableSelector || cfg.selectors.table, row: o.row || cfg.selectors.table_row, timeout: o.timeout });

  const col = await tableColumnIndex(page, colHeader, { table: tableSelector || cfg.selectors.table });
  const rows = table.locator(o.row || cfg.selectors.table_row);
  const n = await rows.count();
  if (n === 0) throw new Error('[assert] 筛选后结果集为空，无法校验（R-001）');

  const values = [];
  const re = expectedValue instanceof RegExp ? expectedValue : toRegExp(expectedValue);
  for (let i = 0; i < n; i++) {
    const cell = rows.nth(i).locator('td, .el-table__cell').nth(col);
    const text = ((await cell.innerText().catch(() => '')) || '').trim();
    values.push(text);
    if (!re.test(text) && !o.allowEmpty) {
      throw new Error('[assert] 筛选结果第 ' + (i + 1) + ' 行「' + colHeader + '」列=' + JSON.stringify(text) +
        '，期望匹配 ' + String(expectedValue) + '（R-001：必须校验结果集内容）');
    }
  }
  return { pass: true, rows: n, column: col, values: values };
}

/** 写操作后重新打开页面验证（R-023），并可附加双重证据检查 */
async function verifyAfterWrite(page, url, checks, opts) {
  const o = opts || {};
  const cfg = getConfig();
  const target = String(url || page.url());
  const cacheBust = o.cacheBust !== false;
  const sep = target.indexOf('?') >= 0 ? '&' : '?';
  const freshUrl = cacheBust ? target + sep + '_verify=' + Date.now() : target;

  await gotoReady(page, freshUrl, { critical: o.critical || [], timeout: o.timeout });
  const results = [];
  for (const check of (checks || [])) {
    if (check.type === 'text') {
      const actual = await page.locator(check.selector || 'body').first().innerText().catch(() => '');
      results.push(Object.assign({ type: 'text' }, assertResultText(actual, check.expected, { label: check.label, exact: check.exact })));
    } else if (check.type === 'filter') {
      results.push(Object.assign({ type: 'filter' }, await assertFilterResult(page, check.table, check.header, check.expected, check)));
    } else if (check.type === 'count') {
      const actual = await page.locator(check.selector).count();
      results.push(Object.assign({ type: 'count' }, assertResultText(actual, check.expected, { label: check.label || '元素数量' })));
    } else if (check.type === 'url') {
      const actual = page.url();
      results.push(Object.assign({ type: 'url' }, assertResultText(actual, check.expected, { label: check.label || 'URL' })));
    } else {
      throw new Error('[assert] 未知检查类型：' + check.type);
    }
  }
  return { pass: true, url: freshUrl, checks: results };
}

/** 提交前必填项自检 + 提交失败时采集错误文案（R-021） */
async function assertFormReady(page, formName, values, opts) {
  const o = opts || {};
  const cfg = getConfig();
  const required = o.fields || (cfg.required_fields && cfg.required_fields[formName]) || [];
  const missing = [];
  for (const f of required) {
    const v = values && values[f];
    if (v == null || String(v).trim() === '') missing.push(f);
  }
  if (missing.length) {
    throw new Error('[assert] 表单 ' + formName + ' 缺少必填项：' + missing.join('、') + '（R-021）');
  }
  const errs = await collectFormErrors(page);
  if (errs.length && o.failOnVisibleErrors) {
    throw new Error('[assert] 表单存在校验错误：' + errs.join('；'));
  }
  return { pass: true, required: required, formErrors: errs };
}

module.exports = {
  assertResultText,
  assertFilterResult,
  verifyAfterWrite,
  assertFormReady
};
