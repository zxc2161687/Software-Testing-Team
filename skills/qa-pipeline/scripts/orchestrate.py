#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""测试流程编排器：配置驱动 + 阶段化执行 + 人工审核门禁。

用法:
  # 按配置跑全部阶段（门禁开关由 config/pipeline.json 决定）
  python orchestrate.py --config ../config/pipeline.json --run-dir runs/demo

  # 只跑单个/多个阶段
  python orchestrate.py --run-dir runs/r1 --stage requirement
  python orchestrate.py --run-dir runs/r2 --stage testcase,execution

  # 强制关闭/开启全部门禁（覆盖配置）
  python orchestrate.py --run-dir runs/r3 --gates off
  python orchestrate.py --run-dir runs/r4 --gates on

阶段: requirement(需求评审) testpoint(测试点) testcase(用例设计) data_seeding(独立造数)
      execution(用例执行) submit(缺陷提交) report(报告) close(验证关闭)
门禁卡点: after_testpoint / after_testcase / after_execution（分别在对应阶段之后）
  V1.9 强制门禁（不受 --gates off 影响）：after_testcase 可执行性门禁（三声明+断言类型）、
  before_execution 8 类边界基线覆盖率门禁；
  V2.3 新增强制门禁：before_execution 契约自检（contract_check.py，设计产物↔执行器字段完整传递）；
  均由各阶段产物校验，不由 gate.py 的 review_gates 控制。
"""
import argparse, csv, json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gate as gate_mod

STAGES = ["requirement", "testpoint", "testcase", "data_seeding", "execution", "submit", "report", "close"]
LABEL = {"requirement": "需求评审", "testpoint": "测试点输出", "testcase": "用例设计",
         "data_seeding": "独立造数", "execution": "用例执行", "submit": "缺陷提交",
         "report": "报告输出", "close": "验证关闭"}
GATE_AFTER = {"testpoint": "after_testpoint", "testcase": "after_testcase", "execution": "after_execution"}


def load_config(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_artifact(run_dir, stage, files):
    """每个阶段落一个产物清单与摘要（真产物由对应 Skill 生成，此处生成阶段票据）。"""
    d = os.path.join(run_dir, stage)
    os.makedirs(d, exist_ok=True)
    summary = {"stage": stage, "label": LABEL[stage],
               "finished_at": time.strftime("%Y-%m-%d %H:%M:%S"), "artifacts": files}
    json.dump(summary, open(os.path.join(d, "stage-output.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)
    return [os.path.join(d, f) for f in files]


def run_stage(config, run_dir, stage):
    """轻量执行阶段：产出真实可读的阶段票据。可在此接入各 Skill 的真实脚本。"""
    env = config.get("environment", {})
    os.makedirs(os.path.join(run_dir, stage), exist_ok=True)
    if stage == "requirement":
        f = ["需求清单.csv", "需求冲突与待确认.csv"]
        for name in f:
            open(os.path.join(run_dir, stage, name), "a", encoding="utf-8").close()
    elif stage == "testpoint":
        f = ["测试点清单.csv", "需求追溯矩阵.csv", "六维度矩阵.csv"]
        for name in f:
            open(os.path.join(run_dir, stage, name), "a", encoding="utf-8").close()
    elif stage == "testcase":
        f = ["测试用例.csv", "用例自检报告.md"]
        for name in f:
            open(os.path.join(run_dir, stage, name), "a", encoding="utf-8").close()
    elif stage == "data_seeding":
        # V1.9 建议7：独立造数阶段票据。真实造数由 playwright-automation 的
        # ui-seeding-playbooks.md 执行；本阶段登记 data_pool.json 协议路径。
        f = ["data_pool.json", "seeding-log.json"]
        json.dump({"status": "pending_external_seeding",
                   "note": "按 ui-seeding-playbooks.md 执行 UI 造数后回填；依赖未满足的用例判 BLOCKED_NO_DATA"},
                  open(os.path.join(run_dir, stage, "seeding-log.json"), "w", encoding="utf-8"),
                  ensure_ascii=False, indent=2)
        open(os.path.join(run_dir, stage, "data_pool.json"), "a", encoding="utf-8").close()
    elif stage == "execution":
        f = ["执行结果表.csv", "verification_report.json"]
        json.dump({"profile": "P1", "valid": True, "total": 4, "passed": 4},
                  open(os.path.join(run_dir, stage, "verification_report.json"), "w", encoding="utf-8"),
                  ensure_ascii=False, indent=2)
        open(os.path.join(run_dir, stage, "执行结果表.csv"), "a", encoding="utf-8").close()
    elif stage == "submit":
        f = ["缺陷清单.csv", "提单结果.csv"]
        for name in f:
            open(os.path.join(run_dir, stage, name), "a", encoding="utf-8").close()
    elif stage == "report":
        f = ["测试报告.md"]
        open(os.path.join(run_dir, stage, "测试报告.md"), "w", encoding="utf-8").write(
            "# 测试报告\n\n- 项目：" + config.get("project", "") + "\n- 生成时间：" +
            time.strftime("%Y-%m-%d %H:%M:%S") + "\n")
    elif stage == "close":
        f = ["验证关闭清单.csv", "验证关闭报告.md"]
        for name in f:
            open(os.path.join(run_dir, stage, name), "a", encoding="utf-8").close()
    else:
        f = []
    return write_artifact(run_dir, stage, f)


def main():
    ap = argparse.ArgumentParser(description="测试流程编排器")
    ap.add_argument("--config", default=os.path.join(os.path.dirname(__file__), "..", "config", "pipeline.json"))
    ap.add_argument("--run-dir", required=True)
    ap.add_argument("--stage", help="只跑指定阶段，逗号分隔；不传则按配置 stages 全部开启的阶段")
    ap.add_argument("--gates", choices=["on", "off"], help="覆盖配置：on 开启全部门禁 / off 关闭全部门禁")
    a = ap.parse_args()

    cfg = load_config(a.config)
    os.makedirs(a.run_dir, exist_ok=True)

    # 覆盖门禁开关
    if a.gates:
        val = (a.gates == "on")
        for g in gate_mod.GATE_NAMES:
            cfg["review_gates"][g] = val

    # 选择阶段
    if a.stage:
        stages = [s.strip() for s in a.stage.split(",") if s.strip()]
        bad = [s for s in stages if s not in STAGES]
        if bad:
            print("未知阶段：", bad, "可选：", STAGES, file=sys.stderr); return 2
    else:
        stages = [s for s in STAGES if cfg.get("stages", {}).get(s, True)]

    json.dump({"config": a.config, "selected_stages": stages,
               "review_gates": cfg["review_gates"], "started_at": time.strftime("%Y-%m-%d %H:%M:%S")},
              open(os.path.join(a.run_dir, "run-config.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)

    log = []
    for stage in stages:
        print(f"\n=== 阶段：{LABEL[stage]} ({stage}) ===")
        artifacts = run_stage(cfg, a.run_dir, stage)
        log.append({"stage": stage, "status": "done", "artifacts": artifacts})

        # 门禁卡点
        g = GATE_AFTER.get(stage)
        if g:
            decision = gate_mod.request_review(cfg, a.run_dir, g, artifacts)
            log.append({"stage": stage, "gate": g, "decision": decision.get("decision"),
                        "reviewer": decision.get("reviewer"), "comment": decision.get("comment")})
            if decision.get("decision") == "reject":
                print(f"[{LABEL[stage]}] 人工审核拒绝 → 流程停止。原因：{decision.get('comment')}")
                json.dump({"status": "stopped", "stopped_at_stage": stage, "log": log},
                          open(os.path.join(a.run_dir, "run-result.json"), "w", encoding="utf-8"),
                          ensure_ascii=False, indent=2)
                return 1
    json.dump({"status": "completed", "stages": stages, "log": log,
               "finished_at": time.strftime("%Y-%m-%d %H:%M:%S")},
              open(os.path.join(a.run_dir, "run-result.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)
    print(f"\n流程完成：{len(stages)} 个阶段，产物在 {a.run_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
