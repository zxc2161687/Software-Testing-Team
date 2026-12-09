#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""缺陷清单与提单结果程序化自检。退出码 0=阻塞项全 PASS; 1=存在阻塞 FAIL; 2=参数/读取错误。

用法:
  python self_check.py --bugs 缺陷清单.csv --result 提单结果.csv \
      --cases 测试用例.csv [--exec 用例执行结果表.csv] [--evidence-root <项目>/04测试执行] \
      [--report 提单自检报告.md] [--out 报告.md]
"""
import argparse, csv, os, re, sys
from urllib.parse import urlparse

BUG_COLS = ["缺陷编号","用例编号","模块","标题","严重程度","优先级","状态","TAPD单号",
            "TAPD链接","关联R/FP/TP","证据路径","复现步骤","实际结果","预期结果","提单时间","备注"]
RESULT_COLS = ["缺陷编号","提交状态","TAPD单号","TAPD链接","duplicate_of","失败原文","处理时间"]
VALID_SEV = {"fatal","serious","normal","prompt","advice"}
VALID_PRI = {"urgent","high","medium","low","insignificant"}
VALID_SUBMIT = {"已提交","manual_required","重复未新建","不提单"}
CHAIN_RE = re.compile(r"R-\d{3}|FP-\d{3}|TP-[A-Za-z0-9]+-\d{3}|TC-\d{4}")
BUG_RE = re.compile(r"BUG-\d{3}")
TAPD_URL_RE = re.compile(r"https?://[^\s/]+/(\d+)/bugtrace/bugs/view/(\d+)")
VAGUE = ["显示正常","正常","正确","符合预期","无异常","有问题","不符合预期"]


def read(p):
    with open(p, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def main():
    ap = argparse.ArgumentParser(description="缺陷提交程序化自检")
    ap.add_argument("--bugs", required=True)
    ap.add_argument("--result", required=True)
    ap.add_argument("--cases", help="测试用例.csv（校验 TC 与复现步骤来源）")
    ap.add_argument("--exec", dest="exec_table", help="用例执行结果表.csv（校验失败覆盖）")
    ap.add_argument("--evidence-root", help="证据根目录，用于校验证据路径存在")
    ap.add_argument("--report", help="提单自检报告.md（校验第七节证据附录）")
    ap.add_argument("--out", help="本报告输出路径")
    a = ap.parse_args()

    try:
        bugs, results = read(a.bugs), read(a.result)
        cases = read(a.cases) if a.cases else []
        execs = read(a.exec_table) if a.exec_table else []
    except Exception as e:
        print(f"读取失败：{e}", file=sys.stderr)
        return 2
    if not bugs:
        print("缺陷清单为空", file=sys.stderr)
        return 2
    for name, rows, cols in (("缺陷清单", bugs, BUG_COLS), ("提单结果", results, RESULT_COLS)):
        miss = [c for c in cols if c not in rows[0]]
        if miss:
            print(f"{name} 缺少列：{miss}", file=sys.stderr)
            return 2

    R = []
    def add(code, item, target, actual, ok, level="阻塞"):
        R.append((code, item, target, actual, "PASS" if ok else "FAIL", level))

    # A 覆盖：每条失败用例都有缺陷记录或注明不提单原因
    failed_cases = {r.get("用例编号","").strip() for r in execs if r.get("执行状态","").strip()=="失败"} if execs else set()
    bug_cases = {b.get("用例编号","").strip() for b in bugs}
    no_defect = [c for c in failed_cases if c not in bug_cases]
    add("A1", "每条失败用例有缺陷记录", "0 缺失", f"{len(no_defect)} 缺失：{no_defect[:5]}", not no_defect)

    # B 完整：必填、编号唯一连续、枚举
    # 降级豁免：提单结果为 manual_required / 重复未新建 的缺陷，TAPD单号与TAPD链接允许为空
    submit_by_bug = {r.get("缺陷编号", "").strip(): (r.get("提交状态") or "").strip()
                     for r in results}
    excused = {"manual_required", "重复未新建", "不提单"}
    empty = []
    for b in bugs:
        st = submit_by_bug.get(b.get("缺陷编号", "").strip(), "")
        for c in BUG_COLS[:-1]:
            if (b.get(c) or "").strip():
                continue
            if st in excused and c in ("TAPD单号", "TAPD链接", "状态"):
                continue
            empty.append((b.get("缺陷编号"), c))
    add("B1", "缺陷清单必填无空（降级单豁免单号/链接）", "0 空值", f"{len(empty)} 空值", not empty)
    ids = [b.get("缺陷编号","").strip() for b in bugs]
    fmt_ok = all(BUG_RE.fullmatch(i) for i in ids)
    uniq_ok = len(ids) == len(set(ids))
    nums = [int(i[4:]) for i in ids if BUG_RE.fullmatch(i)]
    seq_ok = bool(nums) and nums == list(range(1, len(nums)+1))
    add("B2", "BUG 编号格式/唯一/连续", "BUG-001 起连续",
        f"格式{'OK' if fmt_ok else 'NG'}/唯一{'OK' if uniq_ok else 'NG'}/连续{'OK' if seq_ok else 'NG'}",
        fmt_ok and uniq_ok and seq_ok)
    bad_sev = [b.get("缺陷编号") for b in bugs if b.get("严重程度","").strip() not in VALID_SEV]
    bad_pri = [b.get("缺陷编号") for b in bugs if b.get("优先级","").strip() not in VALID_PRI]
    add("B3", "严重程度/优先级枚举", "0 非法", f"严重{len(bad_sev)}/优先{len(bad_pri)}", not bad_sev and not bad_pri)

    # C 追溯：TC 存在、链条编号、证据存在
    case_ids = {c.get("用例编号","").strip() for c in cases} if cases else set()
    bad_tc = [b.get("缺陷编号") for b in bugs if case_ids and b.get("用例编号","").strip() not in case_ids]
    add("C1", "用例编号在用例基线存在", "0 无效", f"{len(bad_tc)} 无效", not bad_tc)
    no_chain = [b.get("缺陷编号") for b in bugs
                if not CHAIN_RE.search(b.get("关联R/FP/TP") or "")]
    add("C2", "缺陷含 R/FP/TP/TC 链条编号", "0 缺失", f"{len(no_chain)} 缺失", not no_chain)
    missing_ev = []
    for b in bugs:
        ev = (b.get("证据路径") or "").strip()
        if not ev:
            missing_ev.append((b.get("缺陷编号"), "空"))
        elif a.evidence_root and not os.path.exists(os.path.join(a.evidence_root, ev)):
            missing_ev.append((b.get("缺陷编号"), ev))
    add("C3", "证据路径存在", "0 缺失", f"{len(missing_ev)} 缺失：{missing_ev[:3]}", not missing_ev)
    vague_fields = [(b.get("缺陷编号"), f) for b in bugs
                    for f in ("实际结果","预期结果") for w in VAGUE if w in (b.get(f) or "")]
    add("C4", "实际/预期无模糊词", "0 命中", f"{len(vague_fields)} 命中", not vague_fields)

    # D 提单一致：状态与单号/链接/失败原因匹配
    submit_by_bug = {r.get("缺陷编号","").strip(): r for r in results}
    bad_submit = []
    for b in bugs:
        bid = b.get("缺陷编号","").strip()
        r = submit_by_bug.get(bid)
        st = (r.get("提交状态") if r else "") or ""
        if st not in VALID_SUBMIT:
            bad_submit.append((bid, "状态非法:"+st)); continue
        if st == "已提交":
            m = TAPD_URL_RE.search(r.get("TAPD链接") or "") or TAPD_URL_RE.search(b.get("TAPD链接") or "")
            if not (r.get("TAPD单号") or "").strip() or not m or m.group(2) != (r.get("TAPD单号") or "").strip():
                bad_submit.append((bid, "单号/链接不匹配"))
        elif st == "manual_required" and not (r.get("失败原文") or "").strip():
            bad_submit.append((bid, "manual_required 无失败原文"))
        elif st == "重复未新建" and not (r.get("duplicate_of") or "").strip():
            bad_submit.append((bid, "重复无 duplicate_of"))
    add("D1", "提交状态与单号/链接/原因一致", "0 异常", f"{len(bad_submit)} 异常：{bad_submit[:3]}", not bad_submit)
    no_result = [b.get("缺陷编号") for b in bugs if b.get("缺陷编号","").strip() not in submit_by_bug]
    add("D2", "每条缺陷有提单结果记录", "0 缺失", f"{len(no_result)} 缺失", not no_result)

    # E 证据：报告第七节含原始 stdout 与退出码
    if a.report:
        try:
            txt = open(a.report, encoding="utf-8-sig").read()
            has = ("stdout" in txt.lower() or "原始输出" in txt) and ("退出码" in txt or "exit" in txt.lower())
            add("E1", "报告第七节含原始 stdout 与退出码", "含两者", "齐全" if has else "缺失", has)
        except Exception as e:
            add("E1", "报告第七节含原始 stdout 与退出码", "可读取", f"读取失败：{e}", False)

    blocking = [r for r in R if r[4]=="FAIL" and r[5]=="阻塞"]
    lines = ["# 缺陷提交自检报告","", f"- 缺陷清单：{a.bugs}", f"- 提单结果：{a.result}",
             "", "## 逐项复核", "", "| 编号 | 检查项 | 应达 | 实测 | 结论 | 级别 |",
             "|:--|:--|:--|:--|:--:|:--:|"]
    for code,item,target,actual,concl,level in R:
        lines.append(f"| {code} | {item} | {target} | {actual} | {concl} | {level} |")
    lines += ["", "## 结论"]
    if blocking:
        lines.append(f"存在 {len(blocking)} 个阻塞项 FAIL，禁止交付：" + "、".join(r[0] for r in blocking))
    else:
        lines.append("全部阻塞项 PASS，允许交付。")
    report = "\n".join(lines)+"\n"
    if a.out:
        open(a.out,"w",encoding="utf-8").write(report)
    print(report)
    return 1 if blocking else 0


if __name__ == "__main__":
    sys.exit(main())
