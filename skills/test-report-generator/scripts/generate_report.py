#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从执行结果表/用例基线/缺陷清单生成测试报告的数据段（3/4/5/6 节），禁止手工填数。

用法:
  python generate_report.py --exec 用例执行结果表.csv --cases 测试用例.csv \
      --bugs 缺陷清单.csv [--verify verification_report.json] \
      --project 项目名 --out 测试报告.md
"""
import argparse, csv, json, sys
from collections import Counter


def read(p):
    with open(p, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def main():
    ap = argparse.ArgumentParser(description="生成测试报告数据段")
    ap.add_argument("--exec", dest="exec_table", required=True)
    ap.add_argument("--cases", required=True)
    ap.add_argument("--bugs", required=True)
    ap.add_argument("--verify", help="verification_report.json（执行可信度）")
    ap.add_argument("--project", default="项目")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    try:
        execs, cases, bugs = read(a.exec_table), read(a.cases), read(a.bugs)
    except Exception as e:
        print(f"读取失败：{e}", file=sys.stderr)
        return 2

    total = len(cases)
    status = Counter((r.get("执行状态") or "").strip() for r in execs)
    passed, failed = status.get("通过", 0), status.get("失败", 0)
    executed = passed + failed
    blocked, skipped, notrun = status.get("阻塞", 0), status.get("跳过", 0), status.get("未执行", 0)
    pass_rate = f"{passed/executed*100:.1f}%" if executed else "N/A"
    exec_rate = f"{executed/total*100:.1f}%" if total else "N/A"

    # 缺陷去重：优先 TAPD单号，缺失时用缺陷编号
    seen = {}
    for b in bugs:
        key = (b.get("TAPD单号") or b.get("缺陷编号") or "").strip()
        if key:
            seen[key] = b
    uniq = list(seen.values())
    by_mod = Counter((b.get("模块") or "").strip() for b in uniq)
    by_sev = Counter((b.get("严重程度") or "").strip() for b in uniq)
    by_st = Counter((b.get("状态") or "").strip() for b in uniq)

    lines = [f"# 测试报告 · {a.project}", "",
             "## 1. 报告基本信息", "- 项目名 / 版本 / 测试周期 / 执行人 / 报告日期 / 执行轮次：<人工补充>", "",
             "## 2. 测试范围与环境", "- 覆盖模块 / 环境地址 / 版本号 / 测试数据说明：<人工补充>", "",
             "## 3. 用例执行统计", "",
             "| 总数 | 通过 | 失败 | 阻塞 | 跳过 | 未执行 | 通过率 | 执行率 |",
             "|:--|:--|:--|:--|:--|:--|:--|:--|",
             f"| {total} | {passed} | {failed} | {blocked} | {skipped} | {notrun} | {pass_rate} | {exec_rate} |", "",
             "## 4. 缺陷统计", "",
             f"- 缺陷总数（去重）：{len(uniq)}",
             "- 按模块：" + "、".join(f"{k}:{v}" for k, v in sorted(by_mod.items())) if by_mod else "- 按模块：无",
             "- 按严重程度：" + "、".join(f"{k}:{v}" for k, v in sorted(by_sev.items())),
             "- 按状态：" + "、".join(f"{k}:{v}" for k, v in sorted(by_st.items())), "",
             "## 5. 缺陷清单", "",
             "| 单号 | 标题 | 模块 | 严重程度 | 状态 | 链接 |",
             "|:--|:--|:--|:--|:--|:--|"]
    if uniq:
        for b in uniq:
            lines.append("| " + " | ".join([
                (b.get("TAPD单号") or b.get("缺陷编号") or "-").strip(),
                (b.get("标题") or "-").strip().replace("|", "/"),
                (b.get("模块") or "-").strip(),
                (b.get("严重程度") or "-").strip(),
                (b.get("状态") or "-").strip(),
                (b.get("TAPD链接") or "-").strip()]) + " |")
    else:
        lines.append("| 无 | | | | | |")
    lines += ["", "## 6. 未执行用例与原因", "",
              "| 编号 | 标题 | 状态 | 原因 |", "|:--|:--|:--|:--|"]
    unexec = [r for r in execs if (r.get("执行状态") or "").strip() in ("阻塞", "跳过", "未执行")]
    if unexec:
        for r in unexec:
            lines.append("| " + " | ".join([
                (r.get("用例编号") or "-").strip(),
                (r.get("用例标题") or "-").strip().replace("|", "/"),
                (r.get("执行状态") or "-").strip(),
                (r.get("原因说明") or r.get("备注") or "-").strip().replace("|", "/")]) + " |")
    else:
        lines.append("| 无 | | | |")
    lines += ["", "## 7. 风险与遗留问题", "- <人工补充：未覆盖功能 / 待确认需求 / 环境或数据限制>", "",
              "## 8. 测试结论", "- 准出判定：<人工补充：建议发布 | 不建议发布 | 覆盖不足仅供参考>",
              "- 依据：<人工补充：统计与风险项>", "",
              "## 9. 附录", "- 自检结论：见报告自检报告.md", "- 执行轮次记录：<人工补充>",
              "- 脚本原始 stdout + 退出码：<生成后逐字粘贴>"]
    with open(a.out, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print(json.dumps({"用例总数": total, "通过": passed, "失败": failed, "阻塞": blocked,
                      "跳过": skipped, "未执行": notrun, "通过率": pass_rate, "执行率": exec_rate,
                      "缺陷总数去重": len(uniq), "报告": a.out}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
