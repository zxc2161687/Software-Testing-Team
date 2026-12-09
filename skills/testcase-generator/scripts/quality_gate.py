#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""用例质量门禁 v3

在 testcase-generator/scripts/self_check.py v2 基础上扩展：
- A2p 测试点落地率（程序化，阻塞）
- A2x 范围外混入（可选，阻塞）
- B5e 预期正向可验证性、B16 步骤预期值一致、B14 覆盖堆砌、B15 前置独立性
  （B13 在本包已被「计数断言弹性化」占用，故值一致性顺延为 B16；A9 为字符限制边界，规则覆盖沿用 A7）
- D2p 模块一致性（CSV BOM 沿用既有 C4，缺 BOM 时向 stderr 提示，不新增编号）
- M1-M5 度量采集：一次可用率、GT 遗漏率、复核工时、机械问题占比、异常边界占比
- 编号约定：本包 A9=字符限制边界、B13=计数断言弹性化、C7=规则覆盖，均为既有项，本脚本不占用

用法：
    python quality_gate.py --cases cases.csv --fp fp.csv --tp tp.csv \
        [--scope scope.csv] [--benchmark templates_dir] \
        [--out report.md] [--metrics-out metrics.json]

退出码：0=全部阻塞项通过；1=存在阻塞项 FAIL；2=参数或读取错误。
"""
import argparse
import csv
import json
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime

REQUIRED_COLS = [
    "用例编号", "所属模块", "用例标题", "用例类型", "优先级",
    "前置条件", "测试数据", "操作步骤", "预期结果", "执行结果", "备注",
]
MUST_FILL = [c for c in REQUIRED_COLS if c not in ("备注", "执行结果")]
VALID_TYPES = {"功能", "边界", "异常", "权限", "兼容", "性能", "界面"}
VALID_PRIORITY = {"P0", "P1", "P2"}
VAGUE_WORDS = ["正常", "正确", "符合预期", "无异常", "成功即可", "符合设计", "按预期展示", "表现正常"]
PLACEHOLDER_WORDS = ["任意值", "随便填", "随便", "测试123", "abc", "暂无数据"]
PRE_DEP_WORDS = ["同上", "如前序", "承接上条", "同上条"]
FP_RE = re.compile(r"FP-\d+")
TP_RE = re.compile(r"TP-[A-Za-z0-9-]+")
GT_RE = re.compile(r"GT-\d+")

SIGNAL_PATTERNS = [
    re.compile(r"[「『][^」』]{1,40}[」』]"),
    re.compile(r"\d+\s*(条|个|秒|元|%|位|天|次|字符)"),
    re.compile(r"(Toast|弹窗|按钮|状态标签|角标|提示文案|加载态|显隐)"),
    re.compile(r"(已提交|待审核|已过账|被驳回|已关闭|已取消)"),
]
TOAST_HINT = re.compile(
    r"(成功|失败|提示|错误|不存在|无权限|已更新|已保存|请|"
    r"早上好|下午好|晚上好|待我|暂无|进行中|已完成|已逾期|任务已|"
    r"详情|页面|菜单|按钮|开始|暂停|取消|提交|审批|合同|任务|展会)")


def read_csv(path):
    with open(path, "r", encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def has_bom(path):
    with open(path, "rb") as f:
        return f.read(3) == b"\xef\xbb\xbf"


def collect_ids(path, pattern):
    if not path:
        return None
    ids = set()
    for row in read_csv(path):
        for v in row.values():
            if v:
                ids.update(pattern.findall(str(v)))
    return ids


def parse_sources(remark):
    m = re.search(r"来源[：:]?\s*([^；;\n]*)", remark or "")
    if not m:
        return [], [], False
    seg = m.group(1)
    return FP_RE.findall(seg), TP_RE.findall(seg), True


def count_steps(text):
    if not text:
        return 0
    return len([ln for ln in re.split(r"[\n\r]+|<br\s*/?>|；", text)
                if re.match(r"\s*\d+[\.、)]", ln.strip())])


def extract_nums(text):
    out = set()
    for ln in re.split(r"[\n\r]+", text or ""):
        s = re.sub(r"^\s*\d+[\.、)]\s*", "", ln.strip())
        s = re.sub(r"20\d{2}[-/年]\d{1,2}[-/月]\d{1,2}日?", "", s)
        out.update(re.findall(r"\d+(?:\.\d+)?", s))
    return out


def quoted_text(text):
    return re.findall(r"[「『]([^」』]{1,40})[」』]", text or "")


def check(cases, fp_ids, tp_ids, scope_ids, fp_modules):
    results, stats = [], {}
    n = len(cases)
    stats["用例总数"] = n

    def add(code, item, target, actual, ok, level="阻塞"):
        results.append({"编号": code, "检查项": item, "应达": target,
                        "实测": actual, "结论": "PASS" if ok else "FAIL",
                        "级别": level, "阻塞": level == "阻塞"})

    empty_rows = [(c.get("用例编号"), [col for col in MUST_FILL if not (c.get(col) or "").strip()])
                  for c in cases]
    empty_rows = [(cid, miss) for cid, miss in empty_rows if miss]
    add("B1", "必填字段完整性", "0 空值", f"{len(empty_rows)} 行有空值", not empty_rows)
    stats["必填空值行"] = empty_rows[:20]

    ids = [(c.get("用例编号") or "").strip() for c in cases]
    fmt_ok = all(re.fullmatch(r"TC-\d{4}", i) for i in ids)
    uniq_ok = len(ids) == len(set(ids))
    seq = [int(i[3:]) for i in ids if re.fullmatch(r"TC-\d{4}", i)]
    seq_ok = bool(seq) and seq == list(range(1, len(seq) + 1))
    add("B2", "编号连续唯一", "连续唯一", f"格式{'OK' if fmt_ok else 'NG'}/唯一{'OK' if uniq_ok else 'NG'}/连续{'OK' if seq_ok else 'NG'}",
        fmt_ok and uniq_ok and seq_ok, "重要")

    per_case = {}
    missing_src = []
    for c in cases:
        fps, tps, tagged = parse_sources(c.get("备注"))
        cid = c.get("用例编号")
        per_case[cid] = (fps, tps, tagged)
        if not tagged or (not fps and not tps):
            missing_src.append(cid)
    add("B3a", "备注含来源标注", "0 缺失", f"{len(missing_src)} 行缺来源", not missing_src)
    stats["缺来源用例"] = missing_src[:20]

    invalid = []
    for cid, (fps, tps, _) in per_case.items():
        if fp_ids is not None:
            invalid += [(cid, f) for f in fps if f not in fp_ids]
        if tp_ids is not None:
            invalid += [(cid, t) for t in tps if t not in tp_ids]
    add("B3b", "来源编号存在性", "0 无效", f"{len(invalid)} 无效", not invalid)
    stats["无效来源"] = invalid[:20]

    if fp_ids:
        covered = set()
        for fps, _, _ in per_case.values():
            covered.update(f for f in fps if f in fp_ids)
        add("A1", "功能点覆盖率", "100%", f"{len(covered)}/{len(fp_ids)} ({len(covered)/len(fp_ids)*100:.1f}%)",
            len(covered) == len(fp_ids))
        stats["功能点覆盖率"] = f"{len(covered)}/{len(fp_ids)}"
        fp_types = defaultdict(set)
        for c in cases:
            for f in per_case[c.get("用例编号")][0]:
                if f in fp_ids:
                    fp_types[f].add((c.get("用例类型") or "").strip())
        for code, typ, blocking in [("A8a", "功能", True), ("A8b", "异常", True),
                                    ("A8c", "边界", False), ("A8d", "权限", False)]:
            lack = [f for f in fp_ids if typ not in fp_types.get(f, set())]
            add(code, f"每FP≥1{typ}类", "0 缺失", f"缺{len(lack)}", not lack,
                "阻塞" if blocking else "提示")
            stats[f"缺{typ}类功能点"] = lack[:20]
    else:
        add("A1", "功能点覆盖率", "需 --fp", "未提供，跳过", False, "提示")

    if tp_ids:
        tp_covered = set()
        for _, tps, _ in per_case.values():
            tp_covered.update(t for t in tps if t in tp_ids)
        pct = len(tp_covered) / len(tp_ids) * 100
        add("A2p", "测试点落地率", "100%", f"{len(tp_covered)}/{len(tp_ids)} ({pct:.1f}%)",
            len(tp_covered) == len(tp_ids))
        stats["测试点落地率"] = f"{len(tp_covered)}/{len(tp_ids)}"
        stats["未落地测试点"] = sorted(tp_ids - tp_covered)[:50]
    else:
        add("A2p", "测试点落地率", "需 --tp", "未提供，降级提示", True, "提示")

    if scope_ids is not None:
        outside = []
        for cid, (fps, _, _) in per_case.items():
            outside += [(cid, f) for f in fps if f not in scope_ids]
        add("A2x", "范围外功能点混入", "0 混入", f"{len(outside)} 混入", not outside)
        stats["范围外混入"] = outside[:20]

    over = [c.get("用例编号") for c in cases if count_steps(c.get("操作步骤")) > 10]
    nostep = [c.get("用例编号") for c in cases if count_steps(c.get("操作步骤")) == 0]
    add("B4", "步骤编号且≤10步", "0 超限/无步骤", f"超限{len(over)}/无步骤{len(nostep)}",
        not over and not nostep, "重要")

    vague = []
    for c in cases:
        exp = c.get("预期结果") or ""
        if any(w in exp for w in VAGUE_WORDS) and not any(p.search(exp) for p in SIGNAL_PATTERNS):
            vague.append(c.get("用例编号"))
    add("B5", "预期无模糊表述", "0 命中", f"{len(vague)} 命中", not vague)
    stats["预期模糊词命中"] = vague[:20]

    no_signal = [c.get("用例编号") for c in cases
                 if not any(p.search(c.get("预期结果") or "") for p in SIGNAL_PATTERNS)]
    add("B5e", "预期含具体现象", "0 缺失", f"{len(no_signal)} 缺失", not no_signal, "重要")
    stats["预期无具体现象"] = no_signal[:20]

    ph = [c.get("用例编号") for c in cases
          if any(w in (c.get("测试数据") or "") for w in PLACEHOLDER_WORDS)]
    add("B8", "测试数据非占位", "0 命中", f"{len(ph)} 命中", not ph, "重要")
    stats["数据占位命中"] = ph[:20]

    titles = [(c.get("用例标题") or "").strip() for c in cases]
    dup = [t for t, cnt in Counter(titles).items() if cnt > 1]
    add("B7", "标题全局唯一", "0 重复", f"{len(dup)} 重复", not dup, "重要")

    pc = Counter((c.get("优先级") or "").strip() for c in cases)
    p0 = pc.get("P0", 0)
    add("B9", "P0>0 且≤60%", "达标", f"P0={p0} ({p0/n*100 if n else 0:.1f}%)",
        0 < p0 <= 0.6 * n, "提示")
    tc = Counter((c.get("用例类型") or "").strip() for c in cases)
    bad_type = [t for t in tc if t not in VALID_TYPES]
    add("B10", "类型≥3类且枚举合法", "达标", f"{len(tc)}类/非法{len(bad_type)}",
        len(tc) >= 3 and not bad_type, "提示")
    stats["类型分布"] = dict(tc)
    stats["优先级分布"] = dict(pc)

    bad_pre = [c.get("用例编号") for c in cases
               if not ("账号" in (c.get("前置条件") or "")
                       and ("数据" in (c.get("前置条件") or "") or "系统" in (c.get("前置条件") or "")))]
    add("B11", "前置三要素", "0 缺失", f"{len(bad_pre)} 缺失", not bad_pre, "重要")

    dep = [c.get("用例编号") for c in cases
           if any(w in (c.get("前置条件") or "") for w in PRE_DEP_WORDS)]
    add("B15", "前置独立性", "0 命中", f"{len(dep)} 命中", not dep, "重要")

    num_mismatch = []
    for c in cases:
        miss = extract_nums(c.get("预期结果")) - extract_nums(
            (c.get("测试数据") or "") + "\n" + (c.get("操作步骤") or ""))
        if miss:
            num_mismatch.append((c.get("用例编号"), sorted(miss)))
    add("B12", "预期数字在数据/步骤出现", "提示清单", f"{len(num_mismatch)} 行待复核", True, "提示")
    stats["数字一致性待复核"] = num_mismatch[:20]

    val_mismatch = []
    for c in cases:
        for q in quoted_text(c.get("预期结果")):
            if TOAST_HINT.search(q):
                continue
            ctx = (c.get("操作步骤") or "") + " " + (c.get("测试数据") or "")
            if q not in ctx:
                val_mismatch.append((c.get("用例编号"), q))
                break
    add("B16", "步骤-预期值一致", "提示清单", f"{len(val_mismatch)} 行待复核", True, "提示")
    stats["值一致性待复核"] = val_mismatch[:20]

    pile = [(cid, len(fps)) for cid, (fps, _, _) in per_case.items() if len(fps) > 3]
    add("B14", "覆盖堆砌(FP>3)", "0 超限", f"{len(pile)} 行", not pile, "提示")
    stats["覆盖堆砌"] = pile[:20]

    bad_enum = [c.get("用例编号") for c in cases
                if (c.get("优先级") or "").strip() not in VALID_PRIORITY]
    add("C2", "优先级枚举合法", "0 非法", f"{len(bad_enum)} 非法", not bad_enum, "重要")

    if fp_modules:
        outside_mod = [c.get("用例编号") for c in cases
                       if (c.get("所属模块") or "").split("-")[0] not in fp_modules]
        add("D2p", "模块归属一致", "0 不一致", f"{len(outside_mod)} 不一致", not outside_mod, "重要")
        stats["模块不一致"] = outside_mod[:20]

    return results, stats


def collect_metrics(bench_dir, cases, stats):
    if not bench_dir:
        return None, "未提供基准集目录"
    import os
    notes = []
    m = {}

    def load(name):
        p = os.path.join(bench_dir, name)
        return read_csv(p) if os.path.exists(p) else []

    reviews = load("review_records.csv")
    gts = load("ground_truth_items.csv")
    snaps = load("ai_case_snapshots.csv")

    n = len(cases)
    m["用例总数"] = n
    if not reviews:
        notes.append("review_records.csv 为空或不存在，M1/M3/M4 无法计算")
    else:
        total = len(reviews)
        modified = sum(1 for r in reviews if (r.get("是否需修改") or "").strip() == "是")
        m["一次可用率"] = f"{(total-modified)/total*100:.1f}%"
        secs = sum(int(r.get("复核耗时秒") or 0) for r in reviews)
        m["复核工时(分钟/条)"] = f"{secs/60/n:.2f}" if n else "0"
        m4_den = modified
        m4_num = sum(1 for r in reviews if (r.get("脚本可拦截") or "").strip() == "是")
        m["机械问题占比"] = f"{m4_num/m4_den*100:.1f}%" if m4_den else "0%"
        m["复核记录数"] = total

    must_gt = [g for g in gts if (g.get("是否必测") or "").strip() == "是"]
    if must_gt:
        src_fps, src_tps = set(), set()
        pool = snaps if snaps else cases
        for c in pool:
            fps, tps, _ = parse_sources(c.get("备注"))
            src_fps.update(fps)
            src_tps.update(tps)
        covered = 0
        for g in must_gt:
            if (g.get("关联TP") in src_tps) or (g.get("关联FP") in src_fps):
                covered += 1
        m["GT必测条目数"] = len(must_gt)
        m["GT覆盖数"] = covered
        m["GT覆盖率"] = f"{covered/len(must_gt)*100:.1f}%"
        m["遗漏率"] = f"{(len(must_gt)-covered)/len(must_gt)*100:.1f}%"
    else:
        notes.append("ground_truth_items.csv 无必测条目，遗漏率无法计算")

    ty = stats.get("类型分布", {})
    m["异常边界占比"] = f"{(ty.get('异常',0)+ty.get('边界',0))/n*100:.1f}%" if n else "0%"
    return m, "；".join(notes) if notes else "全部指标已采集"


def build_report(results, stats, metrics, metric_note, args):
    fails = [r for r in results if r["结论"] == "FAIL" and r["阻塞"]]
    lines = ["# 用例质量门禁报告（v3）", "",
             f"- 用例文件：{args.cases}",
             f"- 功能点清单：{args.fp or '未提供'}",
             f"- 测试点清单：{args.tp or '未提供'}",
             f"- 生成时间：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}", "",
             "## 一、统计", ""]
    for k, v in stats.items():
        lines.append(f"- {k}：{v}")
    lines += ["", "## 二、逐项复核", "",
              "| 编号 | 检查项 | 应达 | 实测 | 结论 | 级别 |",
              "|:--|:--|:--|:--|:--:|:--:|"]
    for r in results:
        lines.append(f"| {r['编号']} | {r['检查项']} | {r['应达']} | {r['实测']} | {r['结论']} | {r['级别']} |")
    lines += ["", "## 三、度量采集", ""]
    if metrics:
        for k, v in metrics.items():
            lines.append(f"- {k}：{v}")
    lines.append(f"- 采集说明：{metric_note}")
    lines += ["", "## 四、结论", ""]
    if fails:
        lines.append(f"存在 {len(fails)} 个阻塞项 FAIL，禁止交付：" + "、".join(r["编号"] for r in fails))
    else:
        lines.append("全部阻塞项 PASS，允许交付。")
    return "\n".join(lines) + "\n", bool(fails)


def main():
    ap = argparse.ArgumentParser(description="用例质量门禁 v3")
    ap.add_argument("--cases", required=True)
    ap.add_argument("--fp")
    ap.add_argument("--tp")
    ap.add_argument("--scope", help="范围清单 CSV（含纳入功能点列）")
    ap.add_argument("--benchmark", help="黄金基准集 templates 目录")
    ap.add_argument("--out")
    ap.add_argument("--metrics-out")
    args = ap.parse_args()

    try:
        cases = read_csv(args.cases)
    except Exception as e:
        print(f"读取用例 CSV 失败：{e}", file=sys.stderr)
        return 2
    if not cases:
        print("用例 CSV 为空", file=sys.stderr)
        return 2
    missing = [c for c in REQUIRED_COLS if c not in cases[0]]
    if missing:
        print(f"缺少必需列：{', '.join(missing)}", file=sys.stderr)
        return 2

    fp_ids = collect_ids(args.fp, FP_RE) if args.fp else None
    tp_ids = collect_ids(args.tp, TP_RE) if args.tp else None
    scope_ids = collect_ids(args.scope, FP_RE) if args.scope else None
    fp_modules = set()
    if args.fp:
        for row in read_csv(args.fp):
            for key in ("所属板块", "板块", "所属模块"):
                if row.get(key):
                    fp_modules.add(row[key].strip())
                    break
        if not has_bom(args.cases):
            print("提示：用例 CSV 未带 UTF-8 BOM", file=sys.stderr)

    results, stats = check(cases, fp_ids, tp_ids, scope_ids, fp_modules)
    metrics, note = collect_metrics(args.benchmark, cases, stats)
    report, blocked = build_report(results, stats, metrics, note, args)

    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(report)
        print(f"报告已写入：{args.out}")
    if args.metrics_out and metrics:
        with open(args.metrics_out, "w", encoding="utf-8") as f:
            json.dump({"生成时间": datetime.now().isoformat(), "指标": metrics,
                       "采集说明": note,
                       "检查结果": [{k: v for k, v in r.items()} for r in results]},
                      f, ensure_ascii=False, indent=2)
        print(f"指标已写入：{args.metrics_out}")
    print(report)
    return 1 if blocked else 0


if __name__ == "__main__":
    sys.exit(main())
