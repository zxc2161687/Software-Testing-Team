/**
 * helpers/wait.js — 显式等待机制（机制化 R-009 / R-018）
 *
 * 铁律：
 * 1. 禁止 networkidle —— 长轮询页面会永久卡死（R-009）。
 * 2. 禁止把固定 sleep 作为唯一等待手段（R-018）—— 固定延时只能作为动画兜底，
 *    数据就绪必须由「元素出现 / 文本出现 / 请求完成」这类显式条件确认。
 */
const { getConfig } = require('../config');

const LOADING_SELECTORS = '.el-loading-mask, .el-skeleton, .el-loading-spinner';

function ms(value, fallback) {
  return typeof value === 'number' && value > 0 ? value : fallback;
}

/** 断言等待策略合法，networkidle 直接拒绝 */
function assertNoNetworkIdle(waitUntil) {
  if (waitUntil === 'networkidle') {
    throw new Error('[wait] 禁止使用 networkidle（R-009）：长轮询页面会卡死，请改用 domcontentloaded + 显式等待');
  }
  return waitUntil || 'domcontentloaded';
}

/**
 * 页面就绪：domcontentloaded + 关键元素出现 + loading 遮罩消失。
 * @param {Page} page
 * @param {Object} opts { critical: string|string[], timeout: number, waitUntil: string }
 */
async function waitReady(page, opts) {
  const o = opts || {};
  const cfg = getConfig();
  assertNoNetworkIdle(o.waitUntil);

  await page.waitForLoadState('domcontentloaded', { timeout: ms(o.timeout, cfg.timeouts.navigation_ms) });
  // load 只做短超时兜底，不因为个别静态资源阻塞
  try { await page.waitForLoadState('load', { timeout: 3000 }); } catch (_) {}

  const critical = o.critical || [];
  const list = Array.isArray(critical) ? critical : [critical];
  for (const sel of list) {
    if (!sel) continue;
    await page.locator(sel).first().waitFor({ state: 'visible', timeout: ms(o.timeout, cfg.timeouts.page_ms) });
  }

  // 等 loading 遮罩消失（Element Plus 常见）
  try {
    const mask = page.locator(LOADING_SELECTORS).filter({ visible: true }).first();
    if (await mask.count() > 0) {
      await mask.waitFor({ state: 'hidden', timeout: ms(o.timeout, cfg.timeouts.page_ms) });
    }
  } catch (_) {}
  return page;
}

/** goto + waitReady 的组合入口，统一替换脚本里的裸 page.goto */
async function gotoReady(page, url, opts) {
  const o = opts || {};
  const cfg = getConfig();
  const waitUntil = assertNoNetworkIdle(o.waitUntil);
  await page.goto(url, { waitUntil, timeout: ms(o.timeout, cfg.timeouts.navigation_ms) });
  return waitReady(page, o);
}

/** 等待指定文本可见（显式条件，禁止 sleep 替代） */
async function waitForText(page, text, timeout) {
  const cfg = getConfig();
  const t = ms(timeout, cfg.timeouts.wait_text_ms);
  await page.getByText(String(text), { exact: false }).first().waitFor({ state: 'visible', timeout: t });
  return true;
}

/** 等待表格出现真实数据行（R-018：结果全 0 先怀疑等待不足） */
async function waitForTableData(page, opts) {
  const o = opts || {};
  const cfg = getConfig();
  const table = o.table || cfg.selectors.table;
  const rowSel = o.row || cfg.selectors.table_row;
  const timeout = ms(o.timeout, cfg.timeouts.table_data_ms);

  await page.locator(table).first().waitFor({ state: 'visible', timeout });
  const deadline = Date.now() + timeout;
  let count = 0;
  while (Date.now() < deadline) {
    count = await page.locator(rowSel).count();
    if (count > 0) {
      const firstText = (await page.locator(rowSel).first().innerText().catch(() => '')) || '';
      if (!/暂无数据|无数据|No Data/i.test(firstText)) break;
    }
    await page.waitForTimeout(200); // 轮询间隔，不是固定 sleep；退出条件由显式数据检查决定
  }
  if (count === 0) throw new Error('[wait] 表格未渲染出数据行：' + rowSel + '（超时 ' + timeout + 'ms）');
  return count;
}

/** 等待所有可见弹窗关闭（R-011：残留弹窗干扰下一条用例） */
async function waitForDialogsClosed(page, timeout) {
  const cfg = getConfig();
  const t = ms(timeout, 5000);
  await page.keyboard.press('Escape').catch(() => {});
  const box = page.locator(cfg.selectors.dialog);
  if (await box.count() === 0) return true;
  try { await box.first().waitFor({ state: 'hidden', timeout: t }); } catch (_) {}
  return (await box.count()) === 0;
}

/** 写操作后等待请求完成（R-023 的辅助证据，不替代重新 goto 验证） */
async function waitForWriteSettled(page, opts) {
  const o = opts || {};
  const cfg = getConfig();
  const timeout = ms(o.timeout, cfg.timeouts.action_ms);
  if (o.urlPattern) {
    try {
      await page.waitForResponse(resp => {
        const u = resp.url();
        return typeof o.urlPattern === 'string' ? u.includes(o.urlPattern) : o.urlPattern.test(u);
      }, { timeout });
    } catch (_) {}
  }
  await page.waitForLoadState('domcontentloaded', { timeout: timeout }).catch(() => {});
  return true;
}

module.exports = {
  waitReady,
  gotoReady,
  waitForText,
  waitForTableData,
  waitForDialogsClosed,
  waitForWriteSettled,
  assertNoNetworkIdle
};
