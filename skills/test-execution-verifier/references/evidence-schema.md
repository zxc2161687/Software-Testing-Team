# 证据字段与目录规范

**执行记录字段（每行一个 JSON）：**

| 字段 | 必填 | 说明 |
|---|---|---|
| `case_id` | 是 | 必须在 plan 中 |
| `run_id` | 是 | |
| `status` | 是 | passed/failed/blocked/skipped |
| `command` | 是 | 实际命令 |
| `exit_code` | 是 | 进程退出码 |
| `duration_s` | 是 | 用于时长下限检查 |
| `start_time` / `end_time` | 是 | ISO8601 |
| `evidence_dir` | passed/failed 必填 | 相对 run 目录 |
| `evidence_hashes` | 是 | 由脚本计算，Agent 不可写 |
| `reason` | skipped/blocked 必填 | 格式：`BLOCKED_<子类>: <具体原因>` |
| `blocked_subtype`（V1.9 建议 15） | blocked 必填 | `BLOCKED_NO_DATA` / `BLOCKED_LOCATOR` / `BLOCKED_BASELINE`；非 blocked 填 `N/A` |
| `evidence_source_selector`（V1.9 建议 13） | 断言类必填 | 实测值的 DOM 来源选择器，如 `.el-form-item:has-text('状态') .el-select-dropdown__item`；禁止从页面其他区域旁证 |
| `env_fingerprint` | 是 | commit/OS/浏览器/依赖 |
| `prev_hash` / `record_hash` | 是 | 哈希链，防篡改 |

**证据目录规范：**

```
evidence/<case_id>/
├── stdout.log
├── stderr.log
├── screenshot.png   # UI
├── trace.zip        # UI/API
├── response.json    # API
└── meta.json        # 时间戳、命令、环境
```

> 说明：字段表与目录结构取自来源文档。注意来源文档存在一处内部不一致（env_fingerprint 在字段表标为"必填"，但 `record_case.py` 源码中该字段默认可为 null 且验证器未强制检查），实现按源码原文保留，不擅自收紧校验。

## V1.9 BLOCKED 三类统计口径（建议 15）

全量执行结果 JSON（`execution_records.jsonl` 汇总）须按 `blocked_subtype` 分列统计，禁止合并为单一「阻塞」：

| 子类 | 判定条件 | 独立重试 / 诊断策略 | 证据要求 |
|---|---|---|---|
| `BLOCKED_NO_DATA` | data_dependency 未满足 / data_pool.json 缺键 / 页面显示 0 条 | 重跑 data_seeding，1 次造数重试 | env-snapshot.json + 造数失败日志 |
| `BLOCKED_LOCATOR` | 四级锚定不唯一 / 交互后置校验失败 / 找不到 | 遍历 Tab → 高级筛选 → 有头复现，2 次定位重试 | DOM 快照 + ui-discovery-diff.json |
| `BLOCKED_BASELINE` | baseline_ref 缺失 / 基线文件不存在 / 无法逐字对照 | 退回 testcase-generator 补基线内联，0 次执行重试 | 缺基线清单 + baseline_ref 原文 |

- `status` 仍为 `blocked` 基态，子类写入 `blocked_subtype` 并在 `reason` 前缀标注；
- 报告侧须分列三类条数与占比，并与 812 条真实执行数据的原因分布对照（128/107/49/39/37/31/15/13/6/5）。
