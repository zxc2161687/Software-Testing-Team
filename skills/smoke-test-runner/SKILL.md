---
name: smoke-test-runner
description: 发版前冒烟测试执行与报告编排技能。当用户要求执行 P0 冒烟、跑一轮回归、按用例表回填执行结果、汇总通过率并出测试报告时使用。接收 testcase-generator 产出的 11 列用例 CSV（或任意同结构的用例表），先筛选范围并固化执行计划，再以人工/桩模式逐条记录真实结果，程序化自检完成度，最后输出执行结果表与 Markdown 报告。只做编排与记录，不自动操作被测系统；不提交缺陷、不修改用例正文。关键词：冒烟测试、P0、执行用例、回填结果、通过率、测试报告、发版前验证。
description_zh: 发版前 P0 冒烟测试的执行编排：筛选用例→固化计划→逐条记录真实结果→完成度自检→出报告。零外部依赖，纯 Python 标准库；人工/桩执行模式，预留 CDP 接口。
description_en: "Smoke test execution orchestration: scope cases, freeze a plan, record real results, verify completeness, render a report. Zero external dependencies; manual/stub modes with a CDP extension seam."
version: 1.0.0
author: QA Workflow
display_name: 冒烟测试执行编排
display_name_en: Smoke Test Runner
license: AGPL-3.0
agent_created: true
---

# 冒烟测试执行编排

> 🔴 **V3.3 UI 自动化红线**：若用本技能驱动真实执行，所有用例操作必须 Playwright 真实点击页面；
> 接口仅用于 GET 辅助断言与 setup 前置层造数（限查询类用例）；被测业务增删改必须走 UI，详见 ../../references/00-UI自动化红线.md 第3条；无法执行的用例导出 `无法执行用例清单.csv`。
> 详见 `../../references/00-UI自动化红线.md`。本技能的人工/桩模式只做记录编排，不改变该红线。

把「用例表 → 执行计划 → 逐条结果 → 完成度自检 → 报告」这段流程固化成可复核的流水线。**本 Skill 不操作被测系统**，只负责编排与记录；真实执行由人工完成，或由后续接入的 CDP 执行器完成。

## 1. 定位与边界

**做**：
- 从 11 列用例 CSV 中按优先级/模块/编号筛选冒烟范围
- 固化执行计划（plan.json + SHA256），执行中禁止静默改计划
- 逐条记录真实结果，状态与证据留痕
- 程序化自检 E1~E7，输出执行结果表与 Markdown 报告

**不做**：
- 不自动登录、不点击页面、不调接口（那是执行器的职责）
- 不修改用例正文、不改写上游产物
- 不提交缺陷、不生成测试总结报告（`test-report-generator` 的职责）
- 不对生产环境做任何写操作

**上下游**：
- 上游：`testcase-generator` 输出的 `测试用例.csv`（11 列）
- 下游：`test-report-generator` 消费本 Skill 的执行结果表

## 2. 触发方式

用户说出「跑冒烟」「执行 P0」「按用例表回填结果」「出一轮执行报告」时启用。

触发后先确认四件事，缺一不可：
1. 用例 CSV 路径
2. 执行范围（默认全部 P0；可指定模块或用例编号列表）
3. 执行模式（`manual` 人工 / `stub` 桩数据演示）
4. 输出目录（默认与用例 CSV 同级的 `smoke-run/`）

## 3. 执行流程

严格按 Step 1→5 顺序执行。

### Step 1 — 筛选并固化计划

```bash
python scripts/select_cases.py --cases <测试用例.csv> --out <smoke-run/> \
  [--priority P0] [--module 工作台-任务中心] [--ids TC-0001,TC-0002] [--run-id RUN-001]
```

产出：
- `<smoke-run>/<RUN_ID>/plan.json` — 冻结的用例清单（编号、标题、优先级、模块）
- `<smoke-run>/<RUN_ID>/plan.sha256` — 计划哈希，运行中不得改动

### Step 2 — 逐条记录真实结果

**只能通过 `record_result.py` 写入**，禁止手写 `results.jsonl`。

manual 模式逐条调用 `record_result.py`；stub 模式用一条命令生成模拟结果（同样经 `record_result.py` 写入，保持哈希链）：

```bash
python scripts/stub_run.py --run-dir <smoke-run/RUN-001> [--ratio 7:2:1]
```

```bash
python scripts/record_result.py --run-dir <smoke-run/RUN-001> \
  --case TC-0001 --status passed --actual "弹窗关闭，Toast 显示任务信息已更新" \
  [--evidence <路径>] [--reason ""]
```

状态五选一：`passed` / `failed` / `blocked` / `skipped` / `not_run`。
- `passed` 必须有 `actual`，不得按预期结果直接判定
- `blocked`/`skipped`/`not_run` 必须填 `reason`
- 每条记录带前一条哈希，形成哈希链；中途失败不阻断后续用例

### Step 3 — 完成度自检

```bash
python scripts/check_completeness.py --run-dir <smoke-run/RUN-001> --json <smoke-run/RUN-001>/check.json
```

检查 E1~E7（见 references/01-执行规范.md）。退出码 0 表示全部阻塞项通过；非 0 时不得交付，按输出的问题清单补齐。**必须加 `--json` 写出 check.json**，Step 4 会据此决定是否允许出报告。

### Step 4 — 生成报告

```bash
python scripts/render_report.py --run-dir <smoke-run/RUN-001>
```

**前置门禁**：没有 check.json 或结论非 complete 时拒绝生成（防止残缺数据算出虚高通过率）。确需强制出报告用 `--force`，报告会标注"不完整、不得作为验收依据"。

产出：
- `<RUN_ID>/执行结果表.csv`（UTF-8 BOM）
- `<RUN_ID>/执行结果表.md`（人可读，含通过率、状态分布、未执行原因）

### Step 5 — 汇报

向用户报告：执行总数、各状态数量、通过率、未执行项及原因、产物路径、自检结论。

## 4. 执行模式

| 模式 | 实际结果来源 | 适用 |
|------|-------------|------|
| `manual` | 用户逐条回填 | 真实发版前验证 |
| `stub` | 脚本生成的模拟结果 | 流程演练、Skill 调试 |

**混合执行模式（hybrid）**：`scripts/executor_cdp.py` 委托 `scripts/hybrid-executor.mjs`：

- **职责边界**：selector 阶段逐步驱动 UI 并判定主结果；Midscene 只在最后执行一次 `aiAssert` 视觉复核，不触碰 UI
- **调用顺序**：selector 步骤 → **立即提交主结果** → `aiAssert` 复核 → 合并 → 回传
- **性能**：主结果在复核开始前已落盘，主流程耗时与纯 selector 一致（约 0.1~0.6 秒）；复核 2~2.5 秒独立计入，不拖慢主流程
- **复核模式**：`sync`（同页面同步复核）/ `async`（父进程约 0.8 秒退出，子进程后台复核写 `review-result.json`）/ `off`（纯 selector）
- **失败回传**：主流程失败以主结果为准；主流程通过但复核失败 → `finalVerdict=review_failed`，`reason` 含 `[视觉复核失败]` + 模型中文诊断，`evidence.assertion` 指明失败断言，供定位

需 Node 18+、Playwright；视觉复核另需 `@midscene/web` + 多模态模型 Key（仅环境变量传入）。依赖缺失时复核标记 `unavailable`，主流程照常完成。详见 references/02-模式与边界.md。

## 5. 硬性纪律

1. 计划固化后禁止修改；确需变更走新 RUN_ID 重开一轮
2. 结果只能通过 `record_result.py` 写入，禁止直接编辑 `results.jsonl`
3. `passed` 必须基于实际观察，不得照抄预期结果
4. 自检未通过不得声称完成；输出问题清单并标 `incomplete`
5. 产物中不得留存账号密码、Cookie、token

## 6. 资源索引

| 文件 | 作用 | 时机 |
|------|------|------|
| `references/01-执行规范.md` | 字段定义、状态判定、E1~E7 标准 | Step 1~3 必读 |
| `references/02-模式与边界.md` | 三种执行模式、混合执行器（selector + 视觉复核）契约 | 确认模式时读 |
| `references/03-报告模板.md` | 报告结构与字段 | Step 4 读 |
| `scripts/select_cases.py` | 筛选用例并固化计划 | Step 1 |
| `scripts/record_result.py` | 唯一结果写入口 | Step 2 |
| `scripts/stub_run.py` | stub 模式批量生成模拟结果 | Step 2（stub） |
| `scripts/check_completeness.py` | 完成度自检 | Step 3 |
| `scripts/render_report.py` | 生成结果表与报告 | Step 4 |
| `scripts/executor_cdp.py` | 混合执行器 Python 桥接（execute_case 契约） | 接入执行时 |
| `scripts/hybrid-executor.mjs` | selector 驱动 + Midscene aiAssert 复核核心实现 | 由桥接层调用 |
| `scripts/import_playwright_results.py` | playwright-automation 的 report.json 批量导入 smoke 结果（经 record_result 写哈希链） | 自动化执行回灌时 |
| `scripts/to_downstream.py` | smoke 结果表 → 下游 defect-submitter/test-report-generator 格式（补关联功能点列） | 交下游时 |
| `assets/plan.template.json` | 计划结构示例 | 参考 |
