#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""由固化的计划与结果生成执行结果表（CSV BOM）与 Markdown 报告。

零依赖：仅 Python 标准库。
用法: python render_report.py --run-dir <dir> [--executor 标识] [--round 第一轮] [--force]

默认必须先通过 check_completeness.py 自检（存在 check.json 且 verdict=complete），
否则拒绝出报告——防止用「只跑 1 条就 100% 通过」的残缺数据误导评审。
--force 可强制生成（报告会标注自检未通过）。
"""
import argparse
import csv
import json
import os
import sys
from collections import Counter
from datetime import datetime, timezone

STATUS_ORDER = ["passed", "failed", "blocked", "skipped", "not_run"]
STATUS_ZH = {"passed": "通过", "failed": "失败", "blocked": "阻塞",
             "skipped": "跳过", "not_run": "未执行"}


def main():
    ap = argparse.ArgumentParser(description="生成冒烟测试报告")
    ap.add_argument("--run-dir", required=True)
    ap.add_argument("--executor", default="manual", help="执行人标识")
    ap.add_argument("--round", default="第一轮")
    ap.add_argument("--force", action="store_true", help="自检未通过也强制出报告（会标注）")
    args = ap.parse_args()

    # Guard: refuse to render a report from an unverified/incomplete run.
    check_path = os.path.join(args.run_dir, "check.json")
    verdict = None
    if os.path.exists(check_path):
        try:
            with open(check_path, "r", encoding="utf-8") as f:
                verdict = json.load(f).get("verdict")
        except (json.JSONDecodeError, OSError):
            verdict = None
    if verdict != "complete" and not args.force:
        print("自检未通过或未运行 check_completeness.py，拒绝生成报告。", file=sys.stderr)
        print("  先运行: python check_completeness.py --run-dir <dir> --json <dir>/check.json", file=sys.stderr)
        print("  确需强制出报告请加 --force（会标注自检未通过）", file=sys.stderr)
        return 1

    with open(os.path.join(args.run_dir, "plan.json"), "r", encoding="utf-8") as f:
        plan = json.load(f)
    results_path = os.path.join(args.run_dir, "results.jsonl")
    if not os.path.exists(results_path):
        print("results.jsonl 不存在", file=sys.stderr)
        return 1
    with open(results_path, "r", encoding="utf-8") as f:
        records = [json.loads(line) for line in f if line.strip()]
    by_case = {r["case"]: r for r in records}
    case_map = {c["case"]: c for c in plan["cases"]}

    counts = Counter(r.get("status") for r in records)
    total = len(plan["cases"])
    passed, failed = counts["passed"], counts["failed"]
    pass_rate = f"{passed / (passed + failed) * 100:.1f}%" if (passed + failed) else "N/A"
    exec_rate = f"{(passed + failed) / total * 100:.1f}%" if total else "N/A"

    # CSV (UTF-8 BOM)
    csv_path = os.path.join(args.run_dir, "执行结果表.csv")
    with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["用例编号", "用例标题", "所属模块", "优先级", "执行状态", "实际结果",
                    "原因说明", "证据路径", "执行时间", "执行轮次", "执行人"])
        for cid in [c["case"] for c in plan["cases"]]:
            c = case_map[cid]
            r = by_case.get(cid, {})
            w.writerow([cid, c.get("title", ""), c.get("module", ""), c.get("priority", ""),
                        STATUS_ZH.get(r.get("status", ""), r.get("status", "未执行")),
                        r.get("actual", ""), r.get("reason", ""), r.get("evidence", ""),
                        r.get("ts", ""), args.round, args.executor])

    # Markdown
    lines = [
        "# 冒烟测试执行报告",
        "",
        f"- RUN_ID: {plan.get('run_id', '')}",
        f"- 执行模式: {args.executor}",
        f"- 执行轮次: {args.round}",
        f"- 生成时间: {datetime.now(timezone.utc).isoformat()}",
        f"- 用例总数: {total}",
        "",
    ]
    if args.executor.lower() == "stub":
        lines = ["# 冒烟测试执行报告", "",
                 "> **注意：本报告由 stub 模式生成，数据为模拟结果，不可作为真实测试结论。**", ""] + lines[2:]
    if verdict != "complete":
        lines.insert(3, f"> **注意：完成度自检结论为 {verdict or '未运行'}，本报告不完整，不得作为验收依据。**")

    lines += ["## 概览", "", "| 状态 | 数量 | 占比 |", "|------|------|------|"]
    for st in STATUS_ORDER:
        n = counts[st]
        pct = f"{n / total * 100:.1f}%" if total else "0%"
        lines.append(f"| {STATUS_ZH[st]} ({st}) | {n} | {pct} |")
    lines += ["", f"**通过率**: {passed} / ({passed} + {failed}) = {pass_rate}",
              f"**执行率**: ({passed} + {failed}) / {total} = {exec_rate}", ""]

    pending = [(cid, by_case[cid]) for cid in [c["case"] for c in plan["cases"]]
               if cid in by_case and by_case[cid].get("status") in ("blocked", "skipped", "not_run")]
    lines += ["## 未执行项及原因", ""]
    if pending:
        lines += ["| 用例编号 | 状态 | 原因 |", "|---------|------|------|"]
        for cid, r in pending:
            lines.append(f"| {cid} | {STATUS_ZH[r['status']]} | {r.get('reason','')} |")
    else:
        lines.append("无")

    lines += ["", "## 失败项", ""]
    fails = [(cid, by_case[cid]) for cid in [c["case"] for c in plan["cases"]]
             if cid in by_case and by_case[cid].get("status") == "failed"]
    if fails:
        lines += ["| 用例编号 | 实际结果 | 证据 |", "|---------|---------|------|"]
        for cid, r in fails:
            lines.append(f"| {cid} | {r.get('actual','')} | {r.get('evidence','') or '无'} |")
    else:
        lines.append("无")

    lines += ["", "## 逐用例明细", "", "| 用例编号 | 标题 | 优先级 | 状态 | 实际结果/原因 |",
              "|---------|------|--------|------|--------------|"]
    for cid in [c["case"] for c in plan["cases"]]:
        c = case_map[cid]
        r = by_case.get(cid, {})
        detail = r.get("actual") or r.get("reason") or "—"
        lines.append(f"| {cid} | {c.get('title','')} | {c.get('priority','')} | "
                     f"{STATUS_ZH.get(r.get('status',''), '未执行')} | {detail} |")

    lines += ["", "## 产物", "",
              f"- `{os.path.join(args.run_dir, 'plan.json')}`",
              f"- `{os.path.join(args.run_dir, 'plan.sha256')}`",
              f"- `{csv_path}`"]

    md_path = os.path.join(args.run_dir, "执行结果表.md")
    with open(md_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")

    print(f"已生成: {csv_path}")
    print(f"已生成: {md_path}")
    print(f"通过率 {pass_rate} | 执行率 {exec_rate}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
