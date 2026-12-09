#!/usr/bin/env python3
# 源码逐字取自来源文档，未作修改。
import argparse, json, hashlib, os, uuid, datetime, shutil, sys

def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(8192), b""):
            h.update(b)
    return h.hexdigest()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--plan", required=True)
    ap.add_argument("--profile", default="P1", choices=["P0","P1","P2","P3"])
    ap.add_argument("--out", default="runs")
    ap.add_argument("--run-id", default=None)
    a = ap.parse_args()

    plan = json.load(open(a.plan, encoding="utf-8"))
    if "cases" not in plan or not plan["cases"]:
        sys.exit("plan 必须包含非空 cases 数组")
    ids = [c["case_id"] for c in plan["cases"]]
    if len(ids) != len(set(ids)):
        sys.exit("plan 中 case_id 重复")

    run_id = a.run_id or f"{datetime.datetime.now():%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:6]}"
    run_dir = os.path.join(a.out, run_id)
    os.makedirs(os.path.join(run_dir, "evidence"), exist_ok=True)

    plan_snapshot = os.path.join(run_dir, "plan.json")
    shutil.copyfile(a.plan, plan_snapshot)
    plan_hash = sha256_file(plan_snapshot)

    manifest = {
        "run_id": run_id,
        "profile": a.profile,
        "plan_hash": plan_hash,
        "created_at": datetime.datetime.now().isoformat(),
        "total_cases": len(ids),
        "sealed_at": None,
        "tool": "test-execution-verifier/1.0",
    }
    json.dump(manifest, open(os.path.join(run_dir, "run_manifest.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)
    open(os.path.join(run_dir, "execution_records.jsonl"), "w").close()
    json.dump({"last_case": None, "done": [], "updated_at": None},
              open(os.path.join(run_dir, "checkpoint.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)
    print(run_id)

if __name__ == "__main__":
    main()
