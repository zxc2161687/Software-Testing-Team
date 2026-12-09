#!/usr/bin/env python3
# 源码逐字取自来源文档，未作修改。
import argparse, json, os, hashlib, datetime, sys

VALID = {"passed","failed","blocked","skipped"}

def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(8192), b""):
            h.update(b)
    return h.hexdigest()

def collect_hashes(run_dir, ev_dir):
    base = os.path.join(run_dir, ev_dir)
    out = {}
    if not os.path.isdir(base):
        return out
    for root, _, files in os.walk(base):
        for fn in files:
            full = os.path.join(root, fn)
            rel = os.path.relpath(full, base)
            out[rel] = sha256_file(full)
    return out

def last_hash(records_path):
    if not os.path.exists(records_path) or os.path.getsize(records_path) == 0:
        return "GENESIS"
    with open(records_path, encoding="utf-8") as f:
        lines = [l for l in f if l.strip()]
    if not lines:
        return "GENESIS"
    return json.loads(lines[-1])["record_hash"]

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--case", required=True)
    ap.add_argument("--status", required=True, choices=VALID)
    ap.add_argument("--command", required=True)
    ap.add_argument("--exit-code", type=int, required=True)
    ap.add_argument("--duration", type=float, required=True)
    ap.add_argument("--evidence", default=None)
    ap.add_argument("--reason", default=None)
    ap.add_argument("--env", default=None, help="env fingerprint json string")
    a = ap.parse_args()

    run_dir = a.run if os.path.isdir(a.run) else os.path.join("runs", a.run)
    manifest = json.load(open(os.path.join(run_dir, "run_manifest.json"), encoding="utf-8"))
    plan = json.load(open(os.path.join(run_dir, "plan.json"), encoding="utf-8"))
    plan_ids = {c["case_id"] for c in plan["cases"]}

    if a.case not in plan_ids:
        sys.exit(f"拒绝：case {a.case} 不在 plan 中")
    if a.status in ("skipped","blocked") and not a.reason:
        sys.exit("拒绝：skipped/blocked 必须提供 reason")
    if a.status in ("passed","failed") and not a.evidence:
        sys.exit("拒绝：passed/failed 必须提供 evidence 目录")

    ev_hashes = collect_hashes(run_dir, a.evidence) if a.evidence else {}
    if a.status == "passed" and not ev_hashes:
        sys.exit("拒绝：passed 但证据目录为空")

    # 时长下限：passed 且 duration 过短（<0.05s）视为可疑
    if a.status == "passed" and a.duration < 0.05:
        sys.exit("拒绝：passed 但执行时长异常短，疑似未真实执行")

    records_path = os.path.join(run_dir, "execution_records.jsonl")
    prev = last_hash(records_path)
    now = datetime.datetime.now().isoformat()
    rec = {
        "case_id": a.case,
        "run_id": manifest["run_id"],
        "status": a.status,
        "command": a.command,
        "exit_code": a.exit_code,
        "duration_s": a.duration,
        "start_time": now,
        "end_time": now,
        "evidence_dir": a.evidence,
        "evidence_hashes": ev_hashes,
        "reason": a.reason,
        "env_fingerprint": json.loads(a.env) if a.env else None,
        "prev_hash": prev,
    }
    payload = json.dumps(rec, ensure_ascii=False, sort_keys=True)
    rec["record_hash"] = hashlib.sha256((prev + payload).encode()).hexdigest()
    with open(records_path, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    ck = os.path.join(run_dir, "checkpoint.json")
    data = json.load(open(ck, encoding="utf-8"))
    data["last_case"] = a.case
    if a.case not in data["done"]:
        data["done"].append(a.case)
    data["updated_at"] = now
    json.dump(data, open(ck, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"recorded {a.case} -> {a.status}")

if __name__ == "__main__":
    main()
