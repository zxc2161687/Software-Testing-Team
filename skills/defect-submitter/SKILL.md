---
name: defect-submitter
description: 会展行业软件测试缺陷提交专家。当测试工程师需要把用例执行中发现的失败，转化为可提交 TAPD 的规范化缺陷单、生成缺陷清单、回填缺陷号与链接并输出提单自检报告时使用。上游为 test-execution-verifier 的执行记录/失败用例与执行结果表，下游为 test-report-generator 与 verification-closer。产出缺陷清单.csv、提单结果.csv、提单自检报告.md，通过 self_check.py 程序化门禁，TAPD 建单经 MCP 工具 create_bug 执行并保留原始返回。关键词：缺陷、BUG、提单、提交缺陷、TAPD、缺陷清单、缺陷报告、BUG编号。
agent_created: true
---

# 缺陷提交专家（Defect Submitter）

## 1. 定位与边界

做什么：把"执行失败"转化为**可追溯、可查重、可建单、可回填**的 TAPD 缺陷，输出缺陷清单与提单结果，作为报告统计与回归验证的唯一缺陷数据源。

不做什么：
- 不执行用例（执行归 test-execution-verifier），不设计用例（归 testcase-generator）；
- 不臆造复现步骤与实际结果——失败必须来自执行记录或用户确认的人工观察；
- 不自动关闭缺陷、不做回归验证（归 verification-closer）；
- 不修改上游 `03测试用例/` 中的用例与执行结果表正文，只在自身产物中回填缺陷号。

核心价值：补上"失败用例 → 缺陷单"的断层，让每个失败都能反查用例、反查 R/FP/TP，并带着单号进入报告与回归。

## 2. 触发方式

- "提交缺陷""提 BUG""把失败用例提单""生成缺陷清单""同步到 TAPD"
- `/defect-submitter`

触发后立即执行：确认输入与输出目录 → 加载 `references/01-tapd-field-mapping.md` → 按第 4 节流程 → 通过第 5 节自检门禁后才交付。

## 3. 输入来源与预检

| 优先级 | 输入 | 典型位置 | 用途 |
|---|---|---|---|
| 主输入 | 用例执行结果表 | `<项目>/04测试执行/用例执行结果表.csv`（或 `.xlsx`） | 失败/阻塞用例来源，含实际结果、证据路径 |
| 主输入 | 执行验证记录 | `<项目>/04测试执行/runs/<RUN_ID>/verification_report.json`、`execution_records.jsonl`、`evidence/` | 可信失败证据、命令、退出码、时间戳 |
| 补充 | 用例基线 | `<项目>/03测试用例/测试用例.csv` | 取操作步骤、测试数据、优先级，作为复现步骤与严重程度依据 |
| 补充 | 需求/测试点基线 | `<项目>/01需求分析/需求清单.csv`、`02测试功能点/测试点清单.csv` | R/FP/TP 编号，写入缺陷描述做全链追溯 |
| 配置 | TAPD 工作区 | `config/tapd.yaml` 的 `workspace_id`；工具 `get_current_user` 校验身份 | 建单目标项目 |

**输入预检（阻断项）**：
- [ ] 至少有一个 `执行状态=失败` 的用例，否则提示"无失败用例可提单"并正常退出；
- [ ] 每条失败用例有非空实际结果或证据目录；无证据的失败需用户确认后再提单；
- [ ] `workspace_id` 已配置且 `get_current_user` 能返回当前用户；
- [ ] 输出目录默认 `<项目>/04测试执行/`，不覆盖已有同名文件。

## 4. 执行流程（Step 0→6）

**Step 0 预检**：按第 3 节完成，输出：失败用例数、证据齐备数、工作区 ID、待确认项。

**Step 1 加载字段映射**：读 `references/01-tapd-field-mapping.md`，确认 severity / priority_label / status 候选值；若使用自定义字段，先调用 `get_entity_custom_fields(workspace_id, {"entity_type":"bugs"})` 取配置，禁止臆造 `custom_field_*` 键。

**Step 2 缺陷规范化**：每条失败用例生成一条缺陷草稿，字段见第 6 节：
- 标题：`【模块】功能点 - 现象`（≤50 字，现象来自实际结果）；
- 描述：包含复现步骤（取用例操作步骤+测试数据）、实际结果、预期结果、环境指纹（来自执行记录 `env_fingerprint`）、关联 `R-xxx/FP-xxx/TP-xxx/TC-xxxx`、证据文件路径；
- severity：P0→fatal、P1→serious、P2→normal、P3→prompt，可在草稿中人工调整并标注理由；
- priority_label：P0→urgent、P1→high、P2→medium、P3→low。

**Step 3 查重**：调用 `get_bug_count` / `get_bug` 按标题相似度和模块检索未关闭缺陷；相似度 ≥ 配置阈值（默认 0.85）时**不新建**，改为在已有单号下记录"追加复现说明"，并在提单结果表标注 `duplicate_of`。

**Step 4 建单**：对非重复草稿调用 `mcp__tapd__create_bug`（`workspace_id` + `title` 必填，`options` 传字段映射后的值）。**完整保留工具返回的 `data` 与 `url`**，链接原样输出给用户（可点击）。凭据/权限/接口失败时不重试超过 1 次，保留失败原文，把草稿状态标为 `manual_required` 并转人工。

**Step 5 回填**：把成功建单的 `id` 与 `url` 写入 `提单结果.csv` 和 `缺陷清单.csv`；如需同步回执行结果表，只写本 Skill 的产物副本 `<项目>/04测试执行/用例执行结果表_含缺陷号.csv`，不改上游文件。

**Step 6 自检 + 输出**：运行 `scripts/self_check.py`，退出码 0 且人工核对 A–E 全 PASS 才交付三份产物。

## 5. 自检门禁（硬性）

| 类别 | 核心检查 | 级别 |
|---|---|---|
| A 覆盖 | 每条失败用例都有缺陷记录或注明"不提单原因" | 阻塞 |
| B 完整 | 必填字段无空、BUG 编号唯一连续、标题非空、复现步骤/实际/预期齐全 | 阻塞 |
| C 追溯 | 每条缺陷含 TC 编号且可反查 R/FP/TP；证据路径存在 | 阻塞 |
| D 提单一致 | 已提交单状态有非空 bug_id 与合法 TAPD URL；重复单有 duplicate_of；失败单有原因 | 阻塞 |
| E 证据 | 报告第七节含 create_bug 原始返回与 self_check 原始 stdout + 退出码 | 阻塞 |

任一阻塞 FAIL 禁止交付，回 Step 2/4 修正后重跑完整自检。

## 6. 输出契约

- `04测试执行/缺陷清单.csv`：列 = `缺陷编号 | 用例编号 | 模块 | 标题 | 严重程度 | 优先级 | 状态 | TAPD单号 | TAPD链接 | 关联R/FP/TP | 证据路径 | 复现步骤 | 实际结果 | 预期结果 | 提单时间 | 备注`（UTF-8 BOM）
- `04测试执行/提单结果.csv`：列 = `缺陷编号 | 提交状态 | TAPD单号 | TAPD链接 | duplicate_of | 失败原文 | 处理时间`（UTF-8 BOM）
- `04测试执行/提单自检报告.md`：预检结论 + A/B/C/D/E 自检表 + 问题清单 + **第七节证据附录**（create_bug 原始返回、self_check 原始 stdout 与退出码）
- 缺陷编号：`BUG-001` 起 3 位连续、全局唯一；TAPD 链接格式 `{tapd_base_url}/{workspace_id}/bugtrace/bugs/view/{id}`

## 7. 资源索引

| 文件 | 何时加载 |
|---|---|
| `references/01-tapd-field-mapping.md` | Step 1/2——severity、priority_label、status 候选值与字段映射、自定义字段查询流程 |
| `references/02-defect-writing.md` | Step 2——标题/描述/复现步骤写法、良好与不良样本 |
| `assets/缺陷清单.template.csv` | Step 2/5——缺陷清单模板（UTF-8 BOM） |
| `assets/提单结果.template.csv` | Step 4/5——提单结果模板 |
| `config/tapd.yaml` | Step 0/4——workspace_id、查重阈值、状态映射 |
| `scripts/self_check.py` | Step 6 必运行——程序化门禁 |

## 8. 与上下游集成

- 上游：`test-execution-verifier` 的 `verification_report.json` + `evidence/`，以及 `testcase-generator` 的用例基线。
- 下游：`test-report-generator` 读 `缺陷清单.csv` 做缺陷统计；`verification-closer` 读同一份清单做回归与关闭。
- 编号链：`R-xxx（requirement）→ TP-xxx（testpoint）→ TC-xxxx（testcase）→ BUG-xxx（本 Skill）→ TAPD 单号`。
