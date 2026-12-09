#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""桥接：playwright-automation workflow-runner 的 report.json -> smoke-test-runner 结果记录。

补齐缺口：smoke-test-runner 原本只能 manual/stub 逐条写结果，无法直接消费
playwright-automation 的真实执行报告。本脚本把 report.json 的 passed/failed 映射为
smoke 的五态，并经 record_result.py 写入（保持哈希链），不直接编辑 results.jsonl。

用法:
  python import_playwright_results.py --run-dir <smoke-run/RUN_ID> \
      --reports "TC-0001=path/report.json,TC-0002=path/report.json" \
      --smoke-scripts <smoke-test-runner/scripts目录>
"""
import argparse, json, os, subprocess, sys


def main():
    ap = argparse.ArgumentParser(description="导入 Playwright 执行结果到 smoke 记录")
    ap.add_argument("--run-dir", required=True)
    ap.add_argument("--reports", required=True, help="CASE=report.json 逗号分隔")
    ap.add_argument("--smoke-scripts", default=os.path.dirname(os.path.abspath(__file__)))
    a = ap.parse_args()
    rec = os.path.join(a.smoke_scripts, "record_result.py")
    items = [x.split("=", 1) for x in a.reports.split(",") if "=" in x]
    ok = 0
    for case, path in items:
        try:
            d = json.load(open(path, encoding="utf-8"))
        except Exception as e:
            print(f"SKIP {case}: 读取失败 {e}"); continue
        s = d.get("summary", {})
        steps_ok = s.get("success_steps", 0)
        steps_fail = s.get("failed_steps", 0)
        asserts_fail = s.get("failed_assertions", 0)
        if steps_fail or asserts_fail:
            status = "failed"
            actual = (f"Playwright: 步骤{steps_ok}通过/{steps_fail}失败，断言失败{asserts_fail}；"
                      f"详见 {path}")
        elif steps_ok:
            status = "passed"
            actual = (f"Playwright: 步骤{steps_ok}通过，断言{s.get('passed_assertions',0)}通过；"
                      f"详见 {path}")
        else:
            status = "blocked"
            actual = f"Playwright 无步骤记录：{path}"
        cmd = [sys.executable, rec, "--run-dir", a.run_dir, "--case", case,
               "--status", status, "--actual", actual, "--evidence", path]
        p = subprocess.run(cmd, capture_output=True, text=True)
        if p.returncode == 0:
            ok += 1
            print(f"IMPORTED {case} -> {status}")
        else:
            print(f"FAIL {case}: {(p.stderr or p.stdout)[-200:]}")
    print(f"imported {ok}/{len(items)}")
    return 0 if ok == len(items) else 1


if __name__ == "__main__":
    sys.exit(main())
