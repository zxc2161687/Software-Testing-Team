#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""由同一份用例 CSV 生成 workflow-runner / robust_case_runner 可直接执行的 scenario JSON。

这是 testcase-generator 的第四份产物：与 xlsx/csv 同源派生，把「人可读 + 机器可执行」
双层用例转换为 playwright-automation 的 scenario JSON（steps + structured assertions）。

V2.3 契约升级（5 项）：
1. 统一执行入口：消费 15 列（含真实路由/Tab路径/控件类型/字段label原文），把定位锚点
   写入 scenario.executionAnchor 与每个 step.anchor，workflow-runner 可据此定位。
2. 第 16 列「执行指令」（可选 JSON 动作数组）：优先消费，生成确定性 steps。
   没有该列时降级为 smoke 模式（executionMode=smoke），并在 scenario/report 中明确标注。
3. 断言类型化：把 A10 五类断言（具体值/状态/计数/提示文案/尺寸数值）落成结构化 assertions，
   executor 按 type 选择核对策略（value/status/count/toast/size）。
4. 双层结构：scenario 同时保留 humanText（原步骤/预期）与 machineSteps（结构化动作），
   人可读与机器可执行同源。
5. 契约字段完整传递：scenario.contractFields 记录 15 列 + 第16列的传递状态，
   供 qa-pipeline/contract_check.py 校验，缺失即阻塞。

设计原则：
- 有「执行指令」列 -> executionMode=full，steps 来自 JSON，断言来自结构化 assertions；
- 无「执行指令」列 -> executionMode=smoke，steps 由文本推断并标注置信度，只承诺页面级冒烟；
- 绝不把 smoke 模式伪装成完整执行。

V2.4.2 借鉴新增「生成即核对」（局部借鉴，不新建探测机制）：
- 生成 scenario 时，若提供 --ui-discovery（设计阶段 Step 0.5 已有产物），
  立即用其中的 route/tabs/fields/buttons 对本次生成的锚点与步骤做静态核对；
- 核对只比对"已有冒探事实"，不打开浏览器、不发起新的界面探测；
- 核对结果写入 scenario.generationCheck 与 scenarios-report.json，
  沿用既有置信度等级 high/medium/low/manual，不引入新等级；
- 涉及跳过动作的场景一律转人工，不做自动降级、不自动改断言。

用法:
    python cases_to_scenarios.py --input cases.csv --output-dir ./scenarios \
        [--base-url URL] [--limit N] [--ui-discovery ui-discovery.json]

依赖: 仅标准库。退出码: 0=成功; 1=失败; 2=参数错误。
"""
import argparse
import csv
import json
import os
import re
import sys
from datetime import datetime, timezone

# 15 列必填 + 第16列可选（执行指令）
HEADER = ["用例编号", "所属模块", "用例标题", "用例类型", "优先级",
          "前置条件", "测试数据", "操作步骤", "预期结果", "执行结果", "备注",
          "真实路由", "Tab/抽屉路径", "控件类型", "字段 label 原文"]
OPTIONAL_HEADER = ["执行指令"]
ANCHOR_FIELDS = ["真实路由", "Tab/抽屉路径", "控件类型", "字段 label 原文"]
ASSERTION_TYPES = {"具体值", "状态", "计数", "提示文案", "尺寸数值"}


def split_numbered(text):
    """操作步骤用真实换行，预期结果用中文分号串联，两者都归一为步骤列表。"""
    if not text:
        return []
    norm = re.sub(r"<(br|/p|/div)>", "\n", str(text), flags=re.I)
    norm = re.sub(r"[；;]\s*(?=\d+[.、．)）])", "\n", norm)
    parts = [p.strip() for p in re.split(r"\n+", norm) if p.strip()]
    out = []
    for p in parts:
        m = re.match(r"^(\d+)[.、．)）]\s*(.*)$", p)
        if m:
            out.append(m.group(2).strip())
        elif out:
            out[-1] += " " + p
        else:
            out.append(p)
    return [x for x in out if x]


def quoted(text):
    return [m.group(1) or m.group(2) or m.group(3)
            for m in re.finditer(r"「([^」]+)」|\"([^\"]+)\"|\u201c([^\u201d]+)\u201d", text)]


def slug(s):
    s = re.sub(r"[^a-z0-9]+", "-", str(s or "").lower()).strip("-")
    return s or "case"


def parse_instruction_column(case):
    """解析第16列「执行指令」：返回 (actions, structured_assertions, error)。"""
    raw = (case.get("执行指令") or "").strip()
    if not raw:
        return None, None, None
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as e:
        return None, None, f"执行指令 JSON 解析失败: {e}"
    if isinstance(data, dict):
        actions = data.get("steps") or data.get("actions") or []
        assertions = data.get("assertions") or []
    elif isinstance(data, list):
        actions, assertions = data, []
    else:
        return None, None, "执行指令必须是 JSON 数组或含 steps/assertions 的对象"
    if not isinstance(actions, list):
        return None, None, "执行指令 steps 必须是数组"
    allowed = {"goto", "click", "fill", "select", "upload", "wait", "assert", "log", "assert-only"}
    for i, a in enumerate(actions):
        if not isinstance(a, dict):
            return None, None, f"执行指令第 {i+1} 项不是对象"
        if a.get("type") not in allowed:
            return None, None, f"执行指令第 {i+1} 项 action 非法: {a.get('type')}"
    return actions, assertions, None


def infer_step(text, module, anchor):
    """smoke 模式：文本推断动作。返回 (step_dict, confidence, note)。"""
    t = text.strip()
    quotes = quoted(t)

    if re.search(r"上传", t):
        return {"type": "log", "message": f"[需人工] 文件上传: {t}"}, "manual", "需准备本地文件"
    if re.search(r"接口|mock|返回500|代理", t):
        return {"type": "log", "message": f"[需人工/接口拦截] {t}"}, "manual", "需接口 mock 或代理"
    if re.search(r"另一终端|另一台|并发|移动端|手机端", t):
        return {"type": "log", "message": f"[需人工/多会话/移动端] {t}"}, "manual", "需额外环境"

    if re.search(r"打开", t) and re.search(r"编辑", t):
        row = quotes[0] if quotes else "目标行"
        return ({"type": "click", "selector": f'tr:has-text("{row}") >> button:has-text("编辑")',
                 "anchor": anchor}, "medium", "按行文本 + 编辑按钮")

    m = re.match(r"定位「([^」]+)」行[，,]?\s*点击(?:操作列)?「([^」]+)」", t)
    if m:
        return ({"type": "click", "selector": f'tr:has-text("{m.group(1)}") >> button:has-text("{m.group(2)}")',
                 "anchor": anchor}, "medium", "行内按钮")

    if re.search(r"切换.*(Tab|标签)|切换至", t):
        target = quotes[0] if quotes else (anchor.get("tab") if anchor else None)
        if target:
            return {"type": "click", "selector": f"role:tab|{target}", "anchor": anchor}, "medium", "Tab 名来自步骤/冒探"
        return {"type": "log", "message": f"[待补定位] {t}"}, "low", ""

    if re.search(r"筛选", t):
        m = re.search(r"筛选\s*([^=＝]+)[=＝]\s*(.+)", t)
        if m:
            return ({"type": "select", "selector": f"label:{m.group(1).strip()}",
                     "option": m.group(2).strip(), "anchor": anchor}, "medium", "筛选项标签")

    if re.match(r"^(进入|打开|访问|跳转至?)", t) and re.search(r"模块|工作台|任务中心|页面|视图", t):
        url = anchor.get("route") if anchor and anchor.get("route") else "{{baseUrl}}/" + slug(module)
        return {"type": "goto", "url": url, "anchor": anchor}, "high" if anchor and anchor.get("route") else "medium", \
            "路由来自 UI 冒探" if anchor and anchor.get("route") else "入口 URL 为占位"

    m = re.search(r"(优先级|状态|类型|视角|方向).*(?:改为|选择|设为)\s*[「\"]?([^」\"，。]+)", t)
    if m:
        return {"type": "select", "selector": f"label:{m.group(1)}", "option": m.group(2),
                "anchor": anchor}, "medium", "下拉标签"

    m = re.search(r"(?:任务)?(名称|说明|标题|描述|负责人|协作人|截止日期|邮箱|密码|手机号|地址|备注).*"
                  r"(?:改为|输入|填写|录入|置为)\s*[「\"]?([^」\"，。]+)", t)
    if m:
        value = quotes[0] if quotes else m.group(2)
        label = anchor.get("label") if anchor and anchor.get("label") else m.group(1)
        return {"type": "fill", "selector": f"label:{label}", "value": value,
                "anchor": anchor}, "high" if anchor and anchor.get("label") else "medium", "字段 label 来自冒探"

    if re.search(r"清空", t) and quotes:
        return {"type": "fill", "selector": f"label:{quotes[0]}", "value": "", "anchor": anchor}, "medium", "清空字段"

    m = re.search(r"清空搜索[，,]?\s*输入「([^」]+)」", t)
    if m:
        return {"type": "fill", "selector": "placeholder:搜索", "value": m.group(1), "anchor": anchor}, "medium", "搜索框"

    if re.search(r"保存表单|再次点击「保存」|点击「保存」", t):
        return {"type": "click", "selector": "role:button|保存", "anchor": anchor}, "high", "保存按钮"

    if re.search(r"粘贴追加", t):
        return {"type": "log", "message": f"[需人工] {t}"}, "manual", "超长文本边界需构造具体值"

    if re.match(r"^(观察|查看|检查|确认|验证)", t):
        return {"type": "assert-only", "anchor": anchor}, "manual", "观察类步骤，断言取自预期结果列"

    if re.search(r"等待", t):
        return {"type": "wait", "condition": "domcontentloaded", "anchor": anchor}, "medium", ""

    return {"type": "log", "message": f"[待补定位] {t}", "anchor": anchor}, "low", "无法推断"


def infer_assertions(items):
    """smoke 模式：从预期文本尽力推断断言，标注 inferred。"""
    out = []
    for item in items:
        qs = quoted(item)
        chg = re.search(r"由\s*(\d+)\s*(?:变|降|升|改)为\s*(\d+)|(\d+)\s*(?:→|->|至)\s*(\d+)", item)
        if chg:
            out.append({"type": "计数", "expected": int(chg.group(2) or chg.group(4)), "inferred": True, "raw": item})
            continue
        if re.search(r"\d+\s*(条|个|项|行)", item):
            m = re.search(r"(\d+)\s*(条|个|项|行)", item)
            if m:
                out.append({"type": "计数", "expected": int(m.group(1)), "inferred": True, "raw": item})
                continue
        if re.search(r"(px|像素|宽度|高度|offsetWidth|尺寸)", item):
            m = re.search(r"(\d+)\s*(px|像素)?", item)
            if m:
                out.append({"type": "尺寸数值", "expected": int(m.group(1)), "inferred": True, "raw": item})
                continue
        if re.search(r"Toast|提示|文案|显示", item) and qs:
            out.append({"type": "提示文案", "expected": qs[0], "inferred": True, "raw": item})
            continue
        if re.search(r"状态|变为|标签", item) and qs:
            out.append({"type": "状态", "expected": qs[0], "inferred": True, "raw": item})
            continue
        if qs:
            out.append({"type": "具体值", "expected": qs[0], "inferred": True, "raw": item})
    return out


def normalize_assertions(raw_assertions):
    """校验并规范化结构化断言（来自执行指令列）。"""
    alias = {"value": "具体值", "status": "状态", "count": "计数", "toast": "提示文案", "size": "尺寸数值"}
    out = []
    for a in raw_assertions or []:
        if not isinstance(a, dict):
            continue
        t = a.get("type")
        if t not in ASSERTION_TYPES and t not in alias:
            continue
        norm = {"type": alias.get(t, t),
                "expected": a.get("expected", a.get("value")),
                "selector": a.get("selector"), "label": a.get("label"),
                "inferred": False}
        if a.get("compare"):
            norm["compare"] = a["compare"]
        out.append(norm)
    return out


def build_anchor(case):
    """从 UI 冒探的 4 列构成定位锚点。"""
    return {
        "route": (case.get("真实路由") or "").strip() or None,
        "tab": (case.get("Tab/抽屉路径") or "").strip() or None,
        "controlType": (case.get("控件类型") or "").strip() or None,
        "label": (case.get("字段 label 原文") or "").strip() or None,
    }


def contract_fields(case, anchor, mode, has_instruction):
    """记录 15 列 + 第16列传递状态，供契约门禁校验。"""
    key_map = {"真实路由": "route", "Tab/抽屉路径": "tab",
               "控件类型": "controlType", "字段 label 原文": "label"}
    fields = {}
    for k in HEADER:
        fields[k] = {"present": bool((case.get(k) or "").strip())}
    for k in ANCHOR_FIELDS:
        fields[f"anchor.{k}"] = {"present": bool(anchor.get(key_map[k]))}
    fields["执行指令"] = {"present": has_instruction, "optional": True}
    fields["executionMode"] = {"value": mode}
    return fields


def load_ui_discovery(path):
    """读取设计阶段已有的 UI 冒探产物。不存在或格式错误时返回 None，不阻断生成。"""
    if not path:
        return None
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            data = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        print(f"[生成即核对] 警告：无法读取 ui-discovery（{e}），跳过核对", file=sys.stderr)
        return None
    if not isinstance(data, dict):
        print("[生成即核对] 警告：ui-discovery 顶层不是对象，跳过核对", file=sys.stderr)
        return None
    # 兼容多页面结构：pages[] 中每页可有自己的 route/tabs/fields/buttons
    if "pages" in data and isinstance(data["pages"], list):
        data = dict(data)
        data["_pages"] = data["pages"]
    return data


def discovery_for_case(discovery, scenario):
    """按用例真实路由选择对应的冒探页，避免用首页冒探核对其它页面产生误报。"""
    if not discovery:
        return None
    pages = discovery.get("_pages")
    if not pages:
        return discovery
    route = (scenario.get("executionAnchor") or {}).get("route")
    if not route:
        return discovery
    for page in pages:
        if not isinstance(page, dict):
            continue
        if str(page.get("route", "")).rstrip("/") == str(route).rstrip("/"):
            merged = dict(page)
            merged["_pages"] = pages
            return merged
    return discovery


def check_against_discovery(scenario, conf, discovery):
    """生成即核对：用已有冒探事实静态核对锚点与步骤，返回核对结果字典。

    只核对，不改写 scenario 的步骤/断言；异常一律标注转人工，不自动降级。
    """
    if not discovery:
        return None
    items = []
    anchor = scenario.get("executionAnchor") or {}

    route = discovery.get("route")
    if route:
        if anchor.get("route") and str(route).rstrip("/") == str(anchor["route"]).rstrip("/"):
            items.append({"item": "真实路由", "result": "high", "detail": "路由与冒探一致"})
        elif anchor.get("route"):
            items.append({"item": "真实路由", "result": "manual",
                          "detail": f"用例路由 {anchor['route']} 与冒探 {route} 不一致，转人工确认"})
        else:
            items.append({"item": "真实路由", "result": "low", "detail": "用例缺真实路由，冒探有值，待补"})
    else:
        items.append({"item": "真实路由", "result": "low", "detail": "冒探未提供 route，无法核对"})

    tabs = discovery.get("tabs") or []
    tab = anchor.get("tab")
    if tab:
        if tabs and any(str(tab) in str(t) or str(t) in str(tab) for t in tabs):
            items.append({"item": "Tab/抽屉路径", "result": "high", "detail": "Tab 与冒探清单匹配"})
        elif tabs:
            items.append({"item": "Tab/抽屉路径", "result": "manual",
                          "detail": f"Tab「{tab}」不在冒探清单 {tabs}，转人工确认"})
        else:
            items.append({"item": "Tab/抽屉路径", "result": "medium", "detail": "冒探未提供 tabs，无法核对"})

    fields = discovery.get("fields") or []
    label = anchor.get("label")
    control = anchor.get("controlType")
    if label:
        matched = [f for f in fields if str(f.get("label", "")).strip() == str(label).strip()]
        if matched:
            field = matched[0]
            if control and str(field.get("control", "")).strip() != str(control).strip():
                items.append({"item": "控件类型", "result": "manual",
                              "detail": f"用例控件 {control} 与冒探 {field.get('control')} 不一致，转人工确认"})
            else:
                items.append({"item": "字段 label", "result": "high", "detail": "label 命中冒探字段"})
                options = field.get("options") or []
                if options:
                    items.append({"item": "枚举项", "result": "medium",
                                  "detail": f"冒探枚举 {len(options)} 项：{'/'.join(map(str, options[:5]))}"})
        else:
            items.append({"item": "字段 label", "result": "manual",
                          "detail": f"label「{label}」未命中冒探字段，转人工确认"})
    elif control:
        items.append({"item": "控件类型", "result": "medium", "detail": "用例有控件类型但无 label，仅部分可核对"})

    buttons = discovery.get("buttons") or []
    button_texts = [str(b.get("text", "")).strip() for b in buttons if isinstance(b, dict)]
    if button_texts:
        referenced = []
        for step in scenario.get("steps", []):
            for key in ("selector", "label", "message"):
                val = str(step.get(key, ""))
                for bt in button_texts:
                    if bt and bt in val:
                        referenced.append(bt)
        if referenced:
            items.append({"item": "按钮文案", "result": "high",
                          "detail": f"步骤引用冒探按钮：{'/'.join(sorted(set(referenced)))}"})
        else:
            items.append({"item": "按钮文案", "result": "medium", "detail": "冒探有按钮清单，但本用例未引用"})

    low_steps = [x for x in conf if x.get("confidence") in ("low", "manual")]
    if low_steps:
        items.append({"item": "低置信步骤", "result": "manual",
                      "detail": f"{len(low_steps)} 步为 low/manual，转人工补齐，不自动降级"})

    counts = {"high": 0, "medium": 0, "low": 0, "manual": 0}
    for it in items:
        counts[it["result"]] = counts.get(it["result"], 0) + 1
    needs_human = [it for it in items if it["result"] == "manual"]
    return {"performed": True, "items": items, "counts": counts,
            "needsHuman": bool(needs_human),
            "note": "核对仅使用设计阶段已有 ui-discovery 事实，未新建界面探测；manual 项一律转人工，不自动跳过。"}


def build_scenario(case, base_url, discovery=None):
    anchor = build_anchor(case)
    step_texts = split_numbered(case["操作步骤"])
    exp_texts = split_numbered(case["预期结果"])
    actions, structured_assertions, err = parse_instruction_column(case)
    human_text = {"操作步骤": step_texts, "预期结果": exp_texts,
                  "前置条件": case.get("前置条件", ""), "测试数据": case.get("测试数据", "")}

    steps, confidence = [], []
    if actions is not None and not err:
        for i, a in enumerate(actions, 1):
            step = dict(a)
            step.setdefault("anchor", anchor)
            step.setdefault("label", f"{i}. {a.get('type')}")
            steps.append(step)
            confidence.append({"step": i, "confidence": "high", "note": "来自执行指令列", "text": step.get("label", "")})
        assertions = normalize_assertions(structured_assertions)
        mode = "full"
    else:
        mode = "smoke"
        if case.get("前置条件") or case.get("测试数据"):
            steps.append({"type": "log", "label": "用例上下文（数据准备）",
                          "message": f"前置条件: {case.get('前置条件','')} | 测试数据: {case.get('测试数据','')}",
                          "anchor": anchor})
        for i, txt in enumerate(step_texts, 1):
            action, conf, note = infer_step(txt, case.get("所属模块", ""), anchor)
            confidence.append({"step": i, "confidence": conf, "note": note, "text": txt[:80]})
            steps.append({"label": f"{i}. {txt[:60]}", **action})
        assertions = infer_assertions(exp_texts)

    if assertions:
        steps.append({"type": "assert-only", "label": "预期结果（结构化断言）",
                      "assertions": assertions, "anchor": anchor})

    scenario = {
        "name": f"{case['用例编号']} {case['用例标题']}",
        "slug": slug(case["用例编号"]),
        "description": (f"模块: {case.get('所属模块','')} | 类型: {case.get('用例类型','')} | "
                        f"优先级: {case.get('优先级','')} | 来源: {case.get('备注','')}"),
        "alwaysScreenshot": True,
        "sourceCase": case["用例编号"],
        "executionMode": mode,
        "executionAnchor": anchor,
        "humanText": human_text,
        "assertions": assertions,
        "contractFields": contract_fields(case, anchor, mode, actions is not None),
        "adapterMeta": {"priority": case.get("优先级", ""), "module": case.get("所属模块", ""),
                        "type": case.get("用例类型", ""), "note": case.get("备注", "")},
        "steps": steps,
    }
    if err:
        scenario["conversionError"] = err
    # 仅在启用核对时才写入 generationCheck，未提供 --ui-discovery 时不新增任何字段，
    # 保证输出与未接入本能力前完全一致（向后兼容）。
    gc_result = check_against_discovery(
        scenario, confidence, discovery_for_case(discovery, scenario))
    if gc_result:
        scenario["generationCheck"] = gc_result
    if base_url:
        for s in scenario["steps"]:
            if s.get("type") == "goto" and str(s.get("url", "")).startswith("{{baseUrl}}"):
                s["url"] = base_url + s["url"][len("{{baseUrl}}"):]
    return scenario, confidence, mode


def main():
    ap = argparse.ArgumentParser(description="用例 CSV 生成双层结构 scenario JSON（15+1 列）")
    ap.add_argument("--input", required=True, help="用例 CSV（15 列必填，第16列执行指令可选）")
    ap.add_argument("--output-dir", required=True, help="输出目录")
    ap.add_argument("--base-url", default=None, help="被测系统地址，替换 {{baseUrl}} 占位")
    ap.add_argument("--limit", type=int, default=None, help="只处理前 N 条用例")
    ap.add_argument("--ui-discovery", default=None,
                    help="设计阶段已有的 ui-discovery.json，用于生成即核对（不新建探测）")
    args = ap.parse_args()

    discovery = load_ui_discovery(args.ui_discovery)

    try:
        with open(args.input, "r", encoding="utf-8-sig", newline="") as f:
            rows = list(csv.DictReader(f))
    except OSError as e:
        print(f"读取失败: {e}", file=sys.stderr)
        return 1
    if not rows:
        print("CSV 为空", file=sys.stderr)
        return 1
    missing = [c for c in HEADER if c not in rows[0]]
    if missing:
        print(f"缺少列: {', '.join(missing)}", file=sys.stderr)
        return 1
    if args.limit:
        rows = rows[:args.limit]

    os.makedirs(args.output_dir, exist_ok=True)
    counts = {"high": 0, "medium": 0, "low": 0, "manual": 0}
    mode_counts = {"full": 0, "smoke": 0}
    report_cases, total_steps = [], 0
    check_totals = {"high": 0, "medium": 0, "low": 0, "manual": 0}
    human_cases = []

    for case in rows:
        if not case.get("用例编号"):
            continue
        scenario, conf, mode = build_scenario(case, args.base_url, discovery)
        mode_counts[mode] += 1
        file_name = slug(case["用例编号"]) + ".json"
        with open(os.path.join(args.output_dir, file_name), "w", encoding="utf-8") as f:
            json.dump(scenario, f, ensure_ascii=False, indent=2)
            f.write("\n")
        c = {k: 0 for k in counts}
        for x in conf:
            c[x["confidence"]] += 1
            counts[x["confidence"]] += 1
        total_steps += len(conf)
        gc = scenario.get("generationCheck") or {}
        if gc.get("performed"):
            for k in check_totals:
                check_totals[k] += gc.get("counts", {}).get(k, 0)
            if gc.get("needsHuman"):
                human_cases.append(case["用例编号"])
        entry = {"id": case["用例编号"], "priority": case.get("优先级", ""),
                 "title": case.get("用例标题", ""), "scenario": file_name,
                 "executionMode": mode, "steps": len(conf), **c,
                 "unresolved": [x for x in conf if x["confidence"] in ("low", "manual")]}
        # 未启用核对时不写入 generationCheck / needsHuman，保持与基线输出完全一致。
        if gc.get("performed"):
            entry["generationCheck"] = gc.get("counts")
            entry["needsHuman"] = gc.get("needsHuman", False)
        report_cases.append(entry)

    report = {"generatedAt": datetime.now(timezone.utc).isoformat(),
              "totalCases": len(report_cases), "totalSteps": total_steps,
              "executionModes": mode_counts, "locatorConfidence": counts,
              "note": ("executionMode=full 表示用例含结构化执行指令，可完整自动执行；"
                       "executionMode=smoke 表示无执行指令，仅承诺页面级冒烟，不得视为完整执行。"
                       "high/medium 步骤可直接执行或轻微核对；low/manual 需人工补定位/造数据。"),
              "cases": report_cases}
    # 仅在启用核对时才追加 generationCheck 汇总块，未启用时报告结构与基线一致。
    if discovery:
        report["generationCheck"] = {"performed": True,
                                     "source": args.ui_discovery,
                                     "counts": check_totals,
                                     "needsHumanCases": human_cases,
                                     "note": "核对仅复用设计阶段已有 ui-discovery，未新建界面探测；manual 一律转人工，不自动跳过。"}
    with open(os.path.join(args.output_dir, "scenarios-report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print(f"已生成 {len(report_cases)} 个 scenario JSON 于 {args.output_dir}")
    print(f"执行模式: full {mode_counts['full']} | smoke {mode_counts['smoke']}")
    print(f"步骤总数 {total_steps} | high {counts['high']} | medium {counts['medium']} | "
          f"low {counts['low']} | manual {counts['manual']}")
    if discovery:
        print(f"生成即核对: high {check_totals['high']} | medium {check_totals['medium']} | "
              f"low {check_totals['low']} | manual {check_totals['manual']} | "
              f"转人工用例 {len(human_cases)} 条")
    else:
        print("生成即核对: 未启用（未提供 --ui-discovery）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
