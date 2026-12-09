\# 与上下游 Skill 的接口契约



> 用途：Step 5/6 输出时对照，确保本 Skill 产物能被 testcase-generator 与 test-execution-verifier 直接消费。



\## 1. 本 Skill 输出（交付契约）



```text

<项目>/02测试功能点/

├── 测试点清单.csv              # 唯一数据源，下游消费

├── 需求追溯矩阵.csv            # A1 机检

├── 六维度矩阵.csv              # A2 机检

├── 自检报告.md                 # self\_check.py 原始输出

├── <模块>\_测试点\_Xmind导入.md  # 由 CSV 派生

└── <模块>\_测试点.xmind         # 由 MD 派生



2\. 下游 testcase-generator 消费约定

本 Skill 字段	testcase-generator 用法

FP编号	备注 来源：FP-xxx，作为 A1/A8 覆盖率分母

TP编号	备注 来源：FP-xxx,TP-xxx，作为测试点落地

前置条件	直接写入用例“前置条件”

操作步骤	展开为用例“操作步骤”

测试数据	写入用例“测试数据”

预期结果	写入用例“预期结果”（可细化）

优先级	P0/P1/P2/P3 → 用例 P0/P1/P2（P3 可并入 P2）

测试类型	映射到用例类型（功能/边界/异常/权限/兼容/性能/界面）

所属模块	用例“所属模块”逐字一致

硬性：测试点清单.csv 必须存在且含 FP 列；否则下游自检 A1/A8 判“跳过”，覆盖率门禁失效。



3\. 下游 test-execution-verifier 衔接

本 Skill 不直接产出 plan.json；由 testcase-generator 的 测试用例.csv 经 case\_to\_plan.py转换；



plan.json 的 case\_id 使用 TC-xxxx，与用例编号一致；



证据目录约定 evidence/<case\_id>/，与 verifier record\_case.py --evidence 一致；



追溯链：R-xxx → FP-xxx → TP-xxx → TC-xxxx → bug\_id（TAPD），每层编号唯一、可反查。



4\. 编号对齐检查（交付前）

□ 测试点清单.csv 的 FP编号 与 testcase-generator 使用的 FP 清单完全一致；

□ TP编号 格式 TP-<模块>-<3位>，能被下游正则 TP-\[A-Za-z0-9\\-]+ 匹配；

□ 来源依据 中的 R 编号在 需求追溯矩阵.csv 存在；

□ 六维度矩阵.csv 覆盖 测试点清单.csv 中全部 FP；

□ 自检报告.md 内嵌 self\_check.py 与 md\_to\_xmind.py --check 原始输出与退出码。


## 5. 上游 requirement-analyzer 契约

| 本 Skill 字段 | 来自需求清单 | 规则 |
|---|---|---|
| R编号 | 需求清单.R编号 | 逐字一致，不新增 |
| 需求摘要 | 需求清单.需求标题 | 直接引用，不重写 |
| 来源依据 | 需求清单.R编号 | 必须含 R-xxx |
| 不可测需求 | 可测性=不可测 | 不强行产出 TP，标注待确认并引用 Q |
| 覆盖率分母 | 状态=已确认 的 R 数 | 待确认/废弃不计入 |

## 6. UI 发现反馈回路（V1.9 增量，建议 14）

同一 run-dir 共享 `ui-discovery.json`，设计阶段写入、执行阶段校验并回写差异：

- 设计侧（testpoint-analyzer / testcase-generator Step 0.5 UI 冒探）写入字段：`route`、`tabs[]`、`fields[]`（label / tab / control / options / source_selector）、`buttons[]`；
- 执行侧（playwright-automation / test-execution-verifier）按 fields/tabs 锚定定位，禁止跨容器全局匹配；
- 差异写回 `ui-discovery-diff.json`：记录遍历过的 Tab、展开的高级筛选、有头复现结论、实测枚举项与来源选择器；
- 差异须回设计阶段确认并更新用例的 15 列定位字段（真实路由 / Tab抽屉路径 / 控件类型 / 字段label原文），执行阶段不得私自改断言预期；
- 典型场景：TC-PM-0230 设计写错路由 `/supply/rfq`，执行遍历 11 个 Tab 后在「物料与成本」Tab 找到正确字段，实测 4 项而非顶部标签计数 5 项。
- 详细协议见 `../../testcase-generator/references/12-executability-gate.md` 第 3 节与 `../../playwright-automation/references/execution-anti-blockage.md` 第 4 节。

