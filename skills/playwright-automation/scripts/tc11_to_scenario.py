#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""[DEPRECATED V2.3 — 请勿使用]
本脚本是 11 列旧格式的历史转换器，已被
testcase-generator/scripts/cases_to_scenarios.py 取代（消费 15+1 列，支持结构化执行指令与五类断言）。
统一执行入口：python cases_to_scenarios.py --input cases.csv --output-dir scenarios
保留此文件仅为历史追溯，不再维护。

桥接：testcase-generator 11列用例 CSV -> 可执行 scenario JSON（收编版）。

与原 tcg-to-scenario.js 的分工：
  - tcg-to-scenario.js：通用转换器，适合标准动作描述；但实测会把编号多步骤合并成单一
    click、且不生成 assertion（预期结果丢失），场景"跑通了却什么都没测"。
  - 本脚本（tc11_to_scenario.py）：针对上述缺陷的修正版，按「测试数据」列拆分 fill、
    逐步生成 goto/fill/click、按「预期结果」生成 text/visible 断言，并注入 base-url。
    适合 testcase-generator 产出的 11 列用例。

用法:
  python tc11_to_scenario.py --cases 测试用例.csv --out scenarios/ \
      --base-url <被测页URL> --selectors selectors.json [--ids TC-0001,TC-0002]
"""
import argparse, csv, json, os, re


def split_steps(text):
    # "1. xxx 2. yyy" -> ["xxx","yyy"]；兼容换行与中文编号
    parts = re.split(r"(?:^|\s)(?:\d+[\.、)])\s*", text or "")
    return [p.strip() for p in parts if p.strip()]


def parse_data(text):
    out = {}
    for seg in re.split(r"[;；]", text or ""):
        if "=" in seg:
            k, v = seg.split("=", 1)
            out[k.strip()] = v.strip()
    return out


def build_asserts(row, selectors):
    exp = row.get("预期结果") or ""
    a = []
    m = re.search(r"提示[『\"']?([^』\"'，,。 ]{2,20})", exp)
    if m:
        a.append({"type": "visible", "selector": selectors.get("err", "#err")})
        a.append({"type": "text", "selector": selectors.get("err", "#err"), "contains": m.group(1)})
    if "Toast" in exp or "成功" in exp:
        a.append({"type": "visible", "selector": selectors.get("toast", "#toast")})
    return a


def build_scenario(row, base_url, selectors, asserts):
    sid = row["用例编号"]
    data = parse_data(row.get("测试数据"))
    steps = [{"label": f"{sid} 打开被测页", "type": "goto",
              "url": base_url, "waitUntil": "domcontentloaded"}]
    phone_map = selectors.get("phone", "#phone")
    name_map = selectors.get("name", "#name")
    submit_map = selectors.get("submit", "#submit")
    for i, raw in enumerate(split_steps(row.get("操作步骤")), 1):
        label = f"步骤{i}: {raw}"
        if re.search(r"进入|打开|访问", raw):
            continue  # goto 已统一注入
        if re.search(r"留空|不填|清空", raw):
            steps.append({"label": label, "type": "fill", "selector": phone_map, "value": ""})
        elif re.search(r"手机号|输入.*\d{6,}|11位|10位", raw):
            val = data.get("手机号", "")
            if "10位" in raw and val:
                val = val[:10]
            steps.append({"label": label, "type": "fill", "selector": phone_map, "value": val})
        elif re.search(r"姓名", raw):
            steps.append({"label": label, "type": "fill", "selector": name_map, "value": data.get("姓名", "")})
        elif re.search(r"点击|提交", raw):
            steps.append({"label": label, "type": "click", "selector": submit_map})
    if asserts:
        steps[-1]["assertions"] = asserts
    return {"name": f"{sid} {row.get('用例标题','')}", "slug": sid.lower(),
            "description": f"模块:{row.get('所属模块')} | 优先级:{row.get('优先级')} | 来源:{row.get('备注')}",
            "alwaysScreenshot": True, "sourceCase": sid, "steps": steps}


def main():
    ap = argparse.ArgumentParser(description="11列用例->可执行scenario（修正版）")
    ap.add_argument("--cases", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--base-url", required=True)
    ap.add_argument("--selectors", help="JSON 文件：字段->CSS 选择器映射")
    ap.add_argument("--ids", help="只转换指定用例编号，逗号分隔")
    a = ap.parse_args()
    selectors = json.load(open(a.selectors, encoding="utf-8")) if a.selectors else {}
    os.makedirs(a.out, exist_ok=True)
    ids = set(a.ids.split(",")) if a.ids else None
    count = 0
    with open(a.cases, encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            if ids and row["用例编号"] not in ids:
                continue
            asserts = build_asserts(row, selectors)
            sc = build_scenario(row, a.base_url, selectors, asserts)
            with open(os.path.join(a.out, row["用例编号"].lower() + ".json"), "w", encoding="utf-8") as g:
                json.dump(sc, g, ensure_ascii=False, indent=2)
            count += 1
    print(f"generated {count} scenarios -> {a.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
