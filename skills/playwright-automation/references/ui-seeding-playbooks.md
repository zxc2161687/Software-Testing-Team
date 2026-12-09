# UI 造数剧本库（V1.8 新增 · **V2.0 推荐：用 scripts/hybrid-seeder.js 替代纯 UI 造数** · 前置数据自动准备）

> **适用**：失败/阻塞用例中因"测试环境缺少前置数据"而无法执行的场景（A 类主数据、B 类简单状态）。
> **红线（V2.3.1 修订，与 `references/00-UI自动化红线.md` 第3条一致）**：按用例类型分场景决定造数方式——
> - 验证「UI 新增是否成功」的用例：新增动作必须走 UI 真实点击，禁止接口替代被测的新增；
> - 查询类用例（环境无目标数据）：允许在 **setup 前置层**调接口/fixture 造出目标数据，再通过 UI 搜索验证列表；接口仅用于准备数据，不作断言依据；
> - 边界：接口/fixture 只允许在前置准备层；用例步骤内的被测业务增删改仍走 UI；断言只认 UI 可见变化。
> **不适用**：C 类特殊状态（指定历史单号、来源单据被删、模拟接口延迟）——保留在无法执行清单人工处理。

## V1.9 独立造数阶段与 data_pool.json 协议（建议 7，执行前置）

造数前移到 `execution` 之前的 `data_seeding` 阶段，**不在用例执行中临时造数**。
按依赖顺序批量造基础数据：项目 → 供应商 → 物料 → 合同 → 仓库（下游依赖上游 ID）。
demo_user2 允许造数后重跑 147 条仍 130 BLOCKED、只新建 1 个供应商，说明「允许造数 ≠ 具备造数能力」——
必须批量、按依赖、可核对。

`data_pool.json` 协议（同一 run-dir）：

```json
{
  "generated_at": "ISO8601",
  "env": "base_url",
  "status": "seeded",
  "pools": {
    "projects":  [{"key": "projects[0]", "id": "P001", "name": "【示例前缀】华南展项目", "route": "/pm/project/detail?id=P001"}],
    "suppliers": [{"key": "suppliers[0]", "id": "S001", "name": "【示例前缀】材料供应商"}],
    "materials": [{"key": "materials[0]", "id": "M001", "name": "【示例前缀】铝型材"}],
    "contracts": [{"key": "contracts[0]", "id": "C001", "name": "【示例前缀】销售合同"}],
    "warehouses": [{"key": "warehouses[0]", "id": "W001", "name": "【示例前缀】华南一号仓"}]
  },
  "seed_log": [{"pool": "projects", "status": "seeded", "evidence": "evidence/seeding/projects/"}],
  "failed": []
}
```

- `key` 与用例 `data_dependency` 逐字对应；执行器按依赖拓扑排序；
- 造数按用例类型分场景（新增走 UI／查询类可 setup 接口造数）（红线不变），GET 只读核对落库；失败写入 `failed`，依赖该池的用例判 `BLOCKED_NO_DATA`；
- 快照 / 重置：造数前后各存 `env-snapshot.json`（关键实体总数、造数 ID、环境 URL）；重置按
  `【示例前缀】` 前缀走 UI 清理，禁止 DELETE 接口；
- 大文件类：改用接口上传或预置文件服务（fixture），不在 UI 传超大文件；须在用例备注写明
  `upload_via=fixture` 并经主理人确认，避免与「用例步骤内禁止写接口」混淆；断言仍走 UI + GET 只读核对。

## 使用方式

执行用例前，按前置条件调用对应剧本造数，再执行用例。每个剧本都遵循
「UI 操作 → GET 只读核对 → （可选）UI 清理」闭环。

```js
const { chromium } = require('playwright');
const TOK = fs.readFileSync('.../token_admin.txt','utf8').trim();
const b = await chromium.launch({headless:true});
const c = await b.newContext({viewport:{width:1600,height:1000}});
await c.addCookies([{name:'Admin-Token',value:TOK,domain:'example.test',path:'/'}]);
const p = await c.newPage();
// 关键：Vue 异步数据用显式等待，不写死 2800ms（等数据行或空数据占位）
await p.goto('http://example.test:8080/<route>',{waitUntil:'domcontentloaded'});
await p.locator('.el-table__body tbody tr, .el-table__empty-block').first().waitFor({state:'visible',timeout:20000});
```

---

## 剧本 1：新建仓库（✅ 实测通过）

**前置用例**：TC-0302 新建仓库主流程

```js
// 1) GET 只读：记录操作前总数
const before = await (await c.request.get(
  'http://example.test:8080/prod-api/supply/warehouse/list?pageNum=1&pageSize=1',
  {headers:{'Authorization':'Bearer '+TOK}})).json();

// 2) UI 真实点击左侧树的「+」新增仓库图标（页面无文字按钮！）
await p.goto('http://example.test:8080/supply/inventory/warehouse',{waitUntil:'domcontentloaded'});
await p.locator('.el-table__body tbody tr, .el-table__empty-block').first().waitFor({state:'visible',timeout:20000});
await p.locator('.tree-action-icon').nth(2).click();   // 第三个图标 = 新增
await p.waitForTimeout(900);
const d = p.locator('.el-dialog:visible,.el-drawer.open').last();

// 3) 真实填写（必填仅两个）
await d.locator('input[placeholder="请输入仓库名称"]').first().fill('【示例前缀】仓库'+Date.now());
await d.locator('input[placeholder="如 WH-06"]').first().fill('WH-UI-'+Date.now().toString().slice(-5));
await d.locator('button').filter({hasText:'保存'}).first().click();
await p.waitForTimeout(1800);

// 4) GET 只读核对
const after = await (await c.request.get(
  'http://example.test:8080/prod-api/supply/warehouse/list?pageNum=1&pageSize=200',
  {headers:{'Authorization':'Bearer '+TOK}})).json();
const ok = after.total === before.total + 1;
```

**实测结果**：total 11→12，新增记录可定位 → passed。

---

## 剧本 2：新增库区（✅ 实测通过）

**前置用例**：TC-0310 新增库区主流程

```js
await p.goto('http://example.test:8080/supply/inventory/warehouse',{waitUntil:'domcontentloaded'});
await p.locator('.el-table__body tbody tr, .el-table__empty-block').first().waitFor({state:'visible',timeout:20000});
// 先点左侧树选中一个仓库（否则右侧只有"请从左侧选择一个仓库"）
for (const n of await p.locator('.el-tree-node__content').all()) {
  if ((await n.innerText()).trim().includes('华南一号仓')) { await n.click(); break; }
}
await p.waitForTimeout(1800);
await p.getByRole('button',{name:'新增库区'}).first().click();
await p.waitForTimeout(900);
const d = p.locator('.el-dialog:visible,.el-drawer.open').last();
// 字段：请输入库区名称 / 如 铝型材存放 / 数字越小越靠前
await d.locator('input[placeholder*="库区名称"]').first().fill('【示例前缀】库区'+Date.now());
await d.locator('button').filter({hasText:'保存'}).first().click();
await p.waitForTimeout(1600);
const rowCount = await p.locator('.el-table__body-wrapper tbody tr')
  .filter({hasText:'【示例前缀】库区'}).count();
```

**实测结果**：表单字段 = ["请输入库区名称","如 铝型材存放","数字越小越靠前"]，页面匹配行=1 → passed。

---

## 剧本 3：供应商新增（⚠️ 未调通，记录踩坑）

**探测到的事实**：
- 入口：供应商列表「新增供应商」按钮 → 抽屉表单
- 必填：供应商名称（placeholder=请输入公司全称）、供应商类型（下拉：材料类/工程类/服务类供应商）、**联系人姓名（子表，placeholder=姓名）**
- 现象：三个必填都填了、下拉正确显示"材料类供应商"，点击「保存」后**无写请求、无报错、抽屉不关闭**，未落库。
- 推测：存在未暴露的校验/联动阻断，需进一步调试（如联系人子表还需其他字段、blur 事件未触发）。

**不要跳过调试直接标 passed**——按 V1.8 判定分层，未落库就是 blocked。

---

## 剧本 4：发票申请（⚠️ 未调通，记录踩坑）

**探测到的事实**：
- 入口：发票列表「发起开票」→ 抽屉表单
- 必填：开票类型、单位名称（请输入购方名称）、纳税人识别号、不含税金额、税率、开票通道
- 现象：全部填好（显示值正确）后点「提交申请」同样**无写请求、抽屉不关闭**。
- 环境限制：测试环境无「已签署销售合同」，来源合同下拉为空，无法走合同带出路径。

---

## 通用踩坑清单

1. **Vue 异步数据**：`goto` 后显式等待表格数据行或空数据占位出现（`.el-table__body tbody tr, .el-table__empty-block`），禁止固定 `waitForTimeout(2800)`——快环境白等、慢环境仍不足，容易误判"无数据"。
2. **.icon 按钮**：部分入口是 SVG 图标（如仓库「+」在 `.tree-action-icon:nth(2)`），没有文字按钮，需用 CSS 定位。
3. **隐藏必填**：表单 label 未标 `is-required` 不代表非必填（如供应商联系人姓名）；点保存后检查页面全部 `.el-form-item__error` 文本。
4. **抽屉 vs 对话框**：Element Plus 抽屉是 `.el-drawer.open`，不是 `.el-dialog:visible`；选择器写错会导致找不到保存按钮。
5. **token 隔夜过期**：每天首次运行前用验证码闭环重新登录拿 token（`demo_user/<YOUR_PASSWORD>`），页面跳登录说明 token 失效。
6. **造数卫生**：所有造出数据加 `【示例前缀】` 前缀；清理也必须走 UI；不要用接口删除（红线）。

---

## 验证状态汇总（2026-11-27 实测）

| 剧本 | 状态 | 证据 |
|---|:--:|---|
| 新建仓库 | ✅ 通过 | GET total 11→12，run `20261127-094531-9f82ac` TC-0302 |
| 新增库区 | ✅ 通过 | 页面匹配行=1，同一 run TC-0310 |
| 供应商新增 | ⚠️ 未调通 | 三次调试均未触发写请求 |
| 发票申请 | ⚠️ 未调通 | 同上 + 无合同前置数据 |
