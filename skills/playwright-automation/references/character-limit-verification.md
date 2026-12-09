# 字符限制 UI 自动化核对标准片段（V1.9 专项）

> 用途：执行/验证含「最大 N 字符」限制的字段时，用 Playwright 在**真实 UI** 上核对输入框 `maxlength`
> 与 PRD 上限是否一致，并实测超限输入被拦截。配合 `test-execution-verifier/references/anti-cheat-checklist.md` 第六点五节使用。
> 背景：0539/0540/0541/0542/0121/0683/0685 等 BUG 均为"PRD 写了上限、实际限制更宽或无限制"。

## 0. V3.3 UI 红线（必须遵守）

- 所有前置数据、弹窗打开、输入、提交均由 `page.fill()` / `page.click()` 等**真实 UI 动作**完成；
- 用例步骤内禁止写接口；查询类用例可在 setup 层用 `POST`/`PUT` 造前置数据（须台账+前缀）；接口仅 `GET` 辅助断言；
- `page.evaluate()` **只用于读取 DOM 属性/文本做断言**，禁止用它写 `.value`、派发 input 事件、改 DOM 状态；
- `passed` 必须有 UI 可见变化命中预期（输入被截断 / 超限提示 Toast / 保存后回显）；仅"页面可达"或"接口 200"不得判通过。

## 1. 前置：定位器必须先发现并确认唯一

历史教训：0540 因泛化点击「新增」导致定位失败、`maxlength=null`，与首轮 PASS 结论冲突。
**先用 snapshot 发现真实选择器，再写死到脚本中；读取属性前断言定位器命中且仅命中 1 个元素。**

```bash
node scripts/browser.js goto http://<host>/<route> snapshot
```

```js
// 定位器必须唯一，否则读数不可信
const box = page.getByLabel('供应商名称');
await expect(box).toHaveCount(1); // 0 或 >1 直接失败，禁止继续
```

## 2. 标准片段 A：读取 maxlength 并与 PRD 上限比对（只读）

```js
const { chromium } = require('playwright');
const { expect } = require('@playwright/test');

// PRD「边界与限制」表逐行录入：字段名 → 上限 N
const LIMITS = [
  { label: '供应商名称', max: 100 },
  { label: '项目名称',   max: 100 },
  { label: '项目备注',   max: 500 },
  { label: '发票抬头',   max: 20  },
  { label: '发票内容',   max: 100 },
  { label: '发票备注',   max: 100 },
  { label: '品牌简称',   max: 20  },
  { label: '物料关键词', max: 100 },
  { label: '物料备注',   max: 200 },
];

async function checkMaxlength(page, { label, max }) {
  const box = page.getByLabel(label);
  await expect(box, `${label} 定位器`).toHaveCount(1);

  // evaluate 仅读 DOM 属性，无任何写操作
  const raw = await box.getAttribute('maxlength'); // null 表示未设置
  const actual = raw === null ? null : Number(raw);
  console.log(`${label}: maxlength=${raw} / PRD上限=${max}`);
  expect(actual, `${label} 的 maxlength 应与 PRD 上限一致`).toBe(max);
}

// 在打开对应新增/编辑弹窗后逐字段调用
await page.getByRole('button', { name: '新增' }).click(); // 按钮文案写死，不泛化
for (const item of LIMITS) await checkMaxlength(page, item);
```

CLI 快速核对（等价只读，适合临时排查）：

```bash
node scripts/browser.js eval "document.querySelector('input[name=supplierName]').getAttribute('maxlength')"
```

## 3. 标准片段 B：超限输入实测（上限 / 上限+1）

两种实现形态都要覆盖：**DOM 层 maxlength 截断** 与 **JS 校验拦截提示**。

```js
async function verifyOverLimit(page, { label, max, toastText }) {
  const box = page.getByLabel(label);
  await expect(box).toHaveCount(1);

  // ① 上限 N：应完整录入、可保存、回显完整
  const atLimit = '测'.repeat(max);
  await box.fill(atLimit);
  expect((await box.inputValue()).length, `${label} 上限值应完整录入`).toBe(max);

  // ② 上限+1：真实 UI 输入，观察是"截断"还是"提示拦截"
  await box.fill('测'.repeat(max + 1));
  const value = await box.inputValue();
  const valueLen = value.length;
  const truncated = valueLen === max;                 // DOM maxlength 截断形态
  const fullOver  = valueLen === max + 1;             // JS 校验形态：先录入后拦截

  await page.getByRole('button', { name: '保存' }).click();

  if (truncated) {
    // 截断形态：保存成功且落库值为 N，未产生超限数据
    await expect(page.getByText('保存成功')).toBeVisible();
    console.log(`${label}: 上限+1 被 DOM 截断至 ${max}，PASS`);
  } else if (fullOver) {
    // JS 校验形态：必须出现具体提示文案，且未落库
    await expect(page.getByText(toastText, { exact: false })).toBeVisible();
    console.log(`${label}: 上限+1 被提示拦截，PASS`);
  } else {
    throw new Error(`${label}: 上限+1 行为异常（valueLen=${valueLen}），判 blocked`);
  }
}
```

> **注意**：`fill()` 在部分浏览器/组件上会绕过 `maxlength`。因此**不要只靠"填不进去"判断**，
> 必须回读 `inputValue()` 的长度并结合保存后的 UI 结果判定；需要模拟逐字录入时用 `type()`：
> `await box.pressSequentially('测'.repeat(max + 1), { delay: 1 });`

多字段逐字段调用，禁止用一个字段的结论代表全部：

```js
for (const item of LIMITS) await verifyOverLimit(page, { ...item, toastText: `最多输入${item.max}个字符` });
```

无 `maxlength` 属性（纯 JS 校验 / 富文本组件）时：`checkMaxlength` 会失败，改为记录
"无 maxlength 属性，依赖 JS 校验"，并**必须**完成片段 B 的 N+1 实测与提示文案截图，否则标 blocked。

## 3.5 证据来源绑定（建议 13）

读取 maxlength 与实测超限提示时，实测值必须标注 DOM 来源选择器，禁止从页面其他区域旁证：

```
实测值 | source_selector | captured_at
示例：maxlength=100 | .el-form-item:has-text('供应商名称') input | 2026-11-30T10:05:00+08:00
```

- TC-PM-0230 反面案例：下拉未展开却把顶部标签计数 5 项当作枚举选项——来源区域错误，结论无效；
- 记录到证据目录（`check.json` 或日志），与定位器唯一性（`toHaveCount(1)`）要求一致；
- 与 `execution-anti-blockage.md` 第 5 节的记录格式一致。

## 4. 证据与判定

- evidence 目录须留：① `maxlength` 读取结果（DOM 属性值打印日志或截图）；② 上限+1 的截断值回读或拦截提示 Toast 截图；
- 仅"弹窗打开/输入框可见/保存按钮能点"→ 判 `blocked`，reason 写"未实测上限/未核对 maxlength"，不得 passed；
- 提示文案与 PRD 不一致（如只显示"输入不合法"）→ 判 `failed` 并附截图；
- 记录到执行记录时，用例标题/备注应含具体字段名与上限 N，便于与"需求限制项清单"比对。

## 5. 常见坑（来自实测）

| 现象 | 原因 | 处理 |
|---|---|---|
| `maxlength=null` | 定位器命中错误元素 / 弹窗未打开 / 字段是 textarea 或自定义组件 | 先 `toHaveCount(1)` + snapshot 核对；textarea 同样读 `maxlength`，自定义组件改走 N+1 实测 |
| 填 N+1 仍保存成功且落库超长 | 前端未设限制且后端未校验 | 判 `failed`，附落库值截图/GET 只读核对结果，交 defect-submitter 提单 |
| 上限值保存后回显被截断 | 实现上限小于 PRD | 判 `failed`，记录 PRD N / 实际回显长度 |
| 泛化点击「新增」定位到别的按钮 | 页面存在多个"新增" | 按钮文案写死并用 `getByRole(...).first()` 前先 `toHaveCount(1)`；参考 0540 教训 |
| 多个限制字段只测了第一个 | 复制用例漏改字段 | 用 `LIMITS` 数组循环，逐字段输出日志，避免人工遗漏 |
