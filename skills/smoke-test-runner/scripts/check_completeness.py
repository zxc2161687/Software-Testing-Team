#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""完成度自检 E1~E7，退出码 0=阻塞项全通过。

零依赖：仅 Python 标准库。
用法: python check_completeness.py --run-dir <dir> [--json out.json]
"""
import argparse
import hashlib
import json
import os
import sys
from collections import Counter

VAGUE = {"", "同上", "正常", "见预期", "符合预期", "无异常", "通过", "ok"}
BLOCKING = {"E1", "E2", "E5", "E6", "E7"}


def canonical_plan_hash(plan):
    return hashlib.sha256(json.dumps(plan, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":")).encode("utf-8")).hexdigest()


def main():
    ap = argparse.ArgumentParser(description="执行结果完成度自检")
    ap.add_argument("--run-dir", required=True)
    ap.add_argument("--json", default=None, help="可选：写出机器可读结果")
    args = ap.parse_args()

    plan_path = os.path.join(args.run_dir, "plan.json")
    results_path = os.path.join(args.run_dir, "results.jsonl")
    if not os.path.exists(plan_path):
        print("plan.json 不存在", file=sys.stderr)
        return 1
    if not os.path.exists(results_path):
        print("results.jsonl 不存在，未记录任何结果", file=sys.stderr)
        return 1

    with open(plan_path, "r", encoding="utf-8") as f:
        plan = json.load(f)
    plan_ids = [c["case"] for c in plan["cases"]]
    with open(results_path, "r", encoding="utf-8") as f:
        records = [json.loads(line) for line in f if line.strip()]

    expected_hash = canonical_plan_hash(plan)
    checks = []
    problems = []

    # E1 行数
    ok = len(records) == len(plan_ids)
    checks.append(("E1", "行数一致", ok, f"记录 {len(records)} / 计划 {len(plan_ids)}"))
    if not ok: problems.append("E1: 结果记录数与计划用例数不一致")

    # E2 状态合法
    valid = {"passed", "failed", "blocked", "skipped", "not_run"}
    missing_status = [r.get("case") for r in records if r.get("status") not in valid]
    checks.append(("E2", "状态无空值", not missing_status,
                   f"非法状态 {len(missing_status)} 条"))
    if missing_status: problems.append(f"E2: 非法/空状态: {missing_status}")

    # E3 实际结果具体
    vague = [r.get("case") for r in records
             if r.get("status") in ("passed", "failed")
             and str(r.get("actual", "")).strip().lower() in VAGUE]
    checks.append(("E3", "实际结果具体", not vague, f"模糊 {len(vague)} 条"))
    if vague: problems.append(f"E3: 实际结果为空或模糊: {vague}")

    # E4 原因完整
    no_reason = [r.get("case") for r in records
                 if r.get("status") in ("blocked", "skipped", "not_run")
                 and not str(r.get("reason", "")).strip()]
    checks.append(("E4", "原因完整", not no_reason, f"缺原因 {len(no_reason)} 条"))
    if no_reason: problems.append(f"E4: 缺原因说明: {no_reason}")

    # E5 编号一致（无增删、无重复）
    rec_ids = [r.get("case") for r in records]
    ok = set(rec_ids) == set(plan_ids) and len(rec_ids) == len(set(rec_ids))
    checks.append(("E5", "编号一致", ok, "无增删重复" if ok else "编号不匹配或重复"))
    if not ok: problems.append("E5: 结果编号与计划不一致或有重复")

    # E6 统计自洽
    ok = len(records) == len(plan_ids) and sum(Counter(r.get("status") for r in records).values()) == len(records)
    checks.append(("E6", "统计自洽", ok, f"状态分布 {dict(Counter(r.get('status') for r in records))}"))
    if not ok: problems.append("E6: 状态统计与总数不符")

    # E7 哈希链
    prev = expected_hash
    chain_bad = []
    for r in records:
        if r.get("prev_hash") != prev:
            chain_bad.append(r.get("case"))
        prev = r.get("hash", "")
    checks.append(("E7", "哈希链完整", not chain_bad, f"断裂 {len(chain_bad)} 处"))
    if chain_bad: problems.append(f"E7: 哈希链断裂于: {chain_bad}")

    print("=" * 52)
    print("  完成度自检 E1~E7")
    print("=" * 52)
    for code, name, ok, detail in checks:
        flag = "PASS" if ok else "FAIL"
        mark = "阻塞" if code in BLOCKING else "重要"
        print(f"  {flag}  {code} {name} [{mark}]  {detail}")
    print("-" * 52)

    blocking_fail = [c[0] for c in checks if c[0] in BLOCKING and not c[2]]
    if problems:
        print("问题清单:")
        for p in problems:
            print(f"  - {p}")
    if blocking_fail:
        print(f"\n结论: incomplete —— 阻塞项未通过: {', '.join(blocking_fail)}")
        code = 1
    elif any(not c[2] for c in checks):
        print("\n结论: incomplete —— 重要项未通过，见问题清单")
        code = 1
    else:
        print("\n结论: complete —— 全部通过")
        code = 0

    if args.json:
        payload = {"checks": [{"code": c[0], "name": c[1], "ok": c[2], "detail": c[3]} for c in checks],
                   "problems": problems, "blocking_fail": blocking_fail,
                   "verdict": "complete" if code == 0 else "incomplete"}
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
            f.write("\n")
    return code


if __name__ == "__main__":
    sys.exit(main())
