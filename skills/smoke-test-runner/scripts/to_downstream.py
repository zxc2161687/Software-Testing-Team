#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""桥接：smoke 执行结果表 -> 下游（defect-submitter / test-report-generator）执行结果表。

补齐缺口：smoke 的 11 列结果表无「关联功能点」列，而 defect-submitter 的 A/C 检查
需要该列做 R/FP/TP 追溯。本脚本从用例 CSV 的备注列（来源：FP-xxx[,TP-xxx]）派生该列，
并保留 smoke 的中文状态与证据路径，输出下游可直接消费的结果表。

用法:
  python to_downstream.py --smoke <smoke执行结果表.csv> --cases <测试用例.csv> \
      --out <04测试执行/用例执行结果表.csv>
"""
import argparse, csv, os, re


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--smoke", required=True)
    ap.add_argument("--cases", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    fp_by_case = {}
    with open(a.cases, encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            note = r.get("备注") or ""
            fp_by_case[r["用例编号"].strip()] = ",".join(re.findall(r"FP-\d+|TP-[A-Za-z0-9]+-\d+", note))
    with open(a.smoke, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    cols = list(rows[0].keys()) if rows else []
    if "关联功能点" not in cols:
        cols.insert(4, "关联功能点")
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        for r in rows:
            r.setdefault("关联功能点", fp_by_case.get(r.get("用例编号", "").strip(), ""))
            w.writerow(r)
    print(f"wrote {len(rows)} rows -> {a.out}")


if __name__ == "__main__":
    main()
