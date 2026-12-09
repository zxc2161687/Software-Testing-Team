/**
 * wait-helper.js — Vue + Element Plus 组合等待辅助
 * 
 * 解决的问题：
 *  1. networkidle 只等网络结束，不等 Vue re-render + CSS 动画完成
 *  2. Element Plus 抽屉 enter-active 动画中，元素 attached 但不可交互
 *  3. Vue v-for 列表 key 变化后旧 locator 变 stale
 *  4. 同残留的 loading overlay 遮挡
 * 
 * 替代：单一的 networkidle 或 waitForTimeout
 * 用法：const { waitForElementReady, waitForVueStable } = require('./wait-helper')
 */
'use strict';

/**
 * 组合等待：让一个元素真正变成可交互状态
 * 
 * 三步走：
 *  1. （可选）等网络静默（重数据页面才需要）
 *  2. 等元素 attached + visible + enabled
 *  3. 额外检查：元素没被遮挡、没在 CSS transition 中、容器动画已结束
 * 
 * @param {import('playwright').Page} page
 * @param {string} selector        - CSS 选择器（.el-button:has-text("保存"):visible）
 * @param {object} [options]
 * @param {number} [options.timeout=30000]
 * @param {boolean} [options.waitNetwork=false]   - 先等 networkidle
 * @param {string} [options.container]            - 限定在某个容器内（如 '.el-drawer.open'）
 * @param {boolean} [options.waitStable=false]    - 等元素稳定（无 transition）
 */
async function waitForElementReady(page, selector, options = {}) {
  const timeout = options.timeout || 30000;
  const start = Date.now();

  // Step 1: 可选 —— 等网络静默
  if (options.waitNetwork) {
    try {
      await page.waitForLoadState('networkidle', { timeout });
    } catch (e) {
      // 网络超时不是致命问题，继续尝试找元素
    }
  }

  // Step 2: 找元素并等它可见
  let locator;
  if (options.container) {
    locator = page.locator(options.container).locator(selector).first();
  } else {
    locator = page.locator(selector).first();
  }

  try {
    await locator.waitFor({ state: 'visible', timeout });
  } catch (e) {
    throw new Error(`waitForElementReady: 元素不可见 — ${selector} | 耗时 ${Date.now() - start}ms | ${e.message}`);
  }

  // Step 3: 深度检查 —— 元素是否真正可交互
  try {
    await page.waitForFunction(
      (sel) => {
        // 可能在容器内或全局
        let el = document.querySelector(sel);
        if (!el) return false;
        
        // 递归向上找第一个匹配（因为 :has-text 不是原生选择器）
        // 如果是伪选择器，先找 base 再在 base 里过滤
        if (!el.matches(sel)) {
          el = document.querySelector(sel);
        }
        if (!el) return false;

        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        
        // 可见性检查
        if (rect.width === 0 || rect.height === 0) return false;
        if (style.visibility === 'hidden') return false;
        if (style.opacity === '0') return false;
        if (style.display === 'none') return false;
        
        // 不在 Element Plus 抽屉/对话框动画中
        const inTransition = el.closest('.el-drawer--enter-active, .el-drawer--leave-active, ' +
                                       '.el-dialog--enter-active, .el-dialog--leave-active, ' +
                                       '.el-message-box--enter-active');
        if (inTransition) return false;
        
        // 没有 loading overlay 遮挡
        const hasLoading = document.querySelector('.el-loading-mask:visible, .el-overlay.is-message-box .dialog-loading');
        if (hasLoading) return false;
        
        return true;
      },
      selector,
      { timeout }
    );
  } catch (e) {
    // 深度检查超时，元素可能仍然可交互，给个 warning 继续
    // （严格模式下可以 throw，但宽松模式下继续尝试 click）
  }

  return locator;
}

/**
 * 等 Vue 页面数据加载完成的通用套路
 * 
 * 示例实测 Vue + Element Plus 页面的三层异步：
 *   Layer 1: goto → Vue 路由解析 → 组件挂载（~500ms）
 *   Layer 2: mounted → API 请求 → 数据回来（~2000ms）
 *   Layer 3: 数据 → Vue re-render → Element Plus 动画完成（~300ms）
 * 
 * networkidle 只能保证 Layer 1+2，Layer 3 需要额外检查
 */
async function waitForVuePageReady(page, options = {}) {
  const {
    timeout = 30000,
    waitForTable = false,     // 是否需要等表格加载（有数据）
    waitForStatCards = false, // 是否需要等统计卡片数字
    expectedRows = 1,         // 期望表格至少有多少行
  } = options;

  // Layer 1+2: 等网络静默
  try {
    await page.waitForLoadState('networkidle', { timeout });
  } catch (e) {}

  // Layer 3: 等 Vue re-render 稳定（最多等 3s）
  try {
    await page.waitForFunction(() => {
      // 检查 loading overlay 是否消失
      const loading = document.querySelector('.el-loading-mask');
      if (loading && getComputedStyle(loading).display !== 'none') return false;
      
      // 检查 skeleton 是否消失（如果页面用了）
      const skeleton = document.querySelector('.el-skeleton');
      if (skeleton && getComputedStyle(skeleton).display !== 'none') return false;
      
      // 检查页面还在切换路由
      const routerView = document.querySelector('.router-view, .main-container');
      if (!routerView) return true;  // 还在初始加载，wait domcontentloaded 已经够用
      
      return true;
    }, { timeout: 3000 });
  } catch (e) {}

  // 额外的表格数据等待（避免 API 慢导致 0 行误判）
  if (waitForTable) {
    try {
      await page.waitForFunction(
        (min) => {
          const rows = document.querySelectorAll('.el-table__body-wrapper tbody tr');
          // 过滤掉"暂无数据"行
          const realRows = [...rows].filter(r => !r.querySelector('.el-table__empty-text'));
          return realRows.length >= min;
        },
        expectedRows,
        { timeout: 5000 }
      );
    } catch (e) {
      // 表格行数不够可能是真的没有数据，不一定是渲染问题
      // 交给上层判断（crud_verifier 或 UI 兜底）
    }
  }

  // 额外的统计卡片等待（确保 API 返回了数字）
  if (waitForStatCards) {
    try {
      await page.waitForFunction(() => {
        const numbers = document.querySelectorAll('.stat-card .stat-number, .dashboard-stat .number');
        if (numbers.length === 0) return true;  // 页面没统计卡片
        return [...numbers].every(n => !isNaN(parseInt(n.innerText, 10)));
      }, { timeout: 3000 });
    } catch (e) {}
  }
}

/**
 * 执行上下文重置（会话隔离）
 * 
 * "一次登录逐条跑"框架下，每跑完 N 条执行一次：
 *   - 关闭残留的抽屉/弹窗
 *   - 重置筛选条件（点"重置"按钮）
 *   - 重置 Tab 到第一个
 *   - 等待所有动画结束
 */
async function resetExecutionContext(page) {
  const actions = [
    // 关抽屉
    async () => {
      const closeBtns = await page.locator('.el-drawer.open .el-drawer__close-btn').all();
      for (const btn of closeBtns) {
        try { await btn.click({ timeout: 800 }); } catch (e) {}
      }
    },
    // 关对话框
    async () => {
      const closeBtns = await page.locator('.el-dialog:visible .el-dialog__headerbtn').all();
      for (const btn of closeBtns) {
        try { await btn.click({ timeout: 800 }); } catch (e) {}
      }
    },
    // 重置筛选（通用 "重置" 按钮）
    async () => {
      try {
        const resetBtn = page.locator('.filter-bar, .search-form').locator('.el-button:has-text("重置")').first();
        await resetBtn.click({ timeout: 1000 });
      } catch (e) {}
    },
    // Tab 回到第一个
    async () => {
      try {
        const firstTab = page.locator('.el-tabs__item').first();
        if (!(await firstTab.evaluate(el => el.classList.contains('is-active')))) {
          await firstTab.click({ timeout: 1000 });
        }
      } catch (e) {}
    },
  ];

  for (const fn of actions) {
    try { await fn(); } catch (e) {}
  }

  // 统一等一小段让动画收尾
  await page.waitForTimeout(300);
}

module.exports = {
  waitForElementReady,
  waitForVuePageReady,
  resetExecutionContext,
};
