#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""用例 CSV 程序化自检 v2

相对 v1 的增强：
- B3/A1 不再跳过：从备注“来源：FP-xxx[,TP-xxx]”解析来源，校验编号存在性与功能点覆盖率（阻塞）
- A8 按功能点聚合最小集：每 FP 至少 功能类 1 条、异常类 1 条（阻塞）；边界/权限缺失给提示
- B11 前置条件三要素：含“账号”且含“数据”或“系统”（重要）
- B12 数值一致性：预期含数字但测试数据/步骤均无 → 提示清单（不阻塞）
- B13 弹性断言（V3）：计数类硬编码"共N条/角标=N"且无弹性措辞 → 提示改弹性表述（不阻塞）
- B5 模糊词、B8 占位词扩充

用法:
    python self_check.py --cases cases.csv --fp 功能点清单.csv [--tp 测试点清单.csv] \
        [--out report.md] [--scope all|subset]

退出码: 0=全部阻塞项通过; 1=存在阻塞项 FAIL; 2=参数/读取错误。
"""
import argparse
import csv
import re
import sys
from collections import Counter, defaultdict

REQUIRED_COLS = [
    "用例编号", "所属模块", "用例标题", "用例类型", "优先级",
    "前置条件", "测试数据", "操作步骤", "预期结果", "执行结果", "备注",
]
MUST_FILL = [c for c in REQUIRED_COLS if c not in ("备注", "执行结果")]
VALID_TYPES = {"功能", "边界", "异常", "权限", "兼容", "性能", "界面"}
VALID_PRIORITY = {"P0", "P1", "P2"}
VALID_RESULT = {"通过", "失败", "阻塞", "未执行"}

VAGUE_WORDS = [
    "正常", "正确", "符合预期", "无异常", "成功即可", "应该没问题",
    "显示正常", "登录成功即可", "符合设计", "按预期展示", "表现正常",
]
PLACEHOLDER_WORDS = ["任意值", "随便填", "随便", "123", "abc", "测试123", "无", "暂无数据"]

FP_RE = re.compile(r"FP-\d+")
TP_RE = re.compile(r"TP-[A-Za-z0-9\-]+")


def read_csv(path):
    with open(path, "r", encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def collect_ids(path, pattern):
    if not path:
        return None
    rows = read_csv(path)
    ids = set()
    for r in rows:
        for v in r.values():
            if v:
                ids.update(pattern.findall(str(v)))
    return ids


def parse_sources(remark):
    """从备注中解析来源。要求备注含“来源”字样，其后到分号/换行为来源段。"""
    text = remark or ""
    m = re.search(r"来源[：:]?\s*[^；;\n]*", text)
    if not m:
        return [], [], False
    seg = m.group(0)
    return FP_RE.findall(seg), TP_RE.findall(seg), True


def count_steps(text):
    if not text:
        return 0
    return len([ln for ln in re.split(r"[\n\r]+|<br\s*/?>|；", text)
                if re.match(r"\s*\d+[\.、\)]", ln.strip())])


def has_three_elements(pre):
    p = pre or ""
    return ("账号" in p) and (("数据" in p) or ("系统" in p))


def nums(text):
    return set(re.findall(r"\d+(?:\.\d+)?", text or ""))


def check(cases, fp_ids, tp_ids, scope):
    results = []
    stats = {}
    n = len(cases)
    stats["用例总数"] = n

    def add(code, item, target, actual, ok, blocking=True, level=None):
        lv = level or ("阻塞" if blocking else "重要/提示")
        results.append((code, item, target, actual, "PASS" if ok else "FAIL", blocking, lv))

    # B1 必填完整
    empty_rows = []
    for c in cases:
        miss = [col for col in MUST_FILL if not (c.get(col) or "").strip()]
        if miss:
            empty_rows.append((c.get("用例编号"), miss))
    add("B1", "必填字段完整性", "0 空值", f"{len(empty_rows)} 行有空值", not empty_rows, True)
    stats["必填空值行"] = empty_rows[:20]

    # B2 编号
    ids = [(c.get("用例编号") or "").strip() for c in cases]
    fmt_ok = all(re.fullmatch(r"TC-\d{4}", i) for i in ids)
    unique_ok = len(ids) == len(set(ids))
    nums_ok = [int(i[3:]) for i in ids if re.fullmatch(r"TC-\d{4}", i)]
    seq_ok = bool(nums_ok) and nums_ok == list(range(1, len(nums_ok) + 1))
    add("B2", "编号 TC-0001 起连续唯一", "连续唯一无跳号",
        f"格式{'OK' if fmt_ok else 'NG'}/唯一{'OK' if unique_ok else 'NG'}/连续{'OK' if seq_ok else 'NG'}",
        fmt_ok and unique_ok and seq_ok, False)

    # B3 来源解析与存在性
    per_case_src = {}
    missing_src = []
    for c in cases:
        cid = c.get("用例编号")
        fps, tps, tagged = parse_sources(c.get("备注"))
        per_case_src[cid] = (fps, tps, tagged)
        if not tagged or (not fps and not tps):
            missing_src.append(cid)
    add("B3a", "备注含来源标注", "每行含来源 FP/TP", f"{len(missing_src)} 行缺来源",
        not missing_src, True)
    stats["缺来源用例"] = missing_src[:20]

    invalid_refs = []
    if fp_ids is not None:
        for cid, (fps, _, _) in per_case_src.items():
            for f in fps:
                if f not in fp_ids:
                    invalid_refs.append((cid, f))
    if tp_ids is not None:
        for cid, (_, tps, _) in per_case_src.items():
            for t in tps:
                if t not in tp_ids:
                    invalid_refs.append((cid, t))
    add("B3b", "来源编号存在性", "0 无效", f"{len(invalid_refs)} 无效",
        not invalid_refs, True)
    stats["无效来源"] = invalid_refs[:20]

    # A1 覆盖率
    if fp_ids:
        covered = set()
        for fps, _, _ in per_case_src.values():
            covered.update(f for f in fps if f in fp_ids)
        cov = len(covered) / len(fp_ids) * 100
        stats["功能点总数"] = len(fp_ids)
        stats["覆盖功能点数"] = len(covered)
        stats["覆盖率"] = f"{cov:.1f}%"
        if scope == "all":
            add("A1", "功能点覆盖率", "100%", f"{cov:.1f}%", len(covered) == len(fp_ids), True)
        else:
            add("A1", "功能点覆盖率", "范围子集不强制", f"{cov:.1f}%", True, True)
    else:
        add("A1", "功能点覆盖率", "需 --fp", "未提供功能点清单，跳过", True, False)

    # A8 每功能点最小集
    if fp_ids:
        fp_types = defaultdict(set)
        for c in cases:
            fps, _, _ = per_case_src[c.get("用例编号")]
            t = (c.get("用例类型") or "").strip()
            for f in fps:
                if f in fp_ids:
                    fp_types[f].add(t)
        lack_func = [f for f in fp_ids if "功能" not in fp_types.get(f, set())]
        lack_exc = [f for f in fp_ids if "异常" not in fp_types.get(f, set())]
        lack_bd = [f for f in fp_ids if "边界" not in fp_types.get(f, set())]
        lack_perm = [f for f in fp_ids if "权限" not in fp_types.get(f, set())]
        add("A8a", "每功能点≥1功能类", "0 缺失", f"缺{len(lack_func)}", not lack_func, True)
        add("A8b", "每功能点≥1异常类", "0 缺失", f"缺{len(lack_exc)}", not lack_exc, True)
        add("A8c", "每功能点边界类", "缺失给提示", f"缺{len(lack_bd)}", True, False, "提示")
        add("A8d", "每功能点权限类", "缺失给提示", f"缺{len(lack_perm)}", True, False, "提示")
        stats["缺功能类功能点"] = lack_func
        stats["缺异常类功能点"] = lack_exc
        stats["缺边界类功能点"] = lack_bd
        stats["缺权限类功能点"] = lack_perm
        stats["每功能点类型矩阵"] = {f: sorted(fp_types.get(f, set())) for f in sorted(fp_ids)}
    else:
        add("A8", "每功能点最小集", "需 --fp", "未提供功能点清单，跳过", True, False)

    # B4 步骤
    over = [c.get("用例编号") for c in cases if count_steps(c.get("操作步骤")) > 10]
    nostep = [c.get("用例编号") for c in cases if count_steps(c.get("操作步骤")) == 0]
    add("B4", "步骤编号分步且≤10步", "0 超限、0 无步骤",
        f"超限{len(over)}/无步骤{len(nostep)}", not over and not nostep, False)

    # B5 模糊词
    vague_hits = []
    for c in cases:
        exp = c.get("预期结果") or ""
        for w in VAGUE_WORDS:
            if w in exp:
                vague_hits.append((c.get("用例编号"), w))
                break
    add("B5", "预期无模糊表述", "0 命中", f"{len(vague_hits)} 命中", not vague_hits, True)
    stats["预期模糊词命中"] = vague_hits[:20]

    # B8 占位
    ph_hits = []
    for c in cases:
        data = c.get("测试数据") or ""
        for w in PLACEHOLDER_WORDS:
            if w in data:
                ph_hits.append((c.get("用例编号"), w))
                break
    add("B8", "测试数据非占位", "0 命中", f"{len(ph_hits)} 命中", not ph_hits, False)
    stats["数据占位命中"] = ph_hits[:20]

    # B7 标题去重
    titles = [(c.get("用例标题") or "").strip() for c in cases]
    dup = [t for t, cnt in Counter(titles).items() if cnt > 1]
    add("B7", "标题全局唯一", "0 重复", f"{len(dup)} 重复", not dup, False)
    stats["重复标题"] = dup[:20]

    # B9 优先级
    pc = Counter((c.get("优先级") or "").strip() for c in cases)
    p0 = pc.get("P0", 0)
    p0_ratio = p0 / n * 100 if n else 0
    stats["优先级分布"] = dict(pc)
    add("B9", "P0>0 且占比≤60%", "0<P0≤60%", f"P0={p0}({p0_ratio:.1f}%)",
        0 < p0 <= 0.6 * n, False)

    # B10 类型
    tc = Counter((c.get("用例类型") or "").strip() for c in cases)
    bad_type = [t for t in tc if t not in VALID_TYPES]
    stats["类型分布"] = dict(tc)
    add("B10", "用例类型≥3类且为枚举值", "≥3类/0非法", f"{len(tc)}类/非法{len(bad_type)}",
        len(tc) >= 3 and not bad_type, False)

    # B11 前置条件三要素
    bad_pre = [c.get("用例编号") for c in cases if not has_three_elements(c.get("前置条件"))]
    add("B11", "前置条件含账号+数据/系统", "0 缺失", f"{len(bad_pre)} 缺失",
        not bad_pre, False, "重要")
    stats["前置条件缺项"] = bad_pre[:20]

    # B12 数值一致性（提示）
    num_mismatch = []
    for c in cases:
        exp_nums = nums(c.get("预期结果"))
        src = (c.get("测试数据") or "") + " " + (c.get("操作步骤") or "")
        src_nums = nums(src)
        miss = sorted(exp_nums - src_nums, key=lambda x: float(x))
        if miss:
            num_mismatch.append((c.get("用例编号"), miss))
    add("B12", "预期数字在数据/步骤中出现", "提示清单", f"{len(num_mismatch)} 行待复核",
        True, False, "提示")
    stats["数字一致性待复核"] = num_mismatch[:20]

    # B13 弹性断言提示（V3 新增）：计数类硬编码数字依赖环境数据，应改为弹性表述。
    # 命中"共N条/显示N条/角标=N/总数为N"等且预期未含弹性措辞 → 提示（不阻塞）。
    count_pat = re.compile(r"(共|显示|为|是|=|等于)\s*\d+\s*(条|个|项|人|封|件|次)")
    elastic_pat = re.compile(r"一致|同步|实际|实时|命中条数|按.*数|随.*变化|取决于")
    hard_count = []
    for c in cases:
        exp = c.get("预期结果") or ""
        if count_pat.search(exp) and not elastic_pat.search(exp):
            hard_count.append(c.get("用例编号"))
    add("B13", "计数类断言用弹性表述（避免环境数据变化致假失败）", "提示清单",
        f"{len(hard_count)} 行硬编码计数", True, False, "提示")
    stats["硬编码计数待改弹性"] = hard_count[:20]

    # C1 执行结果
    bad_result = [c.get("用例编号") for c in cases
                  if (c.get("执行结果") or "").strip()
                  and (c.get("执行结果") or "").strip() not in VALID_RESULT]
    add("C1", "执行结果取值合法（留空或枚举内）", "0 非法", f"{len(bad_result)} 非法",
        not bad_result, False)

    # C2 优先级枚举
    bad_enum = [c.get("用例编号") for c in cases
                if (c.get("优先级") or "").strip() not in VALID_PRIORITY]
    add("C2", "优先级枚举合法", "0 非法", f"{len(bad_enum)} 非法", not bad_enum, False)

    return results, stats


def fmt_stat(v):
    if isinstance(v, dict):
        if v and all(isinstance(x, list) for x in v.values()):
            return "；".join(f"{k}:{'/'.join(x) if x else '空'}" for k, x in v.items())
        return "、".join(f"{a}:{b}" for a, b in v.items())
    if isinstance(v, list):
        if not v:
            return "无"
        out = []
        for item in v:
            if isinstance(item, tuple):
                out.append("(" + ",".join(str(x) for x in item) + ")")
            else:
                out.append(str(item))
        return "；".join(out)
    return str(v)


def build_report(results, stats, cases_path, fp_path, tp_path, scope):
    blocking_fail = [r for r in results if r[4] == "FAIL" and r[5]]
    any_fail = [r for r in results if r[4] == "FAIL"]
    lines = ["# 用例程序化自检报告", "",
             f"- 用例文件：{cases_path}",
             f"- 功能点清单：{fp_path or '未提供'}",
             f"- 测试点清单：{tp_path or '未提供'}",
             f"- 覆盖口径：{scope}", ""]
    lines.append("## 一、统计（脚本实测）")
    lines.append("")
    for k, v in stats.items():
        lines.append(f"- {k}：{fmt_stat(v)}")
    lines.append("")
    lines.append("## 二、逐项复核")
    lines.append("")
    lines.append("| 编号 | 检查项 | 应达 | 实测 | 结论 | 级别 |")
    lines.append("|:--|:--|:--|:--|:--:|:--:|")
    for code, item, target, actual, concl, blocking, level in results:
        lines.append(f"| {code} | {item} | {target} | {actual} | {concl} | {level} |")
    lines.append("")
    lines.append("## 三、结论")
    if blocking_fail:
        lines.append(f"存在 {len(blocking_fail)} 个阻塞项 FAIL，禁止交付："
                     + "、".join(r[0] for r in blocking_fail))
    elif any_fail:
        lines.append("阻塞项全部 PASS；重要/提示项存在 FAIL，需修复或书面说明："
                     + "、".join(r[0] for r in any_fail))
    else:
        lines.append("全部检查项 PASS，允许交付。")
    return "\n".join(lines) + "\n", bool(blocking_fail)


def main():
    ap = argparse.ArgumentParser(description="用例 CSV 程序化自检 v2")
    ap.add_argument("--cases", required=True, help="用例 CSV 路径")
    ap.add_argument("--fp", help="功能点清单 CSV 路径（强烈建议提供）")
    ap.add_argument("--tp", help="测试点清单 CSV 路径（可选）")
    ap.add_argument("--out", help="自检报告输出 .md 路径")
    ap.add_argument("--scope", choices=["all", "subset"], default="all")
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

    results, stats = check(cases, fp_ids, tp_ids, args.scope)
    report, blocking_fail = build_report(results, stats, args.cases, args.fp, args.tp, args.scope)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(report)
        print(f"报告已写入：{args.out}")
    print(report)
    return 1 if blocking_fail else 0


if __name__ == "__main__":
    sys.exit(main())