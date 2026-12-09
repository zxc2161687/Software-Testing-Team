# 用例可执行性门禁与 UI 冒探（V1.9 增量 · 建议 A 组集中承载）

> 用途：testcase-generator Step 0.5 / Step 2.5 / Step 3 / Step 5 与 qa-pipeline `after_testcase` 门禁加载。
> 本文件集中承载「用例设计阶段防阻塞」条目（建议 1/2/3/4/5/6/8）；执行侧对应
> `../../playwright-automation/references/execution-anti-blockage.md`。

## 0. 真实问题数据（写入依据，不得弱化）

- 812 条用例执行结果：**84 PASS / 18 FAIL / 502 BLOCKED / 208 SKIPPED**，通过率 **13.91%**；
- BLOCKED 原因分布（合计 502）：

| 阻塞原因 | 条数 |
|---|---|
| 无可核对 UI 实质证据（仅页面可达） | 128 |
| 基线类预期需逐字对照 PRD 但无基线文件 | 107 |
| 下拉未展开 | 49 |
| 宽度抽象对象名 | 39 |
| 需造业务主数据 | 37 |
| 未找到新增按钮 | 31 |
| 无文件上传框 | 15 |
| 字段名为空 / 无对应字段 | 13 |
| 场景闭环 | 6 |
| 测试值抽象 | 5 |

- demo_user2 允许造数后重跑 147 条仍 **130 BLOCKED**，只新建 1 个供应商——说明「允许造数 ≠ 具备造数能力」；
- 典型误报 **TC-PM-0230**：执行跑到错误的 `/supply/rfq`，下拉未展开（一直显示「请选择状态」），
  记录的 5 项实际来自页面顶部标签计数；有头复核遍历 11 个 Tab 才在项目详情「物料与成本」Tab
  找到正确字段，实测 4 项（待询价 / 询价中 / 已核准 / 手工）。

## 1. after_testcase 可执行性门禁（建议 1，强制）

门禁位置：`testcase` 之后、`before_execution` 与 `execution` 之前。每条用例必须能解析到三项声明，
**缺任一项禁止进入执行**：

| 声明 | 必填内容 | 合格示例 | 不合格示例 |
|---|---|---|---|
| `data_required`（前置数据） | 具体主数据 / 状态数据及来源池键路径 | `data_pool.json → suppliers[0]；projects[1] 状态=已立项` | `需前置数据` / `准备测试数据` |
| `baseline_ref`（基线文件 / ID） | 基线文件路径 + 行号或条目 ID；无基线依赖写 `N/A（无基线依赖）` 并说明断言类型 | `PRD-L1492；边界基线.csv#L123` | `与基线一致` / `按 PRD` |
| `locator_anchor`（定位锚点） | 四级锚点串：路由 > Tab/抽屉容器 > 字段 label 原文 > 控件类型 | `/pm/project/detail > 物料与成本Tab > 状态 > combobox` | `找到状态下拉` / `点击新增` |

- 三项写入用例 CSV/XLSX：可放在第 4 节新增的 4 列中，或写在「备注」列以 `data_required=…; baseline_ref=…; locator_anchor=…` 形式声明；
- 判定：任一声明缺失、为抽象占位或无法解析 → A11 FAIL；
- 未达标处理：`run-result.json` 记 `status=stopped`、`stop_gate=after_testcase`，输出「不可执行用例清单」
  （用例编号 / 缺项 / 补充责任人），退回 testcase-generator 补齐后重跑门禁；
- 本门禁与 `before_execution` 8 类边界基线覆盖率门禁**相互独立**，两者都通过才允许进入 `execution`。

## 2. 断言类型检查（建议 2 → testcase-generator 自检 A10，阻塞）

「预期可观察」由模糊词检查升级为**断言类型检查**：每条预期结果必须归入下列五类之一，
并在预期文本中给出可核对的值：

| 断言类型 | 判定要素 | 合格示例 |
|---|---|---|
| 具体值 | 字段回显的确定文本 / 数值 | `项目名称回显「【自动化】华南展」` |
| 状态 | 状态标签 / 流程节点原文 | `状态标签显示「已核准」` |
| 计数 | 条数 / 角标数值（弹性断言优先） | `选项数=4，与来源列表条数一致` |
| 提示文案 | Toast / 校验提示原文 | `提示「最多输入100个字符」` |
| 尺寸数值 | 宽度 / 高度 / maxlength 等数值 | `宽度=1200px；maxlength=100` |

- 「与基线一致」「符合 PRD」「正常显示」「校验通过」等表述一律 A10 FAIL；
- 写「与基线一致」时**必须同时给出基线数据路径**（`baseline_ref`），并按第 5 节把基线数据内联进「测试数据」列；
- 弹性断言规则（B13）继续生效：依赖环境数据量的计数不得写死，两者不冲突。

## 3. 设计阶段 UI 冒探（建议 3）

在 testcase-generator **Step 0.5** 执行：写用例前，设计专家先用浏览器访问真实页面确认字段存在，
禁止仅凭 PRD / 原型推断字段与控件。

**必查清单**：真实路由、Tab / 抽屉路径、控件类型（input / select / combobox / upload）、
字段 label 原文、下拉枚举项及数量、新增按钮 / 上传框是否存在。

**产出**：同一 run-dir 下写 `ui-discovery.json`（设计阶段写入，执行阶段校验并回写差异，见建议 14）：

```json
{
  "route": "/pm/project/detail",
  "tabs": ["基本信息", "物料与成本", "供应商"],
  "fields": [
    {"label": "状态", "tab": "物料与成本", "control": "combobox",
     "options": ["待询价", "询价中", "已核准", "手工"], "source_selector": ".el-form-item:has-text('状态') select"}
  ],
  "buttons": [{"text": "新增物料", "source_selector": "button:has-text('新增物料')"}]
}
```

- 冒探未确认的字段**不得生成严格断言用例**，标 `needs_clarification`（见第 6 节）；
- 冒探结果与 PRD 不一致时，以实测 UI 为准写定位信息、以 PRD 为准写业务规则，并把冲突登记「待确认清单」。

## 4. 15 列用例模板（建议 4）

原 11 列模板扩展为 **15 列**，新增 4 个必填字段只能来自 UI 冒探：

| 序号 | 新增字段 | 说明 | 示例 |
|---|---|---|---|
| 12 | 真实路由 | 冒探确认的页面 URL 路径，不用中文菜单名代替 | `/pm/project/detail?id={id}` |
| 13 | Tab/抽屉路径 | 字段所在 Tab 名称或抽屉名称，逐级写明 | `物料与成本Tab` |
| 14 | 控件类型 | input / textarea / combobox / radio / upload / button | `combobox` |
| 15 | 字段 label 原文 | 页面显示的 label 逐字照抄，禁止改写或翻译 | `状态` |

- 四列连起来即 `locator_anchor`：`真实路由 > Tab/抽屉路径 > 字段 label 原文 > 控件类型`；
- 15 列固定顺序：原 11 列 + 上述 4 列（追加在后）。CSV / XLSX 生成脚本按列名读取，新增列不影响
  `self_check.py` / `consistency_check.py` / `quality_gate.py`；`csv_to_xlsx.py` 对新增列使用默认列宽 20；
- 定义详见 `01-规范文档.md`，骨架见 `assets/测试用例模板.md`，下游格式见
  `../../playwright-automation/references/testcase-format.md`。

## 5. 基线数据内联进测试数据列（建议 5）

基线类用例不得只在预期写「与基线一致」，必须把基线数据**内联进「测试数据」列**：

```
基线=<基线文件:行号>; 枚举项数=N; 依次=<值1>/<值2>/<值3>
```

示例（TC-PM-0230 同类）：`基线=PRD-L1492; 状态下拉枚举项数=3，依次待询价/询价中/已核准`

- 预期仍须写具体断言（如「选项依次为待询价/询价中/已核准，共 3 项」），不得只写「与基线一致」；
- 来源与判定口径见 `../../testpoint-analyzer/references/boundary-baseline-extraction.md`。

## 6. PRD 文案歧义标记 needs_clarification（建议 6）

PRD 中出现括号补充、来源标记、多义枚举等歧义时（典型：TC-PM-0230 的「（/ 手工为来源标记）」），
**标记 `needs_clarification`，不生成严格断言用例**：

- 在「备注」写 `needs_clarification: <歧义原文>`，并登记「待确认清单」；
- 该类用例不进入 `before_execution` 覆盖率分母的严格断言统计，待产品澄清后再补断言；
- 自检对应 D5（重要项），不得把歧义解释成确定枚举项（本次误把来源标记算成第 4 项即此类错误）。

## 7. data_dependency 字段（建议 8）

用例声明 `data_dependency=<data_pool.json 键路径>`，执行器按依赖拓扑排序：

```
data_dependency: suppliers[0], projects[1]
```

- 依赖未满足的用例不得执行，直接判 `BLOCKED_NO_DATA`；
- 造数阶段与 `data_pool.json` 协议见 `../../playwright-automation/references/ui-seeding-playbooks.md`；
- 依赖字段写入「测试数据」列或「备注」列，下游格式映射见
  `../../playwright-automation/references/testcase-format.md`。

## 8. 自检落点汇总

| 编号 | 检查项 | 级别 | 来源建议 |
|---|---|---|---|
| A10 | 断言类型检查（五类必居其一） | 阻塞 | 建议 2 |
| A11 | 可执行性三声明齐全（data_required / baseline_ref / locator_anchor） | 阻塞 | 建议 1 |
| D5 | needs_clarification 歧义标记 | 重要 | 建议 6 |
| 06-自检清单.md 结论模板 | 同步补 A10/A11/D5 结论行 | — | 建议 1/2/6 |

完整判定见 `06-自检清单.md`。
