#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""测试点清单程序化自检 v1

对 testpoint-analyzer 的三份 CSV 产物做确定性复核，输出逐项 PASS/FAIL 与统计。
所有统计数字由本脚本从数据提取，禁止手工填写。

用法:
    python self_check.py --tp 测试点清单.csv --trace 需求追溯矩阵.csv \
        --matrix 六维度矩阵.csv [--md <模块>_测试点_Xmind导入.md] [--out 报告.md]

退出码: 0=全部阻塞项通过; 1=存在阻塞项 FAIL; 2=参数/读取错误。
"""
import argparse
import csv
import re
import sys
from collections import Counter, defaultdict

TP_COLS = ["TP编号", "FP编号", "所属模块", "功能点名称", "测试点标题",
           "前置条件", "操作步骤", "测试数据", "预期结果", "优先级",
           "测试类型", "来源依据", "维度覆盖", "是否行业惯例"]
TRACE_COLS = ["需求编号", "需求摘要", "FP编号", "测试点编号", "覆盖状态"]
MATRIX_COLS = ["FP编号", "功能点名称", "需求一致性", "功能逻辑",
               "边界异常", "交互兼容", "安全数据", "行业专项"]
DIM_COLS = MATRIX_COLS[2:]

VALID_PRIORITY = {"P0", "P1", "P2", "P3"}
VALID_TYPES = {"功能", "边界", "异常", "兼容", "安全", "性能", "UI", "数据"}
VALID_COVER = {"已覆盖", "待确认", "未覆盖"}

VAGUE_WORDS = ["正常", "正确", "符合预期", "无异常", "成功即可", "应该没问题",
               "显示正常", "合理", "符合设计", "按预期展示", "表现正常"]

TP_RE = re.compile(r"TP-[A-Za-z0-9]+-\d{3}")
R_RE = re.compile(r"R-\d{3}")

MUST_FILL_TP = ["TP编号", "FP编号", "所属模块", "功能点名称", "测试点标题",
                "前置条件", "操作步骤", "测试数据", "预期结果", "优先级",
                "测试类型", "来源依据", "维度覆盖", "是否行业惯例"]


def read_csv(path):
    with open(path, "r", encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def split_multi(text):
    return [x.strip() for x in re.split(r"[,，;；/]", text or "") if x.strip()]


def check(tps, trace, matrix, md_path):
    results = []
    stats = {}
    n = len(tps)
    stats["测试点总数"] = n

    def add(code, item, target, actual, ok, level="阻塞"):
        results.append((code, item, target, actual, "PASS" if ok else "FAIL", level))

    # E1 必填字段
    empty = [(t.get("TP编号", ""), c) for t in tps for c in MUST_FILL_TP
             if not (t.get(c) or "").strip()]
    add("E1", "必填字段完整", "0 空值", f"{len(empty)} 空值", not empty)

    # E2 编号
    tp_ids = [(t.get("TP编号") or "").strip() for t in tps]
    fmt_ok = all(TP_RE.fullmatch(i) for i in tp_ids)
    uniq_ok = len(tp_ids) == len(set(tp_ids))
    add("E2", "TP 编号格式与唯一", "TP-<模块>-<3位> 且唯一",
        f"格式{'OK' if fmt_ok else 'NG'}/唯一{'OK' if uniq_ok else 'NG'}",
        fmt_ok and uniq_ok)

    # B1 来源非空
    miss_src = [t.get("TP编号") for t in tps if not (t.get("来源依据") or "").strip()]
    add("B1", "来源依据非空", "0 缺失", f"{len(miss_src)} 缺失", not miss_src)

    # B4 R 编号存在性
    r_ids = {(t.get("需求编号") or "").strip() for t in trace}
    invalid_src = []
    for t in tps:
        for r in R_RE.findall(t.get("来源依据") or ""):
            if r not in r_ids:
                invalid_src.append((t.get("TP编号"), r))
    add("B4", "来源 R 编号存在", "0 无效", f"{len(invalid_src)} 无效", not invalid_src)

    # A1 需求覆盖
    trace_by_r = defaultdict(list)
    for t in trace:
        trace_by_r[(t.get("需求编号") or "").strip()].append(
            ((t.get("测试点编号") or "").strip(), (t.get("覆盖状态") or "").strip()))
    uncovered = []
    for r, items in trace_by_r.items():
        if not items:
            uncovered.append((r, "无测试点")); continue
        if any(st == "未覆盖" for _, st in items):
            uncovered.append((r, "存在未覆盖"))
        if not any(st == "已覆盖" for _, st in items):
            uncovered.append((r, "无已覆盖"))
    add("A1", "每条需求至少1个已覆盖TP", "0 未覆盖", f"{len(uncovered)} 未覆盖", not uncovered)

    # A2 六维度矩阵
    fp_set = {t.get("FP编号") for t in tps if t.get("FP编号")}
    matrix_by_fp = {(m.get("FP编号") or "").strip(): m for m in matrix}
    miss_fp = [f for f in fp_set if f not in matrix_by_fp]
    blank = [(f, d) for f, m in matrix_by_fp.items() for d in DIM_COLS
             if not (m.get(d) or "").strip()]
    add("A2a", "每个FP在矩阵中存在", "0 缺失", f"{len(miss_fp)} 缺失", not miss_fp)
    add("A2b", "六维度矩阵每格非空", "0 空", f"{len(blank)} 空", not blank)

    # A3 每 FP ≥1 功能类
    fp_types = defaultdict(set)
    for t in tps:
        for ty in split_multi(t.get("测试类型")):
            fp_types[t.get("FP编号")].add(ty)
    lack_func = [f for f in fp_set if "功能" not in fp_types.get(f, set())]
    add("A3", "每FP≥1功能类TP", "0 缺失", f"{len(lack_func)} 缺失", not lack_func, "重要")

    # A4 全局 ≥1 安全类
    has_sec = any("安全" in split_multi(t.get("测试类型")) for t in tps)
    add("A4", "全局≥1安全类TP", "≥1", "1" if has_sec else "0", has_sec, "重要")

    # C1/C2/C3
    miss_pre = [t.get("TP编号") for t in tps if not (t.get("前置条件") or "").strip()]
    miss_step = [t.get("TP编号") for t in tps if not (t.get("操作步骤") or "").strip()]
    miss_data = [t.get("TP编号") for t in tps if not (t.get("测试数据") or "").strip()]
    add("C1", "前置条件非空", "0 缺失", f"{len(miss_pre)} 缺失", not miss_pre, "重要")
    add("C2", "操作步骤非空", "0 缺失", f"{len(miss_step)} 缺失", not miss_step, "重要")
    add("C3", "测试数据非空", "0 缺失", f"{len(miss_data)} 缺失", not miss_data, "重要")

    # C4 模糊词
    vague = []
    for t in tps:
        exp = t.get("预期结果") or ""
        for w in VAGUE_WORDS:
            if w in exp:
                vague.append((t.get("TP编号"), w)); break
    add("C4", "预期无模糊词", "0 命中", f"{len(vague)} 命中", not vague)

    # D2 P0 占比
    pc = Counter((t.get("优先级") or "").strip() for t in tps)
    p0 = pc.get("P0", 0)
    ratio = p0 / n * 100 if n else 0
    add("D2", "P0>0 且占比≤60%", "0<P0≤60%", f"P0={p0}({ratio:.1f}%)", 0 < p0 <= 0.6 * n)
    stats["优先级分布"] = dict(pc)

    # D3 类型枚举
    bad_type = [(t.get("TP编号"), ty) for t in tps
                for ty in split_multi(t.get("测试类型")) if ty not in VALID_TYPES]
    add("D3", "测试类型为枚举值", "0 非法", f"{len(bad_type)} 非法", not bad_type, "重要")

    # D4 模块非空
    miss_mod = [t.get("TP编号") for t in tps if not (t.get("所属模块") or "").strip()]
    add("D4", "所属模块非空", "0 缺失", f"{len(miss_mod)} 缺失", not miss_mod, "重要")

    # F1 标题唯一
    titles = [(t.get("测试点标题") or "").strip() for t in tps]
    dup = [x for x, c in Counter(titles).items() if c > 1]
    add("F1", "测试点标题唯一", "0 重复", f"{len(dup)} 重复", not dup, "重要")

    # F2 行业惯例一致
    incon = [t.get("TP编号") for t in tps
             if ("行业惯例" in (t.get("来源依据") or ""))
             != ((t.get("是否行业惯例") or "").strip() == "是")]
    add("F2", "行业惯例标记一致", "0 不一致", f"{len(incon)} 不一致", not incon, "重要")

    # E3 覆盖状态合法
    bad_cov = [(t.get("需求编号"), t.get("覆盖状态")) for t in trace
               if (t.get("覆盖状态") or "").strip() not in VALID_COVER]
    add("E3", "覆盖状态取值合法", "0 非法", f"{len(bad_cov)} 非法", not bad_cov, "提示")

    # E4 MD 与 CSV 的 TP 集合一致
    if md_path:
        try:
            text = open(md_path, "r", encoding="utf-8-sig").read()
            md_tps = set(TP_RE.findall(text))
            csv_tps = set(tp_ids)
            only_md, only_csv = md_tps - csv_tps, csv_tps - md_tps
            add("E4", "MD 与 CSV 的 TP 集合一致", "0 差异",
                f"仅MD {len(only_md)}/仅CSV {len(only_csv)}",
                not only_md and not only_csv, "重要")
        except Exception as e:
            add("E4", "MD 与 CSV 的 TP 集合一致", "可读取", f"读取失败：{e}", False, "重要")

    stats["需求总数"] = len(r_ids)
    stats["功能点总数"] = len(fp_set)
    stats["六维度矩阵FP数"] = len(matrix_by_fp)
    stats["数据缺失"] = {"字段空值": empty[:10], "来源无效": invalid_src[:10],
                        "需求未覆盖": uncovered[:10], "矩阵空格": blank[:10],
                        "模糊词": vague[:10], "类型非法": bad_type[:10]}
    return results, stats


def build_report(results, stats, paths):
    blocking = [r for r in results if r[4] == "FAIL" and r[5] == "阻塞"]
    any_fail = [r for r in results if r[4] == "FAIL"]
    lines = ["# 测试点程序化自检报告", ""]
    for k, v in paths.items():
        lines.append(f"- {k}：{v}")
    lines.append("")
    lines.append("## 一、统计（脚本实测）")
    lines.append("")
    for k, v in stats.items():
        if k == "数据缺失":
            continue
        if isinstance(v, dict):
            v = "、".join(f"{a}:{b}" for a, b in v.items())
        elif isinstance(v, list):
            v = "无" if not v else "；".join(str(x) for x in v)
        lines.append(f"- {k}：{v}")
    lines.append("")
    lines.append("## 二、逐项复核")
    lines.append("")
    lines.append("| 编号 | 检查项 | 应达 | 实测 | 结论 | 级别 |")
    lines.append("|:--|:--|:--|:--|:--:|:--:|")
    for code, item, target, actual, concl, level in results:
        lines.append(f"| {code} | {item} | {target} | {actual} | {concl} | {level} |")
    lines.append("")
    lines.append("## 三、结论")
    if blocking:
        lines.append(f"存在 {len(blocking)} 个阻塞项 FAIL，禁止交付："
                     + "、".join(r[0] for r in blocking))
    elif any_fail:
        lines.append("阻塞项全部 PASS；重要/提示项存在 FAIL，需修复或书面说明："
                     + "、".join(r[0] for r in any_fail))
    else:
        lines.append("全部检查项 PASS，允许交付。")
    return "\n".join(lines) + "\n", bool(blocking)


def main():
    ap = argparse.ArgumentParser(description="测试点清单程序化自检")
    ap.add_argument("--tp", required=True, help="测试点清单.csv")
    ap.add_argument("--trace", required=True, help="需求追溯矩阵.csv")
    ap.add_argument("--matrix", required=True, help="六维度矩阵.csv")
    ap.add_argument("--md", help="Xmind 导入格式 Markdown（可选，用于 E4）")
    ap.add_argument("--req", help="需求清单.csv（可选，用于 R1：TP 的 R 编号 ⊆ 需求清单 R 编号）")
    ap.add_argument("--out", help="自检报告输出 .md 路径")
    a = ap.parse_args()

    try:
        tps, trace, matrix = read_csv(a.tp), read_csv(a.trace), read_csv(a.matrix)
    except Exception as e:
        print(f"读取失败：{e}", file=sys.stderr)
        return 2
    if not tps:
        print("测试点清单为空", file=sys.stderr)
        return 2
    for name, rows, cols in (("测试点清单", tps, TP_COLS),
                              ("需求追溯矩阵", trace, TRACE_COLS),
                              ("六维度矩阵", matrix, MATRIX_COLS)):
        miss = [c for c in cols if c not in rows[0]]
        if miss:
            print(f"{name} 缺少列：{miss}", file=sys.stderr)
            return 2

    results, stats = check(tps, trace, matrix, a.md)
    if a.req:
        req_ids = {r["R编号"].strip() for r in read_csv(a.req)}
        bad_r = []
        for t in tps:
            for r in R_RE.findall(t.get("来源依据") or ""):
                if r not in req_ids:
                    bad_r.append((t.get("TP编号"), r))
        results.append(("R1", "TP 的 R 编号 ⊆ 需求清单", "0 无效",
                        f"{len(bad_r)} 无效", "PASS" if not bad_r else "FAIL", "阻塞"))
        stats["需求清单R数"] = len(req_ids)
    paths = {"测试点清单": a.tp, "需求追溯矩阵": a.trace,
             "六维度矩阵": a.matrix, "Markdown": a.md or "未提供"}
    report, blocking = build_report(results, stats, paths)
    if a.out:
        open(a.out, "w", encoding="utf-8").write(report)
        print(f"报告已写入：{a.out}")
    print(report)
    return 1 if blocking else 0


if __name__ == "__main__":
    sys.exit(main())