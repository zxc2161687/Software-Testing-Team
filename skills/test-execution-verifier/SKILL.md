---
name: test-execution-verifier
description: 当 Agent 需要执行测试用例、并需要证明"真的执行完"时使用。强制走工具链记录每个用例、固化计划、生成证据包、密封哈希、独立对账验证，并输出人工可审的 HTML 报告。用于降低执行中断、偷懒、虚假执行、漏跑跳跑。
agent_created: true
---

# 测试执行验证器

> 🔴 **V3.3 最高优先级**：本包为纯 UI 自动化。执行前先读 `../../references/00-UI自动化红线.md`。
> 所有用例操作必须 Playwright 真实点击页面；接口仅 GET 辅助断言，查询类用例可在 setup 前置层造数；**被测业务增删改禁止调接口**；
> 无法执行的用例必须列清单。违反者执行结果无效。

### V3.3 新增铁律（在下列铁律之上，优先级最高）

14. **UI 操作铁律**：每条用例的每个操作步骤都用 Playwright 在页面上真实点击/输入完成，
    禁止用 curl/urllib/axios/fetch/Playwright request 等 HTTP 请求代替 UI 操作。
15. **接口分层铁律**：用例步骤内只能调 **GET 查询**用于辅助断言（UI 操作后核对数据）；查询类用例 setup 层可接口/fixture 造数，
    禁止 POST/PUT/DELETE/PATCH 造数、改状态、清理、注入前置。执行前用 `scripts/ui_only_guard.py` 静态扫描。
16. **无法执行列清单**：UI 无法执行的用例标 blocked/skipped 写明原因，并用
    `scripts/list_unexecutable.py` 导出 `无法执行用例清单.csv`；不得伪造 passed 或静默跳过。
17. **V1.9 字符限制实测铁律**：含字符/长度上限的字段，执行时必须读取输入框 `maxlength` 与 PRD 上限比对，
    并在 UI 实测"上限 N / 上限+1"输入与拦截提示文案；仅"页面可达/能提交"不得标 passed，未实测标 blocked。
    详见 `references/anti-cheat-checklist.md` 第六点五节与 `../playwright-automation/references/character-limit-verification.md`。
18. **V1.9 BLOCKED 三类细分铁律（建议 15）**：阻塞必须细分为 `BLOCKED_NO_DATA` / `BLOCKED_LOCATOR` / `BLOCKED_BASELINE`，
    `reason` 前缀写子类并附 `blocked_subtype`；三类各自独立重试与诊断，禁止合并为单一「阻塞」掩盖可修复项。
19. **V1.9 锚定与证据来源绑定铁律（建议 10/11/12/13）**：四级锚定（路由 > Tab > label > 控件）、
    交互后置校验（`aria-expanded` + 选项数 > 0，重试 2 次）、「找不到」自动诊断（遍历 Tab → 高级筛选 → 有头复现）、
    实测值附 DOM 来源选择器；禁止跨容器旁证（TC-PM-0230 把顶部标签计数冒充下拉选项即此类错误）。
    详见 `../playwright-automation/references/execution-anti-blockage.md`。

## 何时使用
- 用户要求 Agent 扮演测试工程师执行测试用例，并需要可信完成证明。
- 用户怀疑 Agent "没跑完就说跑完了"。
- 需要人工可复核的全链路证据。

## 铁律（Agent 必须遵守）
1. 先 `init_run.py` 固化 plan，运行中**禁止修改 plan**。
2. 所有用例执行结果**只能**通过 `record_case.py` 写入，禁止手写 `execution_records.jsonl`。
3. `status=passed` 必须附证据目录；无证据的 passed 会被拒绝。
4. 每个用例独立事务：单用例失败**不阻断**后续（除非 profile=P2/P3 且用户要求 fail-fast）。
5. 每完成 N 个用例（默认 10）调用一次 `checkpoint.py` 落盘；中断后用 `--resume` 续跑。
6. 结束后必须运行 `seal_evidence.py` → `verify_run.py` → `audit_report.py`。
7. **只有 `verify_run.py` 返回 exit 0 才能向用户说"完成"**；否则输出差异清单并标 `incomplete`。
8. 禁止伪造、复用、复制证据文件；verify 会做哈希去重和时长下限检查。
9. 禁止读取或修改 `run_manifest.json` 中的 `plan_hash`、`profile`、`sealed_at`。
10. **V3**：seal 是单向闸门——seal 前完成所有写入（含截图水印、记录追加），seal 后禁止任何变更，
    否则 `valid=false` 且不可重复 seal，只能重开 run。
11. **V3**：判定分层——仅页面可达而业务断言未自动确认的用例标 `blocked`（reason 写明"需人工核对"），
    不得标 passed；点击后页面无变化的降级 blocked。
12. **V3**：权限类用例执行前跑 `account_switcher.py --check` 校验角色唯一性；角色组合高度重复时
    权限类结论无效。详见 `references/role-visibility-matrix.md`。
13. **V3**：`--evidence` 必须相对 run 目录（如 `evidence/TC-0001`），传绝对路径会被拒绝。

> V3 必读：`references/anti-cheat-checklist.md`（已含 seal 单向闸门与判定分层）、
> `references/role-visibility-matrix.md`（防权限假通过）。批量 UI 执行用 playwright-automation
> 的 `scripts/robust_case_runner.js` + `references/ui-execution-pitfalls.md`。
> V1.9 字符限制专项必读：`references/anti-cheat-checklist.md` 第六点五节 +
> `../playwright-automation/references/character-limit-verification.md`（maxlength 核对标准片段）。

## 标准流程
```bash
# 1. 初始化（profile: P0 冒烟 / P1 标准 / P2 严格 / P3 合规）
python scripts/init_run.py --plan plan.json --profile P1 --out runs/

# 2. 执行（每个用例完成后立即记录）
python scripts/record_case.py --run <RUN_ID> --case TC-001 --status passed \
  --command "pytest tests/test_login.py::test_ok" --exit-code 0 \
  --duration 12.3 --evidence evidence/TC-001/

# 3. 定期检查点 / 中断续跑
python scripts/checkpoint.py --run <RUN_ID>
python scripts/checkpoint.py --run <RUN_ID> --resume

# 4. 密封 + 独立验证 + 人工报告
python scripts/seal_evidence.py --run <RUN_ID>
python scripts/verify_run.py --run <RUN_ID>          # exit 0 才算完成
python scripts/audit_report.py --run <RUN_ID>        # 输出 runs/<RUN_ID>/audit.html

# 5. 抽样重放（P1 以上）
python scripts/replay_sample.py --run <RUN_ID> --n 5
```

## 禁止行为
- 禁止直接编辑 execution_records.jsonl、manifest.sha256、verification_report.json。
- 禁止跳过 seal_evidence.py 直接 verify。
- 禁止用一张截图/一份日志复用给多个用例。
- 禁止在 plan 外新增"临时用例"而不登记。
- 禁止把 verify 失败解释为"环境问题"后直接声称完成；必须输出 incomplete 与差异。

## 输出契约
- runs/<RUN_ID>/plan.json：计划快照（含 hash）
- runs/<RUN_ID>/execution_records.jsonl：逐用例记录（哈希链）
- runs/<RUN_ID>/evidence/：证据目录
- runs/<RUN_ID>/manifest.sha256：证据密封
- runs/<RUN_ID>/verification_report.json：机器验证结果
- runs/<RUN_ID>/audit.html：人工可读全链路报告
- runs/<RUN_ID>/replay_plan.json：抽样重放清单

## 人工验证全链路操作手册
第 1 步：确认契约
- 打开 runs/<RUN_ID>/plan.json，记下用例总数与 case_id 全集。
- 打开 run_manifest.json，确认 profile、plan_hash、sealed_at 非空。

第 2 步：跑机器验证
```bash
python scripts/verify_run.py --run <RUN_ID>
```
- exit 0 且 verification_report.json 中 valid=true 才继续。
- 否则看 errors 列表，直接判 incomplete。

第 3 步：看人工报告
- 打开 audit.html，逐项核对：概览、对账、差异、逐用例表。
- 点击证据链接，确认文件存在、时间戳在运行窗口内。

第 4 步：抽查重放
```bash
python scripts/replay_sample.py --run <RUN_ID> --n 5
```
- 在干净环境执行 replay_plan.json 中的命令，比对结果与证据。

第 5 步：哈希与链
- 抽查 2 个 case 的 evidence_hashes，手动 sha256sum 比对。
- 确认 execution_records.jsonl 的 prev_hash 链无断裂（verify 已做）。

第 6 步：按 profile 勾选复核清单
- P0：对账 + exit_code。
- P1：+ 证据存在 + 抽 1~3 重放。
- P2：+ 哈希去重 + 时长下限 + 双人签字。
- P3：+ WORM/签名 + 审批记录 + 抽 10 + 全失败用例复核。

第 7 步：结论
- 全部通过 → 在 audit.html 底部签署 verified_by / verified_at。
- 任一失败 → 任务标 incomplete，附 verification_report.json 的 errors，不允许 Agent 自称完成。

## 资源索引
- `references/verification-profiles.md`：不同要求 → 不同验证链路（profile 档位表、按测试类型追加证据）。
- `references/evidence-schema.md`：执行记录字段与证据目录规范。
- `references/anti-cheat-checklist.md`：反作弊检查清单（含第六点五节字符限制实测检查点、第八节防阻塞与证据来源）。
- `../playwright-automation/references/execution-anti-blockage.md`：**V1.9 必读**——data_pool.json 协议、锚定式定位、交互后置校验、BLOCKED 自动诊断与三类细分、证据来源绑定。
- `assets/execution_record.schema.json`：`blocked_subtype` / `evidence_source_selector` 字段定义（BLOCKED 三类统计口径）。
- `../playwright-automation/references/character-limit-verification.md`：maxlength 属性核对与超限输入验证的 Playwright 标准片段。
- `scripts/init_run.py`：初始化 run，固化 plan。
- `scripts/record_case.py`：唯一写执行记录的通道。
- `scripts/checkpoint.py`：断点续跑/进度。
- `scripts/seal_evidence.py`：证据密封 manifest。
- `scripts/verify_run.py`：独立验证器（核心）。
- `scripts/replay_sample.py`：抽样重放清单。
- `scripts/audit_report.py`：生成人工可读 HTML。
- `assets/plan.template.json`：plan 模板（用户需提供自己的 plan.json）。
- `assets/execution_record.schema.json`：执行记录结构。
- `assets/run_manifest.template.json`：run 清单模板。
