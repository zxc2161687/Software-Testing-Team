# test-execution-verifier

> 来源文档只在目录结构中列出 README.md，未提供正文。本文件按来源文档已有的目录结构、SKILL.md 与标准流程组织，未新增功能定义。

强制走工具链记录每个用例、固化计划、生成证据包、密封哈希、独立对账验证，并输出人工可审的 HTML 报告。用于降低执行中断、偷懒、虚假执行、漏跑跳跑。

## 目录结构

```
Test-execution-verifier/
├── SKILL.md
├── references/
│   ├── verification-profiles.md      # 不同要求 → 不同验证链路
│   ├── evidence-schema.md            # 证据字段与目录规范
│   └── anti-cheat-checklist.md       # 反作弊检查清单
├── scripts/
│   ├── init_run.py                   # 初始化 run，固化 plan
│   ├── record_case.py                # 唯一写执行记录的通道
│   ├── checkpoint.py                 # 断点续跑/进度
│   ├── seal_evidence.py              # 证据密封 manifest
│   ├── verify_run.py                 # 独立验证器（核心）
│   ├── replay_sample.py              # 抽样重放清单
│   └── audit_report.py               # 生成人工可读 HTML
├── assets/
│   ├── plan.template.json
│   ├── execution_record.schema.json
│   └── run_manifest.template.json
└── README.md
```

## 快速流程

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

plan.json 由使用者提供，可参考 `assets/plan.template.json`；必须在 cases 数组中给出非空用例列表且 case_id 不重复。

## 输出

- runs/<RUN_ID>/plan.json：计划快照（含 hash）
- runs/<RUN_ID>/execution_records.jsonl：逐用例记录（哈希链）
- runs/<RUN_ID>/evidence/：证据目录
- runs/<RUN_ID>/manifest.sha256：证据 sealing
- runs/<RUN_ID>/verification_report.json：机器验证结果
- runs/<RUN_ID>/audit.html：人工可读全链路报告
- runs/<RUN_ID>/replay_plan.json：抽样重放清单
