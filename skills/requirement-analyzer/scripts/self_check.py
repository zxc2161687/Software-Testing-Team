#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""需求清单程序化自检。退出码 0=全部阻塞项 PASS; 1=存在阻塞 FAIL; 2=参数错误。

相对上一版的修复：
- 修复模块级引用 a.req 的 NameError：过滤逻辑移入 main
- main 内不再重复读取，直接用过滤后的数据，避免覆盖
- 全部字段访问改 norm()，对 None 兜底
- 新增 E6a/E6b（追溯源材料类型/提取方式枚举）、C2b（部分可测需 Q）、
  Q5（Q 负责人非空）、T4（置信度枚举）
- 报告输出统计与“跳过非数据行”警告
"""
import argparse
import csv
import re
import sys
from collections import Counter

REQ_COLS = ["R编号","所属模块","需求标题","需求类型","需求描述","验收标准",
            "优先级","可测性","来源定位","状态","备注"]
Q_COLS = ["Q编号","类型","涉及R编号","原文摘要","问题描述","影响范围",
          "建议处理","负责人","状态"]
TRACE_COLS = ["R编号","源材料类型","源材料定位","原文摘录","提取方式","置信度"]

VALID_TYPE = {"功能","非功能","约束","假设","依赖","数据"}
VALID_TEST = {"可测","不可测","部分可测"}
VALID_STATUS = {"已确认","待确认","已变更","已废弃"}
VALID_Q_TYPE = {"歧义","冲突","缺失","重复","不可测","范围不清"}
VALID_Q_STATUS = {"待确认","已确认","已关闭","已延期"}
VALID_PRI = {"P0","P1","P2","P3"}
VALID_CONF = {"高","中","低"}
VALID_SRC_TYPE = {"PRD","原型","会议记录","用户故事","竞品","工单"}
VALID_EXTRACT = {"直接引用","推断补充","会议结论"}
# 注：故意不包含“等”，因为“等待/等级/等等”会误伤
VAGUE = ["正常","正确","符合预期","合理","尽快","适当","应该","可能"]

R_RE = re.compile(r"R-\d{3}")
Q_RE = re.compile(r"Q-\d{3}")


def norm(v):
    if v is None:
        return ""
    if not isinstance(v, str):
        v = str(v)
    return v.strip()


def read(p):
    with open(p, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def load_filtered(path, id_key, id_re):
    raw = read(path)
    kept, dropped = [], []
    for r in raw:
        rid = norm(r.get(id_key))
        if id_re.fullmatch(rid):
            kept.append(r)
        else:
            dropped.append(rid or "<空行>")
    return kept, dropped


def split_multi(s):
    return [x.strip() for x in re.split(r"[;；,，]", norm(s)) if x.strip()]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--req", required=True)
    ap.add_argument("--q", required=True)
    ap.add_argument("--trace", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    try:
        reqs, req_dropped = load_filtered(a.req, "R编号", R_RE)
        qs, q_dropped = load_filtered(a.q, "Q编号", Q_RE)
        traces, tr_dropped = load_filtered(a.trace, "R编号", R_RE)
    except Exception as e:
        print(f"读取失败：{e}", file=sys.stderr)
        return 2

    if not reqs:
        print("需求清单为空（过滤后）", file=sys.stderr)
        return 2

    results = []

    def add(code, item, target, actual, ok, level="阻塞"):
        results.append((code, item, target, actual, "PASS" if ok else "FAIL", level))

    ids = [norm(r.get("R编号")) for r in reqs]
    id_set = set(ids)

    # E1 必填（备注允许空）
    empty = [(norm(r.get("R编号")), c) for r in reqs for c in REQ_COLS[:-1]
             if not norm(r.get(c))]
    add("E1", "需求清单必填无空", "0 空值", f"{len(empty)} 空值", not empty)
    if empty:
        add("E1-detail", "空值明细", "-", str(empty[:10]), False, "提示")

    # E2 编号
    nums = [int(i[2:]) for i in ids if R_RE.fullmatch(i)]
    fmt_ok = len(nums) == len(ids)
    uniq_ok = len(ids) == len(id_set)
    seq_ok = bool(nums) and nums == list(range(1, len(nums) + 1))
    add("E2", "R 编号唯一连续", "R-001 起连续",
        f"格式{'OK' if fmt_ok else 'NG'}/唯一{'OK' if uniq_ok else 'NG'}/连续{'OK' if seq_ok else 'NG'}",
        fmt_ok and uniq_ok and seq_ok)

    # E3–E5 枚举
    bad_type = [(norm(r.get("R编号")), norm(r.get("需求类型"))) for r in reqs
                if norm(r.get("需求类型")) not in VALID_TYPE]
    add("E3", "需求类型枚举", "0 非法", f"{len(bad_type)} 非法", not bad_type)
    bad_test = [(norm(r.get("R编号")), norm(r.get("可测性"))) for r in reqs
                if norm(r.get("可测性")) not in VALID_TEST]
    add("E4", "可测性枚举", "0 非法", f"{len(bad_test)} 非法", not bad_test)
    bad_status = [(norm(r.get("R编号")), norm(r.get("状态"))) for r in reqs
                  if norm(r.get("状态")) not in VALID_STATUS]
    add("E5", "状态枚举", "0 非法", f"{len(bad_status)} 非法", not bad_status)

    # E6 追溯基线枚举
    bad_src = [(norm(t.get("R编号")), norm(t.get("源材料类型"))) for t in traces
               if norm(t.get("源材料类型")) not in VALID_SRC_TYPE]
    add("E6a", "追溯基线源材料类型枚举", "0 非法", f"{len(bad_src)} 非法", not bad_src, "重要")
    bad_ext = [(norm(t.get("R编号")), norm(t.get("提取方式"))) for t in traces
               if norm(t.get("提取方式")) not in VALID_EXTRACT]
    add("E6b", "追溯基线提取方式枚举", "0 非法", f"{len(bad_ext)} 非法", not bad_ext, "重要")

    # C1 模糊词（仅可测需求）
    vague = []
    for r in reqs:
        if norm(r.get("可测性")) == "可测":
            text = norm(r.get("验收标准"))
            for w in VAGUE:
                if w in text:
                    vague.append((norm(r.get("R编号")), w))
                    break
    add("C1", "可测需求验收标准无模糊词", "0 命中", f"{len(vague)} 命中", not vague)

    # C2 不可测/部分可测必须有 Q
    q_r_set = {r for q in qs for r in split_multi(q.get("涉及R编号"))}
    no_q_un = [norm(r.get("R编号")) for r in reqs
               if norm(r.get("可测性")) == "不可测" and norm(r.get("R编号")) not in q_r_set]
    add("C2a", "不可测需求均有 Q", "0 缺失", f"{len(no_q_un)} 缺失", not no_q_un)
    no_q_partial = [norm(r.get("R编号")) for r in reqs
                    if norm(r.get("可测性")) == "部分可测" and norm(r.get("R编号")) not in q_r_set]
    add("C2b", "部分可测需求均有 Q", "0 缺失", f"{len(no_q_partial)} 缺失", not no_q_partial, "重要")

    # C3 来源定位
    no_src = [norm(r.get("R编号")) for r in reqs if not norm(r.get("来源定位"))]
    add("C3", "来源定位非空", "0 缺失", f"{len(no_src)} 缺失", not no_src)

    # Q1 Q 关联 R 存在
    invalid_q = [(norm(q.get("Q编号")), r) for q in qs for r in split_multi(q.get("涉及R编号"))
                 if r not in id_set]
    add("Q1", "Q 关联 R 存在", "0 无效", f"{len(invalid_q)} 无效", not invalid_q)

    # Q2/Q3 枚举
    bad_qt = [(norm(q.get("Q编号")), norm(q.get("类型"))) for q in qs
              if norm(q.get("类型")) not in VALID_Q_TYPE]
    add("Q2", "Q 类型枚举", "0 非法", f"{len(bad_qt)} 非法", not bad_qt)
    bad_qs = [(norm(q.get("Q编号")), norm(q.get("状态"))) for q in qs
              if norm(q.get("状态")) not in VALID_Q_STATUS]
    add("Q3", "Q 状态枚举", "0 非法", f"{len(bad_qs)} 非法", not bad_qs)

    # Q4/Q5
    empty_q = [norm(q.get("Q编号")) for q in qs if not split_multi(q.get("涉及R编号"))]
    add("Q4", "每条 Q 至少关联 1 个 R", "0 缺失", f"{len(empty_q)} 缺失", not empty_q)
    no_owner = [norm(q.get("Q编号")) for q in qs if not norm(q.get("负责人"))]
    add("Q5", "Q 负责人非空", "0 缺失", f"{len(no_owner)} 缺失", not no_owner, "重要")

    # T1/T2/T4
    trace_ids = {norm(t.get("R编号")) for t in traces}
    miss = [i for i in ids if i not in trace_ids]
    extra = [i for i in trace_ids if i not in id_set]
    add("T1", "追溯覆盖全部 R", "0 缺失", f"{len(miss)} 缺失", not miss)
    add("T2", "追溯无需求清单外的 R", "0 多余", f"{len(extra)} 多余：{extra[:10]}", not extra)
    bad_conf = [(norm(t.get("R编号")), norm(t.get("置信度"))) for t in traces
                if norm(t.get("置信度")) not in VALID_CONF]
    add("T4", "追溯置信度枚举", "0 非法", f"{len(bad_conf)} 非法", not bad_conf, "重要")

    # T3 低/中置信度有 Q 或备注
    q_by_r = {r for q in qs for r in split_multi(q.get("涉及R编号"))}
    req_by_id = {norm(r.get("R编号")): r for r in reqs}
    weak = []
    for t in traces:
        if norm(t.get("置信度")) in ("低", "中"):
            rid = norm(t.get("R编号"))
            note = norm(req_by_id.get(rid, {}).get("备注"))
            if rid not in q_by_r and not note:
                weak.append(rid)
    add("T3", "低/中置信度有 Q 或备注", "0 缺失", f"{len(weak)} 缺失", not weak, "重要")

    # D1 优先级
    pc = Counter(norm(r.get("优先级")) for r in reqs)
    bad_p = [k for k in pc if k not in VALID_PRI]
    p0 = pc.get("P0", 0)
    ratio = p0 / len(reqs) * 100 if reqs else 0
    add("D1", "优先级枚举且 P0≤60%", "0 非法/0<P0≤60%",
        f"非法{len(bad_p)}/P0={p0}({ratio:.1f}%)",
        not bad_p and 0 < p0 <= 0.6 * len(reqs))

    # F1/F2
    dup = [t for t, c in Counter(norm(r.get("需求标题")) for r in reqs).items() if c > 1]
    add("F1", "需求标题唯一", "0 重复", f"{len(dup)} 重复", not dup, "重要")
    no_mod = [norm(r.get("R编号")) for r in reqs if not norm(r.get("所属模块"))]
    add("F2", "所属模块非空", "0 缺失", f"{len(no_mod)} 缺失", not no_mod, "重要")

    # 统计
    type_dist = Counter(norm(r.get("需求类型")) for r in reqs)
    test_dist = Counter(norm(r.get("可测性")) for r in reqs)
    status_dist = Counter(norm(r.get("状态")) for r in reqs)
    qstatus_dist = Counter(norm(q.get("状态")) for q in qs)
    trace_hit = len(trace_ids & id_set)
    trace_ratio = (trace_hit / len(id_set) * 100) if id_set else 0

    blocking = [r for r in results if r[4] == "FAIL" and r[5] == "阻塞"]
    any_fail = [r for r in results if r[4] == "FAIL"]

    lines = ["# 需求程序化自检报告", ""]
    lines.append(f"- 需求清单：{a.req}（有效 {len(reqs)} 行，跳过 {len(req_dropped)} 行）")
    lines.append(f"- 冲突待确认：{a.q}（有效 {len(qs)} 行，跳过 {len(q_dropped)} 行）")
    lines.append(f"- 追溯基线：{a.trace}（有效 {len(traces)} 行，跳过 {len(tr_dropped)} 行）")
    lines.append("")
    if req_dropped or q_dropped or tr_dropped:
        lines.append("> 警告：输入中存在非数据行已被跳过（通常是模板说明文字或空行），请核对。")
        lines.append("")

    lines.append("## 一、统计（脚本实测）")
    lines.append("")
    lines.append(f"- 需求总数：{len(reqs)}")
    lines.append(f"- 需求类型分布：{dict(type_dist)}")
    lines.append(f"- 优先级分布：{dict(pc)}")
    lines.append(f"- 可测性分布：{dict(test_dist)}")
    lines.append(f"- 状态分布：{dict(status_dist)}")
    lines.append(f"- Q 总数：{len(qs)}；状态分布：{dict(qstatus_dist)}")
    lines.append(f"- 追溯覆盖率：{trace_hit}/{len(id_set)}（{trace_ratio:.1f}%）")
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

    report = "\n".join(lines) + "\n"
    with open(a.out, "w", encoding="utf-8") as f:
        f.write(report)
    print(report)
    return 1 if blocking else 0


if __name__ == "__main__":
    sys.exit(main())