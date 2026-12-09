#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""由用例 CSV 确定性生成 xlsx（单 sheet、冻结首行、自动筛选、自动换行）。

保证 xlsx 与 csv 同源同构、内容完全一致。

V2.3 模板说明：用例模板为 16 列（11 基础列 + 真实路由 / Tab-抽屉路径 / 控件类型 /
字段 label 原文 + 可选执行指令 JSON）。本脚本按 CSV 表头动态取列数，天然兼容 16 列；
前 11 列使用预设列宽，第 12–16 列使用默认列宽 20。第 12–15 列来自 UI 冒探，第 16 列为机器可执行指令。

用法:
    python csv_to_xlsx.py --input cases.csv --output 测试用例.xlsx

依赖: openpyxl（缺失时提示安装命令: python -m pip install openpyxl）
退出码: 0=成功; 1=失败（含依赖缺失）; 2=参数错误。
"""
import argparse
import csv
import sys

try:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
except ImportError:
    print("缺少依赖 openpyxl。请运行：python -m pip install openpyxl", file=sys.stderr)
    sys.exit(1)


def main():
    ap = argparse.ArgumentParser(description="用例 CSV 转 xlsx")
    ap.add_argument("--input", required=True, help="用例 CSV 路径")
    ap.add_argument("--output", required=True, help="输出 xlsx 路径")
    ap.add_argument("--sheet", default="测试用例", help="sheet 名称（默认：测试用例）")
    args = ap.parse_args()

    with open(args.input, "r", encoding="utf-8-sig", newline="") as f:
        rows = list(csv.reader(f))
    if not rows:
        print("CSV 为空", file=sys.stderr)
        return 1
    header, data = rows[0], rows[1:]
    ncols = len(header)

    wb = Workbook()
    ws = wb.active
    ws.title = args.sheet

    head_fill = PatternFill("solid", fgColor="D9E1F2")
    head_font = Font(bold=True)
    for j, name in enumerate(header, 1):
        c = ws.cell(row=1, column=j, value=name)
        c.fill = head_fill
        c.font = head_font
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

    for i, row in enumerate(data, 2):
        for j in range(ncols):
            val = row[j] if j < len(row) else ""
            ws.cell(row=i, column=j + 1, value=val).alignment = Alignment(
                vertical="top", wrap_text=True)

    widths = {1: 14, 2: 24, 3: 38, 4: 10, 5: 8, 6: 40,
              7: 36, 8: 46, 9: 50, 10: 16, 11: 34}
    for j in range(1, ncols + 1):
        ws.column_dimensions[get_column_letter(j)].width = widths.get(j, 20)

    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{get_column_letter(ncols)}{len(data)+1}"
    wb.save(args.output)
    print(f"已生成 {args.output}：{len(data)} 条用例，{ncols} 列，sheet={args.sheet}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
