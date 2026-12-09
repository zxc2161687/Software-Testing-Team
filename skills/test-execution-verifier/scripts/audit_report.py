#!/usr/bin/env python3
# 来源文档仅给出注释级描述与 HTML 必须包含的结构项：
#   读取 plan/records/verification_report，生成 audit.html，
#   含概览卡片、对账表、差异清单、每 case 证据链接、可疑信号、
#   抽样重放建议、profile 对应人工复核清单。
# 文档列出的结构项有两个编号为"1."，本实现按其列出内容全部覆盖。
# 人工复核清单的勾选项取自来源文档「人工验证全链路操作手册」第 6 步。
import argparse, json, os, hashlib, html

def resolve_run_dir(run):
    return run if os.path.isdir(run) else os.path.join("runs", run)

def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(8192), b""):
            h.update(b)
    return h.hexdigest()

def load_records(p):
    recs = []
    with open(p, encoding="utf-8") as f:
        for line in f:
            if line.strip():
                recs.append(json.loads(line))
    return recs

def chain_status(records_path):
    prev = "GENESIS"
    with open(records_path, encoding="utf-8") as f:
        for i, line in enumerate(f, 1):
            if not line.strip():
                continue
            r = json.loads(line)
            payload = json.dumps({k: v for k, v in r.items() if k != "record_hash"},
                                 ensure_ascii=False, sort_keys=True)
            expect = hashlib.sha256((prev + payload).encode()).hexdigest()
            if r.get("prev_hash") != prev or r.get("record_hash") != expect:
                return f"断裂于第 {i} 行（{r.get('case_id')}）"
            prev = r["record_hash"]
    return "链完整"

# 来源文档「人工验证全链路操作手册」第 6 步：按 profile 勾选复核清单
REVIEW_CHECKLIST = {
    "P0": ["对账 + exit_code"],
    "P1": ["对账 + exit_code", "证据存在 + 抽 1~3 重放"],
    "P2": ["对账 + exit_code", "证据存在 + 抽 1~3 重放", "哈希去重 + 时长下限 + 双人签字"],
    "P3": ["对账 + exit_code", "证据存在 + 抽 1~3 重放", "哈希去重 + 时长下限 + 双人签字",
           "WORM/签名 + 审批记录 + 抽 10 + 全失败用例复核"],
}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    a = ap.parse_args()

    run_dir = resolve_run_dir(a.run)
    plan = json.load(open(os.path.join(run_dir, "plan.json"), encoding="utf-8"))
    records_path = os.path.join(run_dir, "execution_records.jsonl")
    recs = load_records(records_path)
    report = json.load(open(os.path.join(run_dir, "verification_report.json"), encoding="utf-8"))
    profile = report.get("profile", "")
    chain = chain_status(records_path)

    replay_path = os.path.join(run_dir, "replay_plan.json")
    replay = json.load(open(replay_path, encoding="utf-8")) if os.path.isfile(replay_path) else []

    e = html.escape
    parts = []
    parts.append("<!DOCTYPE html><html><head><meta charset='utf-8'><title>audit.html</title>")
    parts.append("<style>body{font-family:sans-serif;margin:2em;}table{border-collapse:collapse;}"
                 "td,th{border:1px solid #ccc;padding:4px 8px;}</style></head><body>")

    # 1. 概览
    parts.append("<h1>1. 概览</h1><table>")
    for k in ("run_id", "profile", "total", "executed", "passed", "failed",
              "blocked", "skipped", "sum_ok", "valid"):
        parts.append(f"<tr><th>{e(str(k))}</th><td>{e(str(report.get(k, '')))}</td></tr>")
    parts.append("</table>")

    # 1(2). 三方对账
    plan_count = len(plan.get("cases", []))
    record_count = len({r["case_id"] for r in recs})
    report_count = report.get("executed", 0)
    parts.append("<h1>2. 三方对账</h1><table><tr><th>计划数</th><th>记录数</th>"
                 "<th>报告数</th><th>差异</th></tr>")
    diff = "无" if plan_count == record_count == report_count else "存在差异"
    parts.append(f"<tr><td>{plan_count}</td><td>{record_count}</td><td>{report_count}</td>"
                 f"<td>{e(diff)}</td></tr></table>")
    parts.append("<p>注：报告数取 verification_report.json 的 executed；"
                 "来源文档提到的 raw report 未提供，故未纳入对账。</p>")

    # 2. 差异清单
    parts.append("<h1>3. 差异清单</h1><h2>errors</h2><ul>")
    for item in report.get("errors", []):
        parts.append(f"<li>{e(str(item))}</li>")
    parts.append("</ul><h2>warnings</h2><ul>")
    for item in report.get("warnings", []):
        parts.append(f"<li>{e(str(item))}</li>")
    parts.append("</ul>")

    # 3. 逐用例表
    parts.append("<h1>4. 逐用例表</h1><table><tr><th>case_id</th><th>status</th>"
                 "<th>exit_code</th><th>duration</th><th>证据链接</th>"
                 "<th>record_hash</th></tr>")
    for r in recs:
        ev = r.get("evidence_dir") or ""
        link = f"<a href='{e(ev)}'>{e(ev)}</a>" if ev else ""
        parts.append(f"<tr><td>{e(str(r.get('case_id','')))}</td>"
                     f"<td>{e(str(r.get('status','')))}</td>"
                     f"<td>{e(str(r.get('exit_code','')))}</td>"
                     f"<td>{e(str(r.get('duration_s','')))}</td>"
                     f"<td>{link}</td><td>{e(str(r.get('record_hash','')))}</td></tr>")
    parts.append("</table>")

    # 4. 哈希链状态
    parts.append(f"<h1>5. 哈希链状态</h1><p>{e(chain)}</p>")

    # 5. 抽样重放建议
    parts.append("<h1>6. 抽样重放建议</h1>")
    if replay:
        parts.append("<table><tr><th>case_id</th><th>command</th></tr>")
        for item in replay:
            parts.append(f"<tr><td>{e(str(item.get('case_id','')))}</td>"
                         f"<td>{e(str(item.get('command','')))}</td></tr>")
        parts.append("</table>")
    else:
        parts.append("<p>未提供 replay_plan.json，未生成抽样重放建议。</p>")

    # 6. 人工复核清单
    parts.append("<h1>7. 人工复核清单</h1><ul>")
    for item in REVIEW_CHECKLIST.get(profile, []):
        parts.append(f"<li><input type='checkbox'> {e(item)}</li>")
    parts.append("</ul>")

    parts.append("<p>结论签署：verified_by / verified_at（人工填写）</p></body></html>")

    out = os.path.join(run_dir, "audit.html")
    open(out, "w", encoding="utf-8").write("\n".join(parts))
    print(out)

if __name__ == "__main__":
    main()
