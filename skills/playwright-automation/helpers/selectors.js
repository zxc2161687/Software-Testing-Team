/**
 * helpers/selectors.js — 元素定位 helper（机制化 R-001 / R-005 / R-006 / R-008 / R-010）
 *
 * 原则：用例只写语义，不写裸 selector。
 * - testid 优先，降级链可配置
 * - dialog 必须按标题文本定位，禁止 querySelector 取第一个（R-010）
 * - 多实例按钮必须 filter({visible:true}).first()（R-005）
 * - Element Plus 下拉/级联/弹窗文案差异由 helper 吸收（R-005/R-006/R-008）
 */
const { getConfig } = require('../config');

/** testid 降级链：被测系统暂未加 data-testid 时按此顺序尝试 */
const TESTID_FALLBACK = ['[data-testid="{id}"]', '[data-test="{id}"]', '[data-id="{id}"]', '#{id}', '[name="{id}"]'];

function toRegExp(text) {
  if (text instanceof RegExp) return text;
  return new RegExp(String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

/**
 * testid 优先定位。
 * 用法：byTestId(page, 'project-name-input') 或 byTestId('project-name-input')(page)
 */
async function byTestId(scopeOrId, id, opts) {
  async function make(scope) {
    const cfg = getConfig();
    const o = opts || {};
    const chain = o.fallback || cfg.testid_fallback || TESTID_FALLBACK;
    const selectors = ['[data-testid="{id}"]'].concat(chain.filter(s => s.indexOf('data-testid') === -1));
    for (const tpl of selectors) {
      const sel = tpl.replace(/\{id\}/g, id);
      const loc = scope.locator(sel).filter({ visible: true }).first();
      // count() 是异步的，必须 await；为 0 才降级，避免误判尚未渲染的元素
      if (await loc.count() > 0) return loc;
    }
    return scope.locator('[data-testid="{id}"]'.replace('{id}', id)).first();
  }
  if (typeof scopeOrId === 'string') return make;
  return make(scopeOrId);
}

/** 取当前可见的 dialog / drawer 列表，绝不返回隐藏的常驻 dialog（R-010） */
function visibleDialogs(page) {
  const cfg = getConfig();
  return page.locator(cfg.selectors.dialog);
}

/** 按标题文本定位可见弹窗，禁止裸 querySelector（R-010） */
async function dialogByTitle(page, title, opts) {
  const o = opts || {};
  const regex = toRegExp(title);
  const dialogs = visibleDialogs(page);
  const n = await dialogs.count();
  for (let i = 0; i < n; i++) {
    const d = dialogs.nth(i);
    if (!(await d.isVisible().catch(() => false))) continue;
    const text = (await d.innerText().catch(() => '')) || '';
    if (regex.test(text)) return d;
  }
  if (o.optional) return null;
  throw new Error('[selectors] 未找到标题含「' + title + '」的可见弹窗（共 ' + n + ' 个 dialog，R-010 禁止取第一个）');
}

/** 多实例元素只取可见的第一个（R-005） */
function visibleFirst(scope, selector, opts) {
  const o = opts || {};
  const loc = scope.locator(selector).filter({ visible: true });
  return o.index == null ? loc.first() : loc.nth(o.index);
}

/**
 * Element Plus 下拉选择。吸收「全部XX / 请选择XX」等文案差异（R-005）。
 * @param {Page} page
 * @param {string} label 表单 label 文本或下拉内占位文案
 * @param {string|RegExp} value 要选择的选项文本
 */
async function selectByLabel(page, label, value, opts) {
  const cfg = getConfig();
  const o = opts || {};
  const regex = toRegExp(label);
  const selects = page.locator('.el-select').filter({ visible: true });
  const n = await selects.count();
  let target = null;
  for (let i = 0; i < n; i++) {
    const s = selects.nth(i);
    const text = ((await s.innerText().catch(() => '')) || '');
    const placeholder = (await s.locator('input').first().getAttribute('placeholder').catch(() => '')) || '';
    if (regex.test(text) || regex.test(placeholder)) { target = s; break; }
  }
  if (!target) {
    throw new Error('[selectors] 未找到 label 含「' + label + '」的可见下拉（共 ' + n + ' 个）');
  }
  await target.click();
  const items = page.locator(cfg.selectors.select_dropdown_item);
  if (value == null) return items;
  const itemRegex = toRegExp(value);
  const m = await items.count();
  for (let i = 0; i < m; i++) {
    const it = items.nth(i);
    if (!(await it.isVisible().catch(() => false))) continue;
    if (itemRegex.test((await it.innerText().catch(() => '')) || '')) {
      await it.click();
      return it;
    }
  }
  throw new Error('[selectors] 下拉「' + label + '」中未找到选项「' + value + '」');
}

/**
 * Element Plus 三级级联选择。面板渲染在 body 浮层，不在 dialog 内（R-006）。
 * @param {Page} page
 * @param {string[]} values 省/市/区（或更多级）文本数组
 */
async function cascaderSelect(page, values, opts) {
  const cfg = getConfig();
  const o = opts || {};
  if (!Array.isArray(values) || values.length === 0) throw new Error('[selectors] cascaderSelect 需要非空 values[]');

  const trigger = o.trigger
    ? page.locator(o.trigger).filter({ visible: true }).first()
    : page.locator('.el-cascader').filter({ visible: true }).first();
  await trigger.click();

  const panel = page.locator(cfg.selectors.cascader_panel).first();
  await panel.waitFor({ state: 'visible', timeout: o.timeout || cfg.timeouts.action_ms });

  for (let level = 0; level < values.length; level++) {
    const menu = panel.locator(cfg.selectors.cascader_menu).nth(level);
    await menu.waitFor({ state: 'visible', timeout: o.timeout || cfg.timeouts.action_ms });
    const nodes = menu.locator(cfg.selectors.cascader_node).filter({ visible: true });
    const m = await nodes.count();
    const want = toRegExp(values[level]);
    let hit = false;
    for (let i = 0; i < m; i++) {
      const node = nodes.nth(i);
      const text = (await node.innerText().catch(() => '')) || '';
      if (!want.test(text)) continue;
      await node.click();
      hit = true;
      break;
    }
    if (!hit) throw new Error('[selectors] 级联第 ' + (level + 1) + ' 级未找到「' + values[level] + '」');
    if (level < values.length - 1) {
      // 等下一级菜单展开，避免选到错误级别（R-006）
      await panel.locator(cfg.selectors.cascader_menu).nth(level + 1)
        .waitFor({ state: 'visible', timeout: o.timeout || cfg.timeouts.action_ms }).catch(() => {});
    }
  }
  return values;
}

/** 行内按钮精确定位：先限定行，再按文案过滤（R-005 多实例） */
function rowButton(rowLocator, text, opts) {
  const o = opts || {};
  const base = rowLocator.locator('button, a, .el-button').filter({ visible: true });
  return o.exact ? base.filter({ hasText: toRegExp('^' + text + '$') }).first()
                 : base.filter({ hasText: toRegExp(text) }).first();
}

/** 确认弹窗按钮：候选文案依次尝试，兼容「确定/确认/确认生成/提交」（R-008） */
async function confirmDialog(page, candidates, opts) {
  const cfg = getConfig();
  const o = opts || {};
  const texts = Array.isArray(candidates) ? candidates : (candidates ? [candidates] : ['确认', '确定', '提交', '确认生成']);
  let box = o.title ? await dialogByTitle(page, o.title, { optional: true }) : null;
  if (!box) {
    const boxes = visibleDialogs(page);
    const n = await boxes.count();
    for (let i = 0; i < n; i++) {
      if (await boxes.nth(i).isVisible().catch(() => false)) { box = boxes.nth(i); break; }
    }
  }
  if (!box) throw new Error('[selectors] 未找到可见确认弹窗（R-008）');
  const buttons = box.locator('button').filter({ visible: true });
  const m = await buttons.count();
  for (const t of texts) {
    const re = toRegExp(t);
    for (let i = 0; i < m; i++) {
      const b = buttons.nth(i);
      if (re.test(((await b.innerText().catch(() => '')) || '').trim())) {
        await b.click();
        return { text: t, box };
      }
    }
  }
  const dump = await box.innerText().catch(() => '');
  throw new Error('[selectors] 确认弹窗未找到候选按钮 ' + texts.join('/') + '；弹窗内容：' + String(dump).slice(0, 200));
}

/** 按表头文字定位列索引，禁止硬编码列号（R-001） */
async function tableColumnIndex(page, header, opts) {
  const o = opts || {};
  const table = page.locator(o.table || getConfig().selectors.table).first();
  const heads = table.locator('th, .el-table__header th, .el-table__cell');
  const m = await heads.count();
  const re = toRegExp(header);
  for (let i = 0; i < m; i++) {
    const text = ((await heads.nth(i).innerText().catch(() => '')) || '').trim();
    if (text && re.test(text)) return i;
  }
  throw new Error('[selectors] 未找到表头「' + header + '」（禁止硬编码列号，R-001）');
}

/** 按 label 文本定位表单控件（R-021 必填项自检使用） */
function formFieldByLabel(page, label, opts) {
  const o = opts || {};
  const scope = o.scope || page;
  const item = scope.locator('.el-form-item').filter({ hasText: toRegExp(label) }).filter({ visible: true }).first();
  return item.locator('input, textarea, .el-select, .el-cascader').first();
}

/** 采集表单校验错误文案（R-021：提交失败时快速定位缺失项） */
async function collectFormErrors(page) {
  const errs = page.locator('.el-form-item__error').filter({ visible: true });
  const n = await errs.count();
  const out = [];
  for (let i = 0; i < n; i++) out.push(((await errs.nth(i).innerText().catch(() => '')) || '').trim());
  return out.filter(Boolean);
}

module.exports = {
  TESTID_FALLBACK,
  byTestId,
  visibleDialogs,
  dialogByTitle,
  visibleFirst,
  selectByLabel,
  cascaderSelect,
  rowButton,
  confirmDialog,
  tableColumnIndex,
  formFieldByLabel,
  collectFormErrors
};
