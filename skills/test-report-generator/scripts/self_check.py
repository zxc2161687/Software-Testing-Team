#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""测试报告数字自洽与结论门禁。退出码 0=阻塞项全 PASS; 1=存在阻塞 FAIL; 2=读取错误。

用法:
  python self_check.py --report 测试报告.md --exec 用例执行结果表.csv \
      --cases 测试用例.csv --bugs 缺陷清单.csv [--out 报告自检报告.md]
"""
import argparse, csv, re, sys
from collections import Counter


def read(p):
    with open(p, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def num(s):
    m = re.search(r"-?\d+(?:\.\d+)?", s or "")
    return float(m.group()) if m else None


def main():
    ap = argparse.ArgumentParser(description="测试报告自检")
    ap.add_argument("--report", required=True)
    ap.add_argument("--exec", dest="exec_table", required=True)
    ap.add_argument("--cases", required=True)
    ap.add_argument("--bugs", required=True)
    ap.add_argument("--out")
    a = ap.parse_args()
    try:
        report = open(a.report, encoding="utf-8-sig").read()
        execs, cases, bugs = read(a.exec_table), read(a.cases), read(a.bugs)
    except Exception as e:
        print(f"读取失败：{e}", file=sys.stderr); return 2

    R = []
    def add(code, item, target, actual, ok, level="阻塞"):
        R.append((code, item, target, actual, "PASS" if ok else "FAIL", level))

    total = len(cases)
    st = Counter((r.get("执行状态") or "").strip() for r in execs)
    p, f = st.get("通过", 0), st.get("失败", 0)
    executed = p + f
    unexec = st.get("阻塞", 0) + st.get("跳过", 0) + st.get("未执行", 0)
    pr = f"{p/executed*100:.1f}%" if executed else "N/A"
    er = f"{executed/total*100:.1f}%" if total else "N/A"
    uniq_bugs = {(b.get("TAPD单号") or b.get("缺陷编号") or "").strip() for b in bugs}
    uniq_bugs.discard("")

    # 从报告第3节统计表提取数字
    m = re.search(r"\|\s*总数\s*\|\s*通过\s*\|.*?\n\|[\s:|-]+\|\s*\n\|([^\n]+)\|", report, re.S)
    cells = [c.strip() for c in m.group(1).split("|")] if m else []
    rep = dict(zip(["总数","通过","失败","阻塞","跳过","未执行","通过率","执行率"], cells))

    # R1 数字自洽（报告内）
    # 允许部分执行：状态之和 <= 用例总数，差额=未纳入执行结果表的用例（应在执行率中体现）
    sum_states = sum(num(rep.get(k)) or 0 for k in ("通过","失败","阻塞","跳过","未执行"))
    rep_total = num(rep.get("总数"))
    gap = (rep_total or 0) - sum_states
    add("R1", "报告状态之和≤用例总数（差值=未执行）", f"≤{rep_total}", f"和={sum_states}/差={gap:.0f}",
        rep_total is not None and sum_states <= rep_total)

    # R2 口径一致（报告 vs 数据源）
    checks = [("总数", total), ("通过", p), ("失败", f), ("阻塞", st.get("阻塞",0)),
              ("跳过", st.get("跳过",0)), ("未执行", st.get("未执行",0))]
    mism = [(k, rep.get(k), v) for k, v in checks if num(rep.get(k)) != v]
    rate_mism = []
    if rep.get("通过率") != pr: rate_mism.append(("通过率", rep.get("通过率"), pr))
    if rep.get("执行率") != er: rate_mism.append(("执行率", rep.get("执行率"), er))
    add("R2", "报告数字与数据源一致", "0 偏差", f"{len(mism)+len(rate_mism)} 偏差：{(mism+rate_mism)[:3]}",
        not mism and not rate_mism)

    # R3 未执行披露：报告第6节出现所有未执行编号
    sec6 = re.split(r"##\s*6\.", report)
    sec6 = sec6[1].split("##")[0] if len(sec6) > 1 else ""
    unexec_ids = [r.get("用例编号","").strip() for r in execs if (r.get("执行状态") or "").strip() in ("阻塞","跳过","未执行")]
    miss_ids = [i for i in unexec_ids if i not in sec6]
    add("R3", "未执行/阻塞/跳过均已披露", "0 缺失", f"{len(miss_ids)} 缺失：{miss_ids[:5]}", not miss_ids)

    # R4 缺陷对应：报告第5节缺陷数=去重缺陷数
    sec5 = re.split(r"##\s*5\.", report)
    sec5 = sec5[1].split("##")[0] if len(sec5) > 1 else ""
    listed = set(re.findall(r"\b\d{4,}\b", sec5)) | set(re.findall(r"BUG-\d{3}", sec5))
    add("R4", "报告缺陷清单与缺陷源一致", f"{len(uniq_bugs)}", f"报告列出 {len(listed)}",
        len(listed) >= len(uniq_bugs))

    # R5 结论有据：三选一，且排除未填写的占位符
    concl = re.search(r"准出判定[：:]\s*([^\n]+)", report)
    cv = concl.group(1).strip() if concl else ""
    is_placeholder = ("人工补充" in cv or cv.startswith("<") or
                      cv.count("|") >= 2)  # 三选一并列写在占位符里
    basis = re.search(r"依据[：:]\s*([^\n]+)", report)
    bv = basis.group(1).strip() if basis else ""
    basis_placeholder = "人工补充" in bv or bv.startswith("<")
    ok_concl = (not is_placeholder and any(k in cv for k in ("建议发布", "不建议发布", "覆盖不足"))
                and not basis_placeholder and len(bv) >= 4)
    add("R5", "准出结论三选一且有依据", "明确结论+依据",
        (cv[:24] + " / 依据:" + bv[:16]) if cv else "缺失", ok_concl)

    # R6 无掩盖：无模糊表述
    vague = [w for w in ("整体正常","基本通过","表现良好","大体没问题") if w in report]
    add("R6", "无模糊淡化表述", "0 命中", f"{len(vague)} 命中", not vague)

    # R7 证据留存
    has_ev = ("stdout" in report.lower() or "原始输出" in report) and ("退出码" in report or "exit" in report.lower())
    add("R7", "含脚本原始 stdout 与退出码", "含两者", "齐全" if has_ev else "缺失", has_ev)

    blocking = [r for r in R if r[4] == "FAIL"]
    lines = ["# 测试报告自检报告", "", "## 逐项复核", "",
             "| 编号 | 检查项 | 应达 | 实测 | 结论 | 级别 |", "|:--|:--|:--|:--|:--:|:--:|"]
    for c,i,t,ac,co,lv in R:
        lines.append(f"| {c} | {i} | {t} | {ac} | {co} | {lv} |")
    lines += ["", "## 结论"]
    lines.append(f"存在 {len(blocking)} 个阻塞项 FAIL，禁止交付：" + "、".join(r[0] for r in blocking) if blocking
                 else "全部阻塞项 PASS，允许交付。")
    out = "\n".join(lines) + "\n"
    if a.out: open(a.out, "w", encoding="utf-8").write(out)
    print(out)
    return 1 if blocking else 0


if __name__ == "__main__":
    sys.exit(main())
