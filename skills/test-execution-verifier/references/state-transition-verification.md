# 状态流转类用例的状态+日志双重校验（V3.3：UI 点击 + GET 只读断言）

> 🔴 **V3.3 红线**：状态流转操作（开始/暂停/恢复/取消/提交/审核/过账/撤回/作废等）**必须在 UI 上真实点击按钮**
> 完成，例如任务点「开始」按钮、单据点「提交审核」按钮。**禁止调用 PUT/POST 接口改状态**
> （如 `PUT /workspace/task/status` 改 status 字段 —— 这是 V3.3 明令禁止的）。
> 本文件的 state_verifier.py 只在 UI 点击**之后**用 **GET 查询接口**核对状态是否真的变了，是只读辅助断言。
>
> 来源：TC-0042 假通过事件。用例标 passed 但环境无进行中任务、无状态流转记录、截图是误点筛选 Tab。
> 根因：执行器只看"点到了文字"，未验证业务对象状态是否真的变化。V3.0.3 起，状态流转类用例必须走本校验。
>
> **V3.3 正确流程**：① Playwright 真实点击页面按钮触发流转 → ② 页面断言 Toast/状态标签
> → ③ `state_verifier.py`（GET 查询）核对状态字段与日志。三步缺一不可，尤其第①步不得用接口代替。

## 一、适用范围（必须校验的用例）

标题/步骤含以下动作词之一：
`提交 / 取消 / 审核 / 通过 / 驳回 / 过账 / 发单 / 核准 / 确认盘点 / 开始任务 / 暂停 / 完成 / 撤回 / 作废 / 关闭 / 重新提交 / 新增 / 删除 / 编辑`（增删改也涉及状态或记录落库，同样校验）。

全量 616 条中：状态流转类约 **198 条**，增删改类约 **114 条**，均应接入。

## 二、工具

`scripts/state_verifier.py`（标准库，零依赖）。

```bash
SC=<V3>/skills/test-execution-verifier/scripts/state_verifier.py
EV=<run>/evidence/<用例编号>

# 1) 操作前快照（在执行 UI 动作之前调用）
python3 "$SC" snapshot --case TC-0042 --evidence "$EV" --phase before \
  --entity task --key 17
# 或用单号自动定位：--order-no RFQ-2026-0003（不传 --key）

# 2) 执行 UI 动作（robust_case_runner.js）

# 3) 操作后快照
python3 "$SC" snapshot --case TC-0042 --evidence "$EV" --phase after --entity task --key 17

# 4) 对比判定（期望状态 + 期望日志动作）
python3 "$SC" compare --case TC-0042 --evidence "$EV" \
  --expect-status "已取消" --expect-log-action "取消"
# 退出码：0=校验通过；1=状态/日志不符合；2=数据不足（无ID/缺快照）
```

## 三、支持的实体（接口已实测）

| entity | 列表接口 | 详情接口 | 日志接口 |
|:--|:--|:--|:--|
| task | /workspace/task/list | /workspace/task/{id} | /workspace/task/log/list/{id} |
| approval | /workspace/approval/list | /workspace/approval/{id} | — |
| stock-in | /supply/inventory/stock-in/list | /supply/inventory/stock-in/{id} | — |
| stock-out | /supply/inventory/stock-out/list | /supply/inventory/stock-out/{id} | — |
| transfer | /supply/inventory/stock-transfer/list | /supply/inventory/stock-transfer/{id} | — |
| check | /supply/inventory/stock-check/list | /supply/inventory/stock-check/{id} | — |
| rework | /supply/inventory/material-rework/list | /supply/inventory/material-rework/{id} | — |
| rfq | /supply/rfq/list | /supply/rfq/{id} | — |
| purchase | /supply/purchase/request/list | /supply/purchase/request/{id} | — |
| invoice | /finance/invoice/list | /finance/invoice/{id} | — |
| project | /project/management/list | /project/management/{id} | — |

> 无专用日志接口的实体：用"状态变化"作为必要条件；有日志接口的（task）额外要求日志新增。

## 四、判定规则（作为 passed 必要条件）

1. **必须能定位实体**：无 ID / 单号匹配不到 → compare 返回 2 → 执行器标 blocked（reason="无法定位测试对象"）。
   这一条直接堵死 TC-0042 类"环境无进行中任务却报通过"。
2. **状态必须有可观测变化**（或有日志新增）：before.status == after.status 且 log 无新增 → 失败。
3. **期望状态/日志动作命中**（传入时）：期望"已取消"但 after 是"进行中" → 失败。
4. **证据文件**：`state_before.json` / `state_after.json`（含原始接口响应）/ `state_check.json`（判定依据）写入案例证据目录。
5. **否决权**：compare 失败时，即使 UI 点击成功、截图正常，也**不得标 passed**，只能 blocked/failed。

## 五、验证记录

- 真实接口调用：任务 17 状态"已取消"、日志 3 条 → snapshot 正确取回（exit 0）。
- 无操作对比：before/after 均"已取消"、日志无新增 → compare 返回失败（exit 1），理由写明"状态变化=False，日志新增=0"。
- 模拟真实流转：待开始→进行中、日志 2→3、期望命中 → compare 通过（exit 0）。
