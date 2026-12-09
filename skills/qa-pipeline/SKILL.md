---
name: qa-pipeline
description: 会展行业测试流程编排专家。当需要把需求分析、测试点输出、用例设计、用例执行、缺陷提交、报告输出、验证关闭串成可配置流水线，并在测试点/用例/执行后插入人工审核卡点，或只执行其中某些阶段时使用。通过 config/pipeline.json 的 review_gates 开关控制人工审核（开启则暂停等人工 approve/reject，关闭则自动放行），通过 --stage 参数按需只跑指定阶段。关键词：流程编排、人工审核、审核门禁、阶段执行、只执行需求分析、只执行用例设计、测试流水线。
agent_created: true
---

# 测试流程编排（QA Pipeline）

> 🔴 **V3.3 红线**：执行阶段的所有用例操作必须 Playwright 真实 UI 点击，接口仅 GET 辅助断言，查询类用例可在 setup 前置层接口/fixture 造数；
> 被测业务增删改禁止调接口，无法执行的用例列清单。详见 `../../references/00-UI自动化红线.md`。

## 1. 定位

把七个测试 Skill 串成**可配置流水线**，解决两件事：
1. **人工审核门禁**：在「测试点输出后 / 用例设计后 / 用例执行完」三个卡点暂停，等人工核验后决定继续或退回；
2. **阶段化执行**：可只跑需求分析、只跑用例设计、只跑用例执行等任意阶段组合，无需每次全跑。

## 2. 配置（config/pipeline.json）

```json
"review_gates": {
  "after_testpoint": false,
  "after_testcase": false,
  "after_execution": false
}
```
- `false`（默认）= 不开启人工审核，自动放行；
- `true` = 开启，门禁点写 `review-request.json` 并**阻塞等待**人工决策文件。

`stages` 控制默认跑哪些阶段；`environment` 只放 URL/账号，**禁止写密码**（凭据走登录脚本/环境变量）。

### 质量度量采集（V1.9 增量，testcase 阶段）

`config/pipeline.json → quality_metrics.enabled=true` 时，`testcase` 阶段在用例生成后须运行 `../testcase-generator/scripts/quality_gate.py`，产出 `metrics.json`：

- **阻塞项**：A2p 测试点落地率 100%、A2x 范围外混入 0；脚本退出码非 0 则该阶段失败，不得进入 `before_execution` 门禁；
- **度量项**：M1 一次可用率、M2 遗漏率、M3 复核工时、M4 机械问题占比、M5 异常边界占比。M1–M4 依赖黄金基准集 BM4 复核记录；`benchmark_dir` 相对本技能目录（`skills/qa-pipeline/`），默认指向本包内置模板 `../testcase-generator/templates/benchmark`，项目侧填写真实基准集后应改为项目实际路径；未采集时在 metrics.json 标注，不阻塞流水线；
- 基准集六表结构与填写规范见 `../testcase-generator/references/11-黄金基准集表结构.md`，检查项编号约定见 `../testcase-generator/references/10-质量度量与检查项设计.md`。

### 8 类边界与限制基线覆盖率门禁（before_execution，强制，不可关闭）

**进入执行阶段前的硬门禁**，与 `after_testcase` 人工卡点相互独立：即使 `after_testcase=false`，本门禁也强制生效。

- **分母**：需求文档全文所有「边界与限制（按类别）」表逐行提取的**全 8 类适用基线**——评分阈值 / 文本长度 / 分页展示 / 导入导出 / 数值精度 / 数量上限 / 文件限制 / 有效期（含"在线补充"与未分类 None 行逐条判定后的适用项；排除表头与 `:--` 分隔行）。**分母是全部适用基线条目，不是仅文本长度条目**；提取与判定口径见 `../testpoint-analyzer/references/boundary-baseline-extraction.md`；
- **分子**：在用例中被有效侧 + 无效侧成对边界用例覆盖的基线条目——文本长度须同时具备"上限-1 / 上限 / 上限+1 被拦截"三条，其余 7 类按各自边界形态（枚举合法/非法、页码越界、精度越界、今天±N、格式/大小越界、条数越界、行数越界）覆盖无效侧，且无效侧预期含具体提示文案或属性值（见 testcase-generator 的 A9）；"部分覆盖"不计入分子；
- **判定**：覆盖率必须 = **100%** 才允许进入 `execution` 阶段；阈值见 `config/pipeline.json → requirement_limit_coverage_gate.min_coverage`（保持 1.0）。可按 `config/pipeline.json → requirement_limit_coverage_gate.tiers` 以 **P0/P1 分层放行**（P0=硬限制+点名四类、P1=其余硬限制，详见 boundary-baseline-extraction.md 第 4 节步骤 5）；分层放行须在 `run-result.json` 记录放行层级与剩余缺口，剩余缺口须主理人书面批准；
- **未达标处理**：流程停在 `testcase` 阶段，`run-result.json` 记 `status=stopped` 与 `stop_gate=before_execution`，并输出"未覆盖基线清单"（类别 / 字段名 / PRD 边界值 / 缺失用例 / 优先级），退回 testcase-generator 补齐后重跑门禁；**禁止带病进入执行**；
- 该门禁不允许通过 `--gates off` 关闭（仅控制三个 review_gates）；如确需豁免，须由主理人书面批准并在 `run-result.json` 留痕。

### after_testcase 可执行性门禁（V1.9 增量，建议 1，强制，不可关闭）

**设计产物进入执行前的第二道硬门禁**，与 `before_execution` 8 类基线覆盖率门禁相互独立，两者都通过才允许进入 `execution`：

- **检查对象**：每条用例必须声明 `data_required`（前置数据）、`baseline_ref`（基线文件/ID）、`locator_anchor`（定位锚点），三者不得缺失或为抽象占位；`locator_anchor` 须为「真实路由 > Tab/抽屉容器 > 字段 label 原文 > 控件类型」四级串；
- **配套要求**：预期结果须通过断言类型检查（具体值 / 状态 / 计数 / 提示文案 / 尺寸数值五类之一），「与基线一致」必须附基线数据路径；判定口径见 `../testcase-generator/references/12-executability-gate.md`；
- **判定**：任一用例缺项 → 流程停在 `testcase`，`run-result.json` 记 `status=stopped`、`stop_gate=after_testcase`，输出「不可执行用例清单」退回 testcase-generator 补齐后重跑；
- **不可关闭**：不受 `--gates off` 影响；配置见 `config/pipeline.json → executability_gate`。

## 3. 阶段与门禁


### 契约自检门禁（before_execution，V2.3 新增强制，不可关闭）

**设计产物进入执行前的第三道硬门禁**：校验 `cases_to_scenarios.py` 产出的 scenario 是否完整继承设计端 15 列 + 第16列执行指令。

- **运行**：`python skills/qa-pipeline/scripts/contract_check.py --scenarios-dir <scenarios目录> --out contract-check.json`
- **阻塞项**：
  - 顶层字段缺失：`sourceCase` / `executionMode` / `executionAnchor` / `contractFields` / `humanText` / `steps` / `assertions`；
  - 锚点 4 列（真实路由/Tab路径/控件类型/label原文）在原始列、`executionAnchor`、`contractFields` 三处传递状态不一致；
  - `executionMode=full` 但断言为空、或含推断断言（`inferred=true`）、或无实际执行动作；
  - `humanText` 人可读层缺失（步骤/预期为空）。
- **不可关闭**：不受 `--gates off` 影响；配置见 `config/pipeline.json → contract_gate`。
- **未达标处理**：流程停在 `testcase` 阶段，`run-result.json` 记 `stop_gate=before_execution_contract`，退回 testcase-generator 补齐第12-16列后重跑门禁。

阶段顺序：`requirement → testpoint → testcase → after_testcase → data_seeding → before_execution → execution → submit → report → close`

| 阶段 | 说明 | 之后门禁 |
|---|---|---|
| requirement | 需求评审（requirement-analyzer） | — |
| testpoint | 测试点输出（testpoint-analyzer） | **after_testpoint** |
| testcase | 用例设计（testcase-generator，含 Step 0.5 UI 冒探，产出 ui-discovery.json） | **after_testcase** |
| **after_testcase** | **可执行性门禁（V1.9 新增，建议 1，强制）**：data_required / baseline_ref / locator_anchor 三声明 + 断言类型检查 | **不通过禁止进入 data_seeding** |
| **data_seeding** | **独立造数阶段（V1.9 新增，建议 7）**：按依赖顺序批量造项目/供应商/物料/合同/仓库，产出 data_pool.json | 造数失败标记 BLOCKED_NO_DATA |
| **before_execution** | **8 类边界与限制基线覆盖率门禁（V1.9 新增，本轮升级，强制）**：见上方专节 | **不通过则禁止进入 execution** |
| execution | 用例执行（smoke + playwright） | **after_execution** |
| submit | 缺陷提交（defect-submitter） | — |
| report | 报告输出（test-report-generator） | — |
| close | 验证关闭（verification-closer） | — |

### 执行结果 BLOCKED 三类统计（V1.9 增量，建议 15）

执行阶段统一使用三个细分状态，禁止合并为单一「阻塞」掩盖可修复项：

| 子类 | 触发条件 | 处理 |
|---|---|---|
| `BLOCKED_NO_DATA` | data_dependency 未满足 / data_pool.json 缺键 / 页面显示 0 条 | 重跑 data_seeding，1 次造数重试 |
| `BLOCKED_LOCATOR` | 四级定位不唯一 / 交互后置校验失败 / 找不到 | 遍历 Tab → 高级筛选 → 有头复现，2 次定位重试 |
| `BLOCKED_BASELINE` | baseline_ref 缺失 / 基线文件不存在 / 无法逐字对照 | 退回 testcase-generator 补基线内联，不重试执行 |

统计与证据字段见 `../test-execution-verifier/references/evidence-schema.md`，诊断策略见 `../playwright-automation/references/execution-anti-blockage.md` 第六节。

## 4. 用法

```bash
# 完全按配置跑（门禁开关由 pipeline.json 决定）
python scripts/orchestrate.py --run-dir runs/full

# 只跑单个阶段
python scripts/orchestrate.py --run-dir runs/req --stage requirement
python scripts/orchestrate.py --run-dir runs/tc  --stage testcase
python scripts/orchestrate.py --run-dir runs/exec --stage execution

# 只跑多个阶段
python scripts/orchestrate.py --run-dir runs/tc-exec --stage testcase,execution

# 覆盖门禁：强制开启/关闭全部门禁
python scripts/orchestrate.py --run-dir runs/audit --gates on
```

## 5. 人工审核操作

编排器在开启的门禁点会写 `reviews/<gate>.review-request.json` 并等待。人工核验产物后：

```bash
# 查看待审核
python scripts/gate.py pending --run-dir runs/audit

# 通过
python scripts/gate.py approve --run-dir runs/audit --gate after_testpoint --reviewer 示例用户 --comment "测试点覆盖完整"

# 拒绝（流程停止，可按意见修正后重跑该阶段）
python scripts/gate.py reject --run-dir runs/audit --gate after_testcase --reviewer 示例用户 --comment "缺少异常用例"
```

- `approve` → 流程进入下一阶段；
- `reject` → 流程在该阶段停止，`run-result.json` 记录 `status=stopped` 与停止阶段；
- 审核超时（默认 600s）→ 自动按 reject 处理，避免流程悬挂。

## 6. 产物

- `run-config.json`：本次选择的阶段与门禁开关快照
- `<stage>/stage-output.json` + 该阶段产物
- `reviews/*.review-request.json` / `*.review-decision.json`：审核请求与决策
- `run-result.json`：最终状态（completed / stopped）与每阶段门禁决策

## 7. 资源索引

| 文件 | 用途 |
|---|---|
| `config/pipeline.json` | 审核门禁开关、阶段开关、环境信息、executability_gate、data_seeding、contract_gate 配置 |
| `scripts/contract_check.py` | V2.3 契约自检门禁：设计产物↔执行器字段传递校验 |
| `../testcase-generator/references/12-executability-gate.md` | **V1.9 增量**：after_testcase 可执行性门禁三声明、断言类型检查、UI 冒探、15 列模板、基线内联、needs_clarification、data_dependency |
| `../playwright-automation/references/execution-anti-blockage.md` | **V1.9 增量**：data_pool.json 协议、锚定式定位、交互后置校验、BLOCKED 自动诊断与三类细分、证据来源绑定 |
| `../testpoint-analyzer/references/boundary-baseline-extraction.md` | before_execution 门禁的基线提取口径、覆盖判定、P0/P1 分层放行规则 |
| `scripts/orchestrate.py` | 主编排器：阶段过滤 + 调用门禁 |
| `scripts/gate.py` | 审核门禁文件协议：request / pending / approve / reject |
