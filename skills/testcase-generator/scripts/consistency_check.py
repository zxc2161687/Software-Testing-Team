#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""xlsx 与 csv 一致性 + xlsx 格式校验。

校验项：
- xlsx 单 sheet、sheet 名、冻结首行 A2、自动筛选
- xlsx 与 csv 行数、列数一致
- 逐单元格内容一致（换行归一化后比较）

用法:
    python consistency_check.py --xlsx 测试用例.xlsx --csv 测试用例.csv [--sheet 测试用例]

退出码: 0=一致; 1=不一致; 2=读取错误。
"""
import argparse
import csv
import sys

try:
    from openpyxl import load_workbook
except ImportError:
    print("缺少依赖 openpyxl。请运行：python -m pip install openpyxl", file=sys.stderr)
    sys.exit(2)


def norm(v):
    if v is None:
        return ""
    return str(v).replace("\r\n", "\n").replace("\r", "\n")


def main():
    ap = argparse.ArgumentParser(description="xlsx/csv 一致性校验")
    ap.add_argument("--xlsx", required=True)
    ap.add_argument("--csv", required=True)
    ap.add_argument("--sheet", default="测试用例")
    args = ap.parse_args()

    try:
        with open(args.csv, "r", encoding="utf-8-sig", newline="") as f:
            c_rows = [[norm(x) for x in row] for row in csv.reader(f)]
    except Exception as e:
        print(f"读取 CSV 失败：{e}", file=sys.stderr)
        return 2
    try:
        wb = load_workbook(args.xlsx)
    except Exception as e:
        print(f"读取 xlsx 失败：{e}", file=sys.stderr)
        return 2

    problems = []
    if len(wb.sheetnames) != 1:
        problems.append(f"xlsx 应只有 1 个 sheet，实际 {len(wb.sheetnames)}：{wb.sheetnames}")
    sheet_name = args.sheet if args.sheet in wb.sheetnames else wb.sheetnames[0]
    ws = wb[sheet_name]
    if sheet_name != args.sheet:
        problems.append(f"sheet 名应为「{args.sheet}」，实际「{sheet_name}」")
    if ws.freeze_panes != "A2":
        problems.append(f"未冻结首行，freeze_panes={ws.freeze_panes}")
    if not ws.auto_filter.ref:
        problems.append("未开启自动筛选")

    x_rows = [[norm(v) for v in row] for row in ws.iter_rows(values_only=True)]
    while x_rows and all(v == "" for v in x_rows[-1]):
        x_rows.pop()

    if len(x_rows) != len(c_rows):
        problems.append(f"行数不一致：xlsx={len(x_rows)} csv={len(c_rows)}")

    ncols = min(len(x_rows[0]) if x_rows else 0, len(c_rows[0]) if c_rows else 0)
    if x_rows and c_rows and len(x_rows[0]) != len(c_rows[0]):
        problems.append(f"列数不一致：xlsx={len(x_rows[0])} csv={len(c_rows[0])}")

    diff_cells = []
    for i in range(min(len(x_rows), len(c_rows))):
        for j in range(ncols):
            a, b = x_rows[i][j], c_rows[i][j]
            if a != b:
                diff_cells.append((i + 1, j + 1, a[:40], b[:40]))
    if diff_cells:
        problems.append(f"有 {len(diff_cells)} 个单元格不一致")
        for d in diff_cells[:10]:
            problems.append(f"  行{d[0]}列{d[1]}: xlsx={d[2]!r} csv={d[3]!r}")

    print("# 一致性校验报告")
    print(f"- xlsx：{args.xlsx}（sheet={sheet_name}，行={len(x_rows)}，"
          f"列={len(x_rows[0]) if x_rows else 0}）")
    print(f"- csv ：{args.csv}（行={len(c_rows)}，列={len(c_rows[0]) if c_rows else 0}）")
    if problems:
        print("\n结论：FAIL")
        for p in problems:
            print(f"- {p}")
        return 1
    print("\n结论：PASS（行数、列数、逐格内容一致；单 sheet、冻结首行、自动筛选均合规）")
    return 0


if __name__ == "__main__":
    sys.exit(main())