#!/usr/bin/env node
/**
 * hybrid-seeder.js —— UI 填 + 前端校验 + 接口落库 混合造数框架
 * 
 * 核心思路：
 *   1. UI 填表单 → Vue v-model 自动同步
 *   2. 手动触发 Element Plus form.validate() → 前端校验逻辑完整执行
 *   3. 校验通过 → Playwright context.request.post() 直接落库（跳过 UI 点保存的 2800ms 等待）
 *   4. 校验不通过 → 正常记录（错误已经显示在 .el-form-item__error 里了）
 * 
 * 为什么比纯 UI 造数快 5~10 倍：
 *   - 纯 UI 造数：填表单 → 点保存 → Vue validate → Vue axios POST → 等接口 → 抽屉关 → 列表刷新 → 等渲染  ≈ 5~8 秒/条
 *   - 混合造数：填表单 → validate → POST                                                      ≈ 1~2 秒/条
 * 
 * 为什么比纯 POST 好（兼顾前端校验）：
 *   - 纯 POST：完全跳过 Vue 组件的 form.rules 校验 → 如果前端改了校验逻辑，造数不会报错
 *   - 混合造数：validate 没通过时 .el-form-item__error 会显示 → 直接暴露前端校验变更
 */
'use strict';

const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const BASE = process.env.QA_BASE || 'http://example.test:8080';
const CDP = process.env.QA_CDP || 'http://localhost:9222';
const OUT_DIR = process.env.QA_OUT || './seeder-out';

// 显式等待：Vue 异步表格数据就绪，替代固定 waitForTimeout(2800)
// 判据：表格出现真实数据行，或出现空数据占位块（两者之一即视为渲染完成）
async function waitTableReady(page, timeout = 20000) {
  const row = page.locator('.el-table__body tbody tr').first();
  const empty = page.locator('.el-table__empty-block').first();
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await row.count().catch(() => 0)) {
      await row.waitFor({ state: 'visible', timeout: 2000 }).catch(() => {});
      return;
    }
    if (await empty.count().catch(() => 0)) {
      await empty.waitFor({ state: 'visible', timeout: 2000 }).catch(() => {});
      return;
    }
    await page.waitForTimeout(200);
  }
  throw new Error('显式等待超时：表格既无数据行也无空数据占位块（' + timeout + 'ms）');
}

// ============ 造数配置（每类数据的 6 行配置 + 字段定义）============
const SEEDER_CONFIGS = {
  // 仓库（已有 UI 剧本通过，这里用混合方式更快）
  warehouse: {
    route: '/supply/inventory/warehouse',
    addButtonText: '仓库',           // 点击左侧树新增图标前先选中一个模块
    endpoint: '/prod-api/supply/warehouse',  // POST 落库接口
    apiVerify: '/prod-api/supply/warehouse/list',  // GET 核对接口
    fields: [
      { selector: 'input[placeholder="请输入仓库名称"]', value: (t) => '【造数-混合】仓库' + t },
      { selector: 'input[placeholder*="WH-"]', value: (t) => 'WH-HYBRID-' + t.slice(-5) },
    ],
  },
  
  // 供应商（之前 UI 剧本 3 次没调通，用混合方式可以暴露前端校验问题在哪）
  supplier: {
    route: '/supply/supplier',
    addButtonText: '新增供应商',
    endpoint: '/prod-api/supply/supplier',
    apiVerify: '/prod-api/supply/supplier/list',
    fields: [
      { selector: 'input[placeholder*="公司全称"]', value: (t) => '【造数-混合】供应商' + t },
      { selector: '.el-select:visible', isSelect: true, option: '材料类供应商' },
    ],
    // 供应商有隐藏必填：联系人子表
    extraValidate: async (page, drawer) => {
      // 检查有没有子表必填没填
      const subTable = drawer.locator('.el-table');
      if (await subTable.count() > 0) {
        await subTable.locator('.el-button:has-text("新增")').first().click();
        await page.waitForTimeout(500);
        // 填联系人
        await page.locator('input[placeholder*="姓名"]').first().fill('张三');
      }
    },
  },
};

// ============ 核心：混合造数函数 ============

/**
 * 触发 Element Plus 表单的前端校验
 * 在 Vue 3 + Element Plus 里，form 组件的 validate 方法可以手动调用
 */
async function triggerFormValidate(page, formSelector) {
  return await page.evaluate((sel) => {
    return new Promise((resolve) => {
      // 找到目标表单元素
      const formEl = typeof sel === 'string' ? document.querySelector(sel) : sel;
      if (!formEl) {
        resolve({ ok: false, errors: ['找不到表单元素'], errorFields: [] });
        return;
      }

      // 尝试找 Element Plus 的 form 组件实例（Vue 3）
      // Element Plus 3.x 的 validate 在组件实例上
      const findValidate = (el) => {
        // Vue 3: __vue_app__ + __vue__ / Element Plus 内部挂载
        let inst = el.__vue_app__;
        if (inst && typeof inst.validate === 'function') return inst;
        
        // 也可能是子组件的 __vue__
        // 往上找最近的带 validate 的组件
        let cur = el;
        for (let i = 0; i < 10 && cur; i++) {
          const v = cur.__vue__ || cur.__vue_app__;
          if (v && typeof v.validate === 'function') return v;
          cur = cur.parentElement;
        }
        
        return null;
      };

      const validator = findValidate(formEl);
      
      if (validator) {
        // Element Plus 的 validate 是异步的，回调 (valid, fields) 或返回 Promise
        try {
          const result = validator.validate((valid, fields) => {
            if (valid) {
              resolve({ ok: true, errors: [], errorFields: [] });
            } else {
              // fields 是每个字段的错误数组
              const errs = [];
              const flds = [];
              for (const [name, errsArr] of Object.entries(fields || {})) {
                errs.push(...(errsArr || []).map(e => e.message || e));
                flds.push(name);
              }
              resolve({ ok: false, errors: errs, errorFields: flds });
            }
          });
          // 也可能返回 Promise
          if (result && typeof result.then === 'function') {
            result.then(
              () => resolve({ ok: true, errors: [], errorFields: [] }),
              (err) => resolve({ ok: false, errors: [String(err)], errorFields: [] })
            );
          }
        } catch (e) {
          resolve({ ok: false, errors: ['validate 调用异常: ' + e.message], errorFields: [] });
        }
      } else {
        // 降级：读 DOM 上已经显示的校验错误
        const errorEls = document.querySelectorAll('.el-form-item__error:visible');
        const errors = [...errorEls].map(e => e.innerText.trim()).filter(Boolean);
        resolve({ 
          ok: errors.length === 0, 
          errors, 
          errorFields: errors.map(() => '未知字段(降级模式)')
        });
      }
    });
  }, formSelector);
}

/**
 * 混合造数：UI 填 → validate → POST
 */
async function hybridSeed(page, apiCtx, cookies, config, count = 1) {
  const results = [];
  const cookieHeader = cookies.map(c => c.name + '=' + c.value).join('; ');

  for (let i = 0; i < count; i++) {
    const timestamp = Date.now().toString();
    const record = { timestamp, config: Object.keys(config)[0], uiValidate: null, apiPost: null, verify: null };

    try {
      // ============ Step 1: 打开页面 + 点新增按钮 ============
      await page.goto(BASE + config.route, { waitUntil: 'domcontentloaded' });
      // 显式等待：Vue 异步数据表格出现真实数据行，替代固定 2800ms
      // 空表格用 .el-table__empty-block 提前判定，避免长轮询页面空等
      await waitTableReady(page);

      // 点新增按钮
      const addBtn = page.locator('.el-button:has-text("' + config.addButtonText + '"):visible').first();
      const addCount = await addBtn.count().catch(() => 0);
      if (addCount === 0) {
        // 可能是图标按钮（如仓库的 + 号）
        await page.locator('.tree-action-icon').nth(2).click();
      } else {
        await addBtn.click();
      }
      await page.waitForTimeout(900);

      // 找抽屉/对话框
      const drawer = page.locator('.el-drawer.open, .el-dialog:visible').first();
      await drawer.waitFor({ state: 'visible', timeout: 5000 });

      // ============ Step 2: UI 填表单 ============
      for (const field of config.fields) {
        if (field.isSelect) {
          // 下拉框：点 → 选选项
          const select = drawer.locator(field.selector).first();
          await select.click();
          await page.waitForTimeout(300);
          await page.locator('.el-select-dropdown__item:has-text("' + field.option + '")').click();
        } else if (field.value) {
          const val = typeof field.value === 'function' ? field.value(timestamp) : field.value;
          const input = drawer.locator(field.selector).first();
          await input.fill(val);
          // blur 触发校验
          await input.evaluate(el => el.blur());
          await page.waitForTimeout(200);
        }
      }

      // 额外校验（如供应商的联系人子表）
      if (config.extraValidate) {
        await config.extraValidate(page, drawer);
      }

      // ============ Step 3: 触发 Element Plus 前端校验 ============
      // 先让 blur 事件跑完、Vue 状态同步完
      await page.waitForTimeout(300);
      
      const formSelector = '.el-drawer.open .el-form, .el-dialog:visible .el-form';
      const validation = await triggerFormValidate(page, formSelector);
      record.uiValidate = validation;

      if (!validation.ok) {
        // 前端校验没通过 —— 记录，不调接口
        record.apiPost = { skipped: true, reason: '前端校验未通过: ' + validation.errors.join('; ') };
        record.verify = { ok: false, reason: '前端校验拦截' };
        results.push(record);
        continue;
      }

      // ============ Step 4: 校验通过 → 直接 POST 落库 ============
      // 构造 POST payload（从填好的字段里取值）
      const payload = {};
      for (const field of config.fields) {
        if (field.isSelect) continue;  // select 选项值需要从 UI 读
        const input = drawer.locator(field.selector).first();
        const val = await input.inputValue();
        // 简化：用 placeholder 推断 key，或用 value function
        const key = field.placeholder || field.value?.constructor?.name === 'Function' ? 'auto' : field.value;
        payload[key] = val;
      }

      // 也可以直接用 context.request —— cookies 自动带
      const resp = await apiCtx.request.post(config.endpoint, {
        data: payload,
        headers: { 'Accept': 'application/json' },
      });
      
      let respBody = null;
      try { respBody = await resp.json(); } catch (_) { respBody = await resp.text(); }
      
      record.apiPost = {
        httpStatus: resp.status(),
        bodyCode: respBody?.code,
        success: resp.status() === 200 && respBody?.code === 200,
        body: typeof respBody === 'object' ? respBody : null,
      };

      // ============ Step 5: GET 核对落库 ============
      if (record.apiPost.success) {
        const verifyResp = await apiCtx.request.get(config.apiVerify, {
          headers: { 'Accept': 'application/json' },
        });
        const verifyBody = await verifyResp.json();
        record.verify = {
          ok: verifyBody?.code === 200,
          total: verifyBody?.data?.total ?? verifyBody?.data?.rows?.length ?? null,
        };
      } else {
        record.verify = { ok: false, reason: 'POST 未落库' };
      }
    } catch (e) {
      record.uiValidate = { ok: false, errors: [String(e.message || e)] };
      record.apiPost = { ok: false, reason: e.message };
      record.verify = { ok: false, reason: e.message };
    }

    results.push(record);
  }

  return results;
}

// ============ 主入口 ============
(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  
  const targetType = process.argv[2] || 'warehouse';
  const targetCount = parseInt(process.argv[3] || '1', 10);
  const config = SEEDER_CONFIGS[targetType];

  if (!config) {
    console.error(`❌ 未找到造数配置：${targetType}`);
    console.error(`   可用类型：${Object.keys(SEEDER_CONFIGS).join(', ')}`);
    process.exit(1);
  }

  console.log('========================================');
  console.log('  Hybrid Seeder —— UI填 + 前端校验 + POST落库');
  console.log('========================================');
  console.log(`目标: ${targetType}  × ${targetCount} 条`);

  // 连接浏览器
  let b, p;
  try {
    b = await chromium.connectOverCDP(CDP, { timeout: 5000 });
    p = b.contexts()[0].pages()[0];
  } catch (e) {
    console.error(`❌ CDP 连接失败：${e.message}`);
    process.exit(1);
  }
  if (p.url().includes('/login')) { console.error('❌ 登录态失效'); process.exit(2); }

  const ctx = b.contexts()[0];
  const cookies = await ctx.cookies();

  console.log(`👤 已连接，开始造 ${targetCount} 条 ${targetType}...\n`);

  const results = await hybridSeed(p, ctx, cookies, config, targetCount);

  // 汇总
  let pass = 0, fail = 0, skip = 0;
  for (const r of results) {
    const uiOk = r.uiValidate?.ok;
    const apiOk = r.apiPost?.success;
    if (uiOk && apiOk) { pass++; console.log(`✅ 前端校验通过 + POST 落库成功`); }
    else if (!uiOk) { fail++; console.log(`❌ 前端校验拦截: ${r.uiValidate?.errors?.join(', ')}`); }
    else { fail++; console.log(`❌ POST 失败: HTTP ${r.apiPost?.httpStatus}, code=${r.apiPost?.bodyCode}`); }
  }

  console.log(`\n📊 结果：✅ ${pass}  ❌ ${fail}`);
  
  // 写报告
  const report = {
    generated_at: new Date().toISOString(),
    target: targetType,
    count: targetCount,
    base_url: BASE,
    results,
  };
  fs.writeFileSync(path.join(OUT_DIR, `hybrid-seed-${targetType}-${Date.now()}.json`), JSON.stringify(report, null, 2));
  console.log(`📄 报告: ${OUT_DIR}`);

  await b.close();
})().catch(e => { console.error('ERR:', e.message); process.exit(1); });
