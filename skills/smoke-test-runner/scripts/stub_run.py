#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""stub 模式：从已固化的 plan 生成确定性模拟结果，写入 results.jsonl。

仅用于流程演练与 Skill 调试，产出不可作为真实测试结论（报告会打水印）。
结果通过调用 record_result.py 写入，保持同一哈希链与校验规则。

零依赖：仅 Python 标准库。
用法:
    python stub_run.py --run-dir <dir> [--ratio "7:2:1"]

--ratio 为 passed:failed:blocked 的比例，默认 7:2:1；按用例在 plan 中的顺序确定性分配。
退出码: 0=成功; 1=失败。
"""
import argparse
import json
import os
import subprocess
import sys


def main():
    ap = argparse.ArgumentParser(description="stub 模式生成模拟执行结果")
    ap.add_argument("--run-dir", required=True)
    ap.add_argument("--ratio", default="7:2:1", help="passed:failed:blocked 比例，默认 7:2:1")
    args = ap.parse_args()

    plan_path = os.path.join(args.run_dir, "plan.json")
    if not os.path.exists(plan_path):
        print("plan.json 不存在", file=sys.stderr)
        return 1
    with open(plan_path, "r", encoding="utf-8") as f:
        plan = json.load(f)

    try:
        parts = [int(x) for x in args.ratio.split(":")]
        if len(parts) != 3 or any(x < 0 for x in parts) or sum(parts) == 0:
            raise ValueError
    except ValueError:
        print("--ratio 格式应为 passed:failed:blocked，如 7:2:1", file=sys.stderr)
        return 1
    p, f, b = parts
    cycle = p + f + b

    record_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "record_result.py")
    total_ok = 0
    for i, c in enumerate(plan["cases"]):
        bucket = i % cycle
        cid = c["case"]
        if bucket < p:
            status, extra = "passed", ["--actual", f"[stub] {cid} 按预期表现，此为模拟结果"]
        elif bucket < p + f:
            status, extra = "failed", ["--actual", f"[stub] {cid} 实际与预期不一致，此为模拟结果"]
        else:
            status, extra = "blocked", ["--reason", "[stub] 模拟前置条件不满足"]

        cmd = [sys.executable, record_script, "--run-dir", args.run_dir,
               "--case", cid, "--status", status] + extra
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode != 0:
            print(f"记录 {cid} 失败: {r.stderr.strip()}", file=sys.stderr)
            return 1
        total_ok += 1

    print(f"stub 模式已写入 {total_ok} 条模拟结果（比例 {args.ratio}）")
    print("注意：这些数据仅用于流程演练，不得作为真实测试结论")
    return 0


if __name__ == "__main__":
    sys.exit(main())
