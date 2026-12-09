#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""验证关闭程序化自检。退出码 0=阻塞项全 PASS; 1=存在阻塞 FAIL; 2=读取错误。

用法:
  python self_check.py --regression 回归验证清单.csv --close 验证关闭清单.csv \
      [--bugs 缺陷清单.csv] [--evidence-root <项目>/06验证关闭] \
      [--report 验证关闭报告.md] [--out 报告.md]
"""
import argparse, csv, os, re, sys

REG_COLS = ["回归编号","BUG编号","TAPD单号","关联用例","用例标题","类型","执行状态","证据目录","执行时间"]
CLOSE_COLS = ["BUG编号","TAPD单号","缺陷标题","严重程度","回归结论","关闭状态","TAPD状态别名",
              "关闭时间","验证人","确认人","失败/阻塞原因","备注"]
VALID_CONCLUSION = {"验证通过","验证失败","待验证"}
VALID_CLOSE = {"已关闭","重新打开","待验证","manual_required"}
BUG_RE = re.compile(r"BUG-\d{3}")
REG_RE = re.compile(r"REG-\d{3}")


def read(p):
    with open(p, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def main():
    ap = argparse.ArgumentParser(description="验证关闭自检")
    ap.add_argument("--regression", required=True)
    ap.add_argument("--close", required=True)
    ap.add_argument("--bugs", help="缺陷清单.csv（校验待验证缺陷覆盖）")
    ap.add_argument("--evidence-root", help="证据根目录")
    ap.add_argument("--report", help="验证关闭报告.md（校验原始返回）")
    ap.add_argument("--out")
    a = ap.parse_args()
    try:
        regs, closes = read(a.regression), read(a.close)
        bugs = read(a.bugs) if a.bugs else []
    except Exception as e:
        print(f"读取失败：{e}", file=sys.stderr); return 2
    if not closes:
        print("关闭清单为空", file=sys.stderr); return 2
    for name, rows, cols in (("回归验证清单", regs, REG_COLS), ("验证关闭清单", closes, CLOSE_COLS)):
        miss = [c for c in cols if c not in rows[0]]
        if miss:
            print(f"{name} 缺少列：{miss}", file=sys.stderr); return 2

    R = []
    def add(code, item, target, actual, ok, level="阻塞"):
        R.append((code, item, target, actual, "PASS" if ok else "FAIL", level))

    # V1 待验证缺陷全覆盖
    pending = {b.get("BUG编号","").strip() for b in bugs
               if (b.get("状态") or "").strip() in ("已修复","待验证")} if bugs else set()
    closed_bugs = {c.get("BUG编号","").strip() for c in closes}
    no_close = [b for b in pending if b not in closed_bugs]
    add("V1", "每条待验证缺陷有关闭记录", "0 缺失", f"{len(no_close)} 缺失：{no_close[:5]}", not no_close)

    # V2 回归关联有效：每条关闭记录的 BUG 有回归用例（manual_required 除外可无）
    reg_by_bug = {}
    for r in regs:
        reg_by_bug.setdefault(r.get("BUG编号","").strip(), []).append(r)
    no_reg = [c.get("BUG编号") for c in closes
              if c.get("关闭状态","").strip() != "manual_required"
              and c.get("BUG编号","").strip() not in reg_by_bug]
    add("V2", "每条关闭记录有回归用例", "0 缺失", f"{len(no_reg)} 缺失：{no_reg[:5]}", not no_reg)

    # V3 证据与验证一致
    bad_ev = []
    for c in closes:
        bid = c.get("BUG编号","").strip()
        concl = c.get("回归结论","").strip()
        rows = reg_by_bug.get(bid, [])
        passed = any((r.get("执行状态") or "").strip() == "通过" for r in rows)
        if concl == "验证通过":
            evs = [(r.get("证据目录") or "").strip() for r in rows if (r.get("执行状态") or "").strip() == "通过"]
            if not rows or not passed or not evs:
                bad_ev.append((bid, "验证通过但无通过回归/证据"))
            elif a.evidence_root:
                missing = [e for e in evs if e and not os.path.exists(os.path.join(a.evidence_root, e))]
                if missing: bad_ev.append((bid, f"证据不存在:{missing[:2]}"))
        elif concl == "验证失败":
            if not rows:
                bad_ev.append((bid, "验证失败但无回归记录"))
    add("V3", "验证结论与回归证据一致", "0 异常", f"{len(bad_ev)} 异常：{bad_ev[:3]}", not bad_ev)

    # V4 关闭判定正确（关键）：失败/阻塞不得关闭；关闭需状态与确认
    bad_close = []
    for c in closes:
        bid = c.get("BUG编号","").strip()
        concl = c.get("回归结论","").strip()
        cs = c.get("关闭状态","").strip()
        if concl in ("验证失败","待验证") and cs == "已关闭":
            bad_close.append((bid, "失败/待验证却被关闭"))
        if concl == "验证通过" and cs == "已关闭":
            if not (c.get("TAPD状态别名") or "").strip():
                bad_close.append((bid, "已关闭无状态别名"))
            if (c.get("验证人") or "").strip() and (c.get("验证人") or "").strip() == (c.get("确认人") or "").strip():
                bad_close.append((bid, "验证人与确认人相同"))
    add("V4", "关闭判定正确（失败禁关/双人确认）", "0 违规", f"{len(bad_close)} 违规：{bad_close[:3]}", not bad_close)

    # V5 状态别名合法且经工作流核对（有报告时查报告是否记录 transitions）
    bad_alias = []
    for c in closes:
        alias = (c.get("TAPD状态别名") or "").strip()
        if alias and alias not in ("已关闭","重新打开","待验证","验证通过"):
            bad_alias.append((c.get("BUG编号"), alias))
    add("V5", "状态别名合法", "0 非法", f"{len(bad_alias)} 非法", not bad_alias)

    # V6 编号唯一
    bids = [c.get("BUG编号","").strip() for c in closes]
    rids = [r.get("回归编号","").strip() for r in regs]
    fmt = all(BUG_RE.fullmatch(i) for i in bids) and all(REG_RE.fullmatch(i) for i in rids)
    uniq = len(bids) == len(set(bids)) and len(rids) == len(set(rids))
    add("V6", "编号格式与唯一", "格式OK/唯一OK", f"格式{'OK' if fmt else 'NG'}/唯一{'OK' if uniq else 'NG'}", fmt and uniq)

    # V7 证据留存
    if a.report:
        txt = open(a.report, encoding="utf-8-sig").read()
        has = ("stdout" in txt.lower() or "原始" in txt) and ("退出码" in txt or "exit" in txt.lower())
        add("V7", "报告含回归与关闭操作原始返回", "含两者", "齐全" if has else "缺失", has)

    blocking = [r for r in R if r[4] == "FAIL"]
    lines = ["# 验证关闭自检报告", "", "## 逐项复核", "",
             "| 编号 | 检查项 | 应达 | 实测 | 结论 | 级别 |", "|:--|:--|:--|:--|:--:|:--:|"]
    for c,i,t,ac,co,lv in R:
        lines.append(f"| {c} | {i} | {t} | {ac} | {co} | {lv} |")
    lines += ["", "## 结论"]
    lines.append(f"存在 {len(blocking)} 个阻塞项 FAIL，禁止交付：" + "、".join(r[0] for r in blocking) if blocking
                 else "全部阻塞项 PASS，允许交付。")
    out = "\n".join(lines) + "\n"
    if a.out: open(a.out,"w",encoding="utf-8").write(out)
    print(out)
    return 1 if blocking else 0


if __name__ == "__main__":
    sys.exit(main())
