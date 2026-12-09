#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""逐条记录执行结果，唯一允许写 results.jsonl 的入口，带哈希链。

零依赖：仅 Python 标准库。
用法:
    python record_result.py --run-dir <dir> --case TC-0001 --status passed \
        --actual "实际观察" [--evidence path] [--reason ""]

退出码: 0=成功; 1=失败; 2=参数错误。
"""
import argparse
import hashlib
import json
import os
import sys
from datetime import datetime, timezone

VALID = {"passed", "failed", "blocked", "skipped", "not_run"}
VAGUE = {"", "同上", "正常", "见预期", "符合预期", "无异常", "通过", "ok"}


def read_plan(run_dir):
    plan_path = os.path.join(run_dir, "plan.json")
    if not os.path.exists(plan_path):
        raise RuntimeError(f"plan.json 不存在: {plan_path}")
    with open(plan_path, "r", encoding="utf-8") as f:
        plan = json.load(f)
    hash_path = os.path.join(run_dir, "plan.sha256")
    if not os.path.exists(hash_path):
        raise RuntimeError("plan.sha256 不存在，计划未固化")
    with open(hash_path, "r", encoding="utf-8") as f:
        expected = f.read().strip()
    canonical = json.dumps(plan, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    actual = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    if actual != expected:
        raise RuntimeError("plan.json 与 plan.sha256 不符：计划被改动，禁止执行")
    return plan, expected


def compute_hash(prev_hash, record):
    payload = {"prev_hash": prev_hash,
               "case": record["case"], "status": record["status"],
               "actual": record.get("actual", ""), "reason": record.get("reason", ""),
               "evidence": record.get("evidence", ""), "ts": record["ts"]}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":")).encode("utf-8")).hexdigest()


def main():
    ap = argparse.ArgumentParser(description="记录一条执行结果")
    ap.add_argument("--run-dir", required=True)
    ap.add_argument("--case", required=True)
    ap.add_argument("--status", required=True, choices=sorted(VALID))
    ap.add_argument("--actual", default="")
    ap.add_argument("--reason", default="")
    ap.add_argument("--evidence", default="")
    args = ap.parse_args()

    try:
        plan, plan_hash = read_plan(args.run_dir)
    except (RuntimeError, json.JSONDecodeError, OSError) as e:
        print(f"计划校验失败: {e}", file=sys.stderr)
        return 1

    case_ids = {c["case"] for c in plan["cases"]}
    if args.case not in case_ids:
        print(f"用例 {args.case} 不在计划中", file=sys.stderr)
        return 1

    actual = args.actual.strip()
    reason = args.reason.strip()
    if args.status in ("passed", "failed") and actual.lower() in VAGUE:
        print(f"状态 {args.status} 必须提供具体实际结果（不得为空或模糊词）", file=sys.stderr)
        return 1
    if args.status in ("blocked", "skipped", "not_run") and not reason:
        print(f"状态 {args.status} 必须填写 reason", file=sys.stderr)
        return 1

    results_path = os.path.join(args.run_dir, "results.jsonl")
    prev_hash = plan_hash
    seen = set()
    if os.path.exists(results_path):
        with open(results_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                rec = json.loads(line)
                if rec["case"] in seen:
                    print(f"用例 {args.case} 可能重复记录：已有 {rec['case']}", file=sys.stderr)
                    return 1
                seen.add(rec["case"])
                prev_hash = rec["hash"]
    if args.case in seen:
        print(f"用例 {args.case} 已记录，禁止重复", file=sys.stderr)
        return 1

    record = {"case": args.case, "status": args.status, "actual": actual,
              "reason": reason, "evidence": args.evidence,
              "ts": datetime.now(timezone.utc).isoformat()}
    record["prev_hash"] = prev_hash
    record["hash"] = compute_hash(prev_hash, record)

    with open(results_path, "a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")

    print(f"记录 {args.case}: {args.status}")
    print(f"  已记录 {len(seen) + 1}/{plan['total']} 条")
    return 0


if __name__ == "__main__":
    sys.exit(main())
