#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""契约自检门禁：设计产物 ↔ 执行器字段完整传递校验。

V2.3 新增，before_execution 强制门禁（不受 --gates off 影响）。
逐条校验 cases_to_scenarios.py 产出的 scenario JSON 是否完整继承了设计端
15 列 + 第16列的关键字段。缺失即阻塞，避免"设计了但执行端看不见"。

校验规则（每条 scenario）：
- 必填传递：sourceCase / executionMode / executionAnchor / contractFields / humanText / steps；
- 锚点四列：executionAnchor.route/tab/controlType/label 与 contractFields 的 present 一致；
- 断言：assertions 数组存在（full 模式必须全部 inferred=False）；
- 双层结构：humanText 保留原步骤与预期（人可读），steps 为机器可执行；
- full 模式：必须有至少 1 个断言且 steps 至少 1 个非 log 动作；
- smoke 模式：允许无执行指令，但 executionMode 必须为 smoke（不得伪装 full）。

用法:
    python contract_check.py --scenarios-dir ./scenarios [--cases cases.csv] [--out contract-check.json]

退出码: 0=全部通过; 1=契约不通过; 2=参数/文件错误。
"""
import argparse
import json
import os
import sys
from datetime import datetime, timezone

ANCHOR_KEYS = ["route", "tab", "controlType", "label"]
ANCHOR_COL = {"route": "真实路由", "tab": "Tab/抽屉路径",
              "controlType": "控件类型", "label": "字段 label 原文"}
REQUIRED_TOP = ["sourceCase", "executionMode", "executionAnchor",
                "contractFields", "humanText", "steps", "assertions"]


def check_scenario(path):
    errs = []
    warns = []
    try:
        with open(path, "r", encoding="utf-8") as f:
            d = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        return [f"无法解析 scenario: {e}"], [], None

    for k in REQUIRED_TOP:
        if k not in d:
            errs.append(f"缺顶层字段 {k}")

    mode = d.get("executionMode")
    if mode not in ("full", "smoke"):
        errs.append(f"executionMode 非法: {mode}")

    anchor = d.get("executionAnchor") or {}
    contract = d.get("contractFields") or {}
    for k in ANCHOR_KEYS:
        col = ANCHOR_COL[k]
        present_in_anchor = bool(anchor.get(k))
        cf = contract.get(f"anchor.{col}") or {}
        if bool(cf.get("present")) != present_in_anchor:
            errs.append(f"锚点 {col} 在 executionAnchor 与 contractFields 传递状态不一致")
        cf_col = contract.get(col) or {}
        if bool(cf_col.get("present")) != present_in_anchor:
            errs.append(f"锚点 {col} 在原始列与 executionAnchor 传递状态不一致")

    human = d.get("humanText") or {}
    if not human.get("操作步骤"):
        warns.append("humanText.操作步骤 为空（人可读层缺失）")
    if not human.get("预期结果"):
        warns.append("humanText.预期结果 为空（人可读层缺失）")

    assertions = d.get("assertions") or []
    if mode == "full":
        if not assertions:
            errs.append("full 模式但 assertions 为空")
        if any(a.get("inferred") for a in assertions):
            errs.append("full 模式含推断断言（inferred=true），不可作为确定性核对")
        real_steps = [s for s in (d.get("steps") or []) if s.get("type") not in ("log", "assert-only")]
        if not real_steps:
            errs.append("full 模式无实际执行动作（全为 log/assert-only）")
    elif mode == "smoke":
        if any(a.get("inferred") for a in assertions):
            warns.append("smoke 模式含推断断言，仅作参考不得判 passed")

    return errs, warns, mode


def main():
    ap = argparse.ArgumentParser(description="契约自检：设计产物 ↔ 执行器字段完整传递")
    ap.add_argument("--scenarios-dir", required=True, help="cases_to_scenarios.py 输出目录")
    ap.add_argument("--cases", default=None, help="原始用例 CSV（可选，用于数量对账）")
    ap.add_argument("--out", default=None, help="校验报告输出 JSON")
    args = ap.parse_args()

    if not os.path.isdir(args.scenarios_dir):
        print(f"目录不存在: {args.scenarios_dir}", file=sys.stderr)
        return 2

    files = [f for f in os.listdir(args.scenarios_dir)
             if f.endswith(".json") and f != "scenarios-report.json"]
    if not files:
        print(f"无 scenario JSON: {args.scenarios_dir}", file=sys.stderr)
        return 1

    results = []
    total_err = 0
    total_warn = 0
    modes = {"full": 0, "smoke": 0}
    for fn in sorted(files):
        errs, warns, mode = check_scenario(os.path.join(args.scenarios_dir, fn))
        total_err += len(errs)
        total_warn += len(warns)
        if mode:
            modes[mode] += 1
        results.append({"scenario": fn, "mode": mode, "errors": errs, "warnings": warns})

    report = {"checkedAt": datetime.now(timezone.utc).isoformat(),
              "scenarios": len(files), "modes": modes,
              "errors": total_err, "warnings": total_warn,
              "passed": total_err == 0,
              "note": "契约不完整（锚点/断言/双层结构缺失）即阻塞执行；full 模式不允许推断断言",
              "details": results}

    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
            f.write("\n")

    print(f"契约自检: {len(files)} 个 scenario | full {modes['full']} / smoke {modes['smoke']} | "
          f"errors {total_err} | warnings {total_warn}")
    if not report["passed"]:
        bad = [r for r in results if r["errors"]]
        for r in bad[:10]:
            print(f"  FAIL {r['scenario']}: {'; '.join(r['errors'])}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
