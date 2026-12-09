#!/usr/bin/env python3
# 核心独立验证器。源码逐字取自来源文档，未作修改。
import argparse, json, os, sys, hashlib
from collections import defaultdict

def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(8192), b""):
            h.update(b)
    return h.hexdigest()

def load_records(p):
    recs = []
    prev = "GENESIS"
    with open(p, encoding="utf-8") as f:
        for i, line in enumerate(f, 1):
            if not line.strip():
                continue
            r = json.loads(line)
            payload = json.dumps({k: v for k, v in r.items() if k != "record_hash"},
                                 ensure_ascii=False, sort_keys=True)
            expect = hashlib.sha256((prev + payload).encode()).hexdigest()
            if r.get("prev_hash") != prev or r.get("record_hash") != expect:
                raise SystemExit(f"哈希链断裂：第 {i} 行 {r.get('case_id')}")
            prev = r["record_hash"]
            recs.append(r)
    return recs

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--min-pass-duration", type=float, default=0.05)
    a = ap.parse_args()
    run_dir = a.run if os.path.isdir(a.run) else os.path.join("runs", a.run)

    m = json.load(open(os.path.join(run_dir, "run_manifest.json"), encoding="utf-8"))
    if not m.get("sealed_at"):
        sys.exit("未密封，拒绝验证：请先运行 seal_evidence.py")
    profile = m["profile"]
    plan = json.load(open(os.path.join(run_dir, "plan.json"), encoding="utf-8"))
    plan_ids = {c["case_id"] for c in plan["cases"]}
    recs = load_records(os.path.join(run_dir, "execution_records.jsonl"))

    errors, warns = [], []
    by_case = defaultdict(list)
    for r in recs:
        by_case[r["case_id"]].append(r)

    # 1. 计划集合 vs 执行集合
    missing = plan_ids - set(by_case)
    extra = set(by_case) - plan_ids
    if missing: errors.append(f"未执行用例 {len(missing)} 个：{sorted(missing)[:10]}")
    if extra: errors.append(f"计划外用例 {len(extra)} 个：{sorted(extra)[:10]}")

    # 2. 状态合法与证据
    status_count = defaultdict(int)
    hash_owner = defaultdict(list)
    for cid, rs in by_case.items():
        if len(rs) > 1 and profile in ("P2","P3"):
            errors.append(f"{cid} 存在 {len(rs)} 条记录（P2+ 不允许重复）")
        r = rs[-1]
        status_count[r["status"]] += 1
        if r["status"] in ("skipped","blocked") and not r.get("reason"):
            errors.append(f"{cid} {r['status']} 缺少 reason")
        if r["status"] in ("passed","failed"):
            ev = r.get("evidence_dir")
            if not ev: errors.append(f"{cid} 缺少 evidence_dir"); continue
            base = os.path.join(run_dir, ev)
            if not os.path.isdir(base): errors.append(f"{cid} 证据目录不存在：{ev}"); continue
            # 校验每个证据文件 hash
            for rel, h in (r.get("evidence_hashes") or {}).items():
                full = os.path.join(base, rel)
                if not os.path.isfile(full):
                    errors.append(f"{cid} 证据缺失：{rel}"); continue
                if sha256_file(full) != h:
                    errors.append(f"{cid} 证据被篡改：{rel}")
                hash_owner[h].append(cid)
        if r["status"] == "passed" and r["duration_s"] < a.min_pass_duration:
            errors.append(f"{cid} passed 但时长 {r['duration_s']}s 过短")
        if r["status"] == "passed" and r["exit_code"] != 0:
            errors.append(f"{cid} passed 但 exit_code={r['exit_code']}")

    # 3. 证据哈希复用检测（P1+）
    if profile != "P0":
        for h, owners in hash_owner.items():
            if len(set(owners)) > 1:
                warns.append(f"证据哈希被多用例复用：{sorted(set(owners))}")

    # 4. manifest 密封完整性
    sealed = {}
    for line in open(os.path.join(run_dir, "manifest.sha256"), encoding="utf-8"):
        if not line.strip(): continue
        h, rel = line.strip().split("  ", 1)
        sealed[rel] = h
    for rel, h in sealed.items():
        full = os.path.join(run_dir, rel)
        if not os.path.isfile(full):
            errors.append(f"密封文件丢失：{rel}"); continue
        if sha256_file(full) != h:
            errors.append(f"密封文件被改：{rel}")

    # 5. 汇总
    total = len(plan_ids)
    report = {
        "run_id": m["run_id"], "profile": profile, "total": total,
        "executed": len(by_case),
        "passed": status_count["passed"], "failed": status_count["failed"],
        "blocked": status_count["blocked"], "skipped": status_count["skipped"],
        "sum_ok": sum(status_count.values()) == len(by_case),
        "errors": errors, "warnings": warns,
        "valid": len(errors) == 0,
    }
    json.dump(report, open(os.path.join(run_dir, "verification_report.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    sys.exit(0 if report["valid"] else 1)

if __name__ == "__main__":
    main()
