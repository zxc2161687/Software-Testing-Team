#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 11 列用例 CSV 筛选冒烟范围，固化计划并计算哈希。

零依赖：仅 Python 标准库。
用法:
    python select_cases.py --cases cases.csv --out smoke-run/ \
        [--priority P0] [--module 工作台-任务中心] [--ids TC-0001,TC-0002] [--run-id RUN-001]

退出码: 0=成功; 1=失败; 2=参数错误。
"""
import argparse
import csv
import hashlib
import json
import os
import sys
from datetime import datetime, timezone

REQUIRED = ["用例编号", "用例标题", "优先级"]


def plan_hash(plan):
    canonical = json.dumps(plan, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def main():
    ap = argparse.ArgumentParser(description="筛选冒烟用例并固化计划")
    ap.add_argument("--cases", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--priority", default="P0", help="优先级筛选，默认 P0；传 all 表示不限")
    ap.add_argument("--module", default=None, help="模块筛选（包含匹配）")
    ap.add_argument("--ids", default=None, help="用例编号列表，逗号分隔（与优先级/模块为交集）")
    ap.add_argument("--run-id", default=None)
    args = ap.parse_args()

    try:
        with open(args.cases, "r", encoding="utf-8-sig", newline="") as f:
            rows = list(csv.DictReader(f))
    except OSError as e:
        print(f"读取失败: {e}", file=sys.stderr)
        return 1
    if not rows:
        print("CSV 为空", file=sys.stderr)
        return 1

    missing = [c for c in REQUIRED if c not in rows[0]]
    if missing:
        print(f"缺少必需列: {', '.join(missing)}", file=sys.stderr)
        return 1

    ids = {x.strip() for x in args.ids.split(",") if x.strip()} if args.ids else None
    selected = []
    for r in rows:
        cid = (r.get("用例编号") or "").strip()
        if not cid:
            continue
        if args.priority.lower() != "all" and (r.get("优先级") or "").strip() != args.priority:
            continue
        if args.module and args.module not in (r.get("所属模块") or ""):
            continue
        if ids is not None and cid not in ids:
            continue
        selected.append({
            "case": cid,
            "title": (r.get("用例标题") or "").strip(),
            "module": (r.get("所属模块") or "").strip(),
            "priority": (r.get("优先级") or "").strip(),
            "type": (r.get("用例类型") or "").strip(),
        })

    if not selected:
        print("没有符合筛选条件的用例", file=sys.stderr)
        return 1

    run_id = args.run_id or "RUN-" + datetime.now().strftime("%Y%m%d-%H%M%S")
    run_dir = os.path.join(args.out, run_id)
    os.makedirs(run_dir, exist_ok=True)

    plan = {
        "run_id": run_id,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "source_cases": os.path.abspath(args.cases),
        "filter": {"priority": args.priority, "module": args.module, "ids": sorted(ids) if ids else None},
        "total": len(selected),
        "cases": selected,
    }
    plan_path = os.path.join(run_dir, "plan.json")
    with open(plan_path, "w", encoding="utf-8") as f:
        json.dump(plan, f, ensure_ascii=False, indent=2)
        f.write("\n")

    h = plan_hash(plan)
    with open(os.path.join(run_dir, "plan.sha256"), "w", encoding="utf-8") as f:
        f.write(h + "\n")

    print(f"RUN_ID: {run_id}")
    print(f"选中 {len(selected)} 条用例（优先级={args.priority}" +
          (f", 模块={args.module}" if args.module else "") + "）")
    print(f"计划: {plan_path}")
    print(f"哈希: {h}")
    for c in selected:
        print(f"  {c['case']}  {c['priority']}  {c['title']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
