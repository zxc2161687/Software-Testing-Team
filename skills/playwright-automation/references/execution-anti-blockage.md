# 执行防阻塞手册（V1.9 增量 · 建议 B/C/D 组集中承载）

> 用途：playwright-automation / test-execution-verifier / qa-pipeline 执行阶段加载。
> 集中承载建议 7/9/10/11/12/13/15；设计侧对应
> `../../testcase-generator/references/12-executability-gate.md`。
> 本文件不放松 V3.3 UI 红线：按用例类型分场景：新增验证类走 UI 真实点击；查询类可 setup 层接口造数后 UI 验证辅助断言。

## 0. 真实问题数据（写入依据）

812 条用例：84 PASS / 18 FAIL / **502 BLOCKED** / 208 SKIPPED，通过率 13.91%。
BLOCKED 主要原因：无可核对 UI 实质证据 128、基线类无基线文件 107、下拉未展开 49、
宽度抽象对象名 39、需造业务主数据 37、未找到新增按钮 31、无上传框 15、字段名空 13、
场景闭环 6、测试值抽象 5。demo_user2 允许造数后重跑 147 条仍 130 BLOCKED，只新建 1 个供应商。
典型误报 TC-PM-0230：路由错到 `/supply/rfq`、下拉未展开却把顶部标签计数 5 项当作下拉选项记录。

## 1. 独立造数阶段 data_seeding 与 data_pool.json 协议（建议 7）

造数前移到 `execution` 之前的独立阶段，**不在用例执行中临时造数**。
按依赖顺序批量造基础数据：项目 → 供应商 → 物料 → 合同 → 仓库（下游依赖上游 ID）。

`data_pool.json` 协议（同一 run-dir 下产出）：

```json
{
  "generated_at": "2026-11-30T10:00:00+08:00",
  "env": "http://example.test:8080/",
  "status": "seeded",
  "pools": {
    "projects":  [{"key": "projects[0]", "id": "P001", "name": "【示例前缀】华南展项目", "route": "/pm/project/detail?id=P001"}],
    "suppliers": [{"key": "suppliers[0]", "id": "S001", "name": "【示例前缀】材料供应商"}],
    "materials": [{"key": "materials[0]", "id": "M001", "name": "【示例前缀】铝型材"}],
    "contracts": [{"key": "contracts[0]", "id": "C001", "name": "【示例前缀】销售合同"}],
    "warehouses":[{"key": "warehouses[0]", "id": "W001", "name": "【示例前缀】华南一号仓"}]
  },
  "seed_log": [
    {"pool": "projects", "status": "seeded", "evidence": "evidence/seeding/projects/"}
  ],
  "failed": []
}
```

- `key` 与用例的 `data_dependency` 逐字对应；执行器按依赖拓扑排序，依赖未满足判 `BLOCKED_NO_DATA`；
- 造数按用例类型分场景（新增走 UI／查询类可 setup 接口造数）（见 `ui-seeding-playbooks.md`），GET 只读核对落库；造数数据统一加 `【示例前缀】` 前缀；
- 造数失败写入 `failed`，不得静默跳过；依赖该池的用例直接 `BLOCKED_NO_DATA`，不得伪造 passed。

## 2. 锚定式定位四级收敛（建议 10）

定位必须**逐级收敛**：页面路由 → Tab 容器 → label 文本 → 控件。
**禁止跨容器全局匹配**（如 `getByText('状态')` 扫全文、把顶部标签计数当下拉选项）。

```js
// 1) 路由锚定：先确认 URL 与用例声明的「真实路由」一致
await expect(page).toHaveURL(/\/pm\/project\/detail/);

// 2) Tab 容器锚定
const tab = page.getByRole('tab', { name: '物料与成本' });
await expect(tab).toHaveCount(1);
await tab.click();

// 3) label 锚定（限定在 Tab 面板内，禁止全局）
const pane = page.getByRole('tabpanel').filter({ has: tab });
const field = pane.locator('.el-form-item').filter({ hasText: '状态' });
await expect(field).toHaveCount(1);

// 4) 控件类型锚定
const combo = field.getByRole('combobox');
await expect(combo).toHaveCount(1);
```

- 四级中任一级命中数 ≠ 1，立即转「找不到」诊断（第 4 节），不得降级为宽松全局匹配；
- 路由不符时先按 `ui-discovery.json` 校正路由，再重跑，不得在错误页面继续断言；
- TC-PM-0230 的两次错误正是：路由未锚定（跑到 `/supply/rfq`）+ 跨容器取数（顶部标签计数冒充选项）。

## 3. 交互后置校验（建议 11）

展开下拉 / 抽屉 / Tab 后**强制校验交互生效**，不满足重试 2 次，仍失败才判 BLOCKED 并附 DOM 快照：

```js
async function openAndVerifyOptions(combo) {
  for (let i = 0; i < 3; i++) {           // 首次 + 重试 2 次
    await combo.click();
    const expanded = await combo.getAttribute('aria-expanded');
    const optionCount = await page.locator('.el-select-dropdown__item:visible').count();
    if (expanded === 'true' && optionCount > 0) return optionCount;
    await page.waitForTimeout(300);
  }
  // 仍失败：BLOCKED_LOCATOR + DOM 快照，禁止从其他区域旁证
  await page.screenshot({ path: 'evidence/blocked-dom-snapshot.png', fullPage: true });
  const dom = await combo.evaluate(el => el.outerHTML); // 仅读取，禁止改写
  throw new Error(`BLOCKED_LOCATOR: aria-expanded/选项数校验失败；DOM=${dom}`);
}
```

- 校验项：`aria-expanded=true`（或组件等价展开态）**且**可见选项数 > 0；
- 重试 2 次仍失败 → `BLOCKED_LOCATOR`，附 DOM 快照与 outerHTML，不得从页面其他区域取数替代；
- 与 `wait-strategies.md` 的显式条件等待规则一致，不引入硬编码长 sleep。

## 4. BLOCKED 自动诊断（建议 12）

凡「找不到」类阻塞（找不到按钮 / 字段 / 下拉 / 上传框、下拉未展开、选项为空）**自动进入诊断流程**，
不得直接记 BLOCKED：

1. **遍历所有 Tab**：逐个点击 Tab，记录每个 Tab 名称与其中可见字段 / 按钮，直到命中目标或遍历完毕；
2. **展开高级筛选 / 更多**：若页面有「高级筛选」「更多条件」「展开」，逐一展开后重试定位；
3. **有头复现**：`--headed` 重跑同一case，人工肉眼确认真实位置与交互行为；
4. **回写差异**：诊断结果写入同一 run-dir 的 `ui-discovery-diff.json`（设计阶段 `ui-discovery.json` 的差异回写，见建议 14）；
5. 三步都完成仍未命中，才判 `BLOCKED_LOCATOR` 并附诊断记录（遍历过的 Tab 清单 + 截图）。

> TC-PM-0230 案例：正是靠有头遍历 11 个 Tab，才在项目详情「物料与成本」Tab 找到正确字段，实测 4 项。

## 5. 证据来源绑定（建议 13）

断言的实测值必须标注 **DOM 来源选择器**，禁止从页面其他区域「旁证」：

```
记录格式：实测值 | source_selector | captured_at
示例：待询价/询价中/已核准/手工（4 项） | .el-form-item:has-text('状态') .el-select-dropdown__item | 2026-11-30T10:05:00+08:00
```

- 每个断言值须能追溯到具体选择器与采集时间，写入 `check.json` / 证据日志；
- 禁止把顶部标签计数、统计卡片、其他 Tab 的文本当作当前控件的选项或字段值；
- **TC-PM-0230 为反面案例**：下拉显示「请选择状态」（未展开），却把页面顶部标签计数 5 项当作下拉选项记录——
  来源区域错误，结论无效，应判 `BLOCKED_LOCATOR` 而非 PASS。
- 与 `character-limit-verification.md` 的定位器唯一性要求（`toHaveCount(1)`）一致。

## 6. BLOCKED 三类细分与独立重试 / 诊断策略（建议 15）

| 类型 | 触发条件 | 重试 / 诊断策略 | 允许重试次数 |
|---|---|---|---|
| `BLOCKED_NO_DATA` | `data_dependency` 未满足、`data_pool.json` 无对应键、页面显示 0 条 | 重跑 `data_seeding` 阶段补造数；仍失败转人工 | 1 次造数重试 |
| `BLOCKED_LOCATOR` | 四级锚定任一级不唯一、交互后置校验失败、「找不到」类 | 走第 4 节自动诊断（遍历 Tab → 高级筛选 → 有头复现） | 2 次定位重试 |
| `BLOCKED_BASELINE` | `baseline_ref` 缺失 / 基线文件不存在 / 预期无法逐字对照 | 退回 testcase-generator 补基线内联与基线数据路径，不重试执行 | 0（回设计阶段） |

- 三类状态写入 `execution_records.jsonl` 时统一以 `blocked` 为基态，`reason` 前缀写子类，
  并附 `blocked_subtype` 字段（见 `test-execution-verifier/references/evidence-schema.md`）；
- 统计报表须分列三类原因，禁止合并为单一「阻塞」掩盖可修复项；
- 对应反作弊检查见 `test-execution-verifier/references/anti-cheat-checklist.md` 第八节。

## 7. 环境快照 / 重置与大文件处理（建议 9）

- **快照**：`data_seeding` 前后各存一次 `env-snapshot.json`（关键实体总数、造数 ID、环境 URL），
  供「页面显示 0 条」时判定是前置缺失还是环境被重置；
- **重置**：提供 UI 清理剧本，按 `【示例前缀】` 前缀定位并删除，走 UI 操作（红线），
  禁止用 DELETE 接口清理；
- **大文件类**：上传大文件改用接口上传或预置文件服务（测试环境文件服务 / fixture），
  不在 UI 里传超大文件导致超时；接口仅用于**准备文件**，断言仍走 UI 可见变化 + GET 只读核对；
  该例外须在用例备注写明 `upload_via=fixture`，并经主理人确认，避免与「用例步骤内禁止写接口」混淆。
- CDP 低干扰模式下的执行注意见 `cdp-low-interference.md`。
