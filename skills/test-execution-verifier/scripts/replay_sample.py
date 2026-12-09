#!/usr/bin/env python3
# 来源文档仅给出注释级描述：
#   从 passed 中随机抽样，输出重放命令到 replay_plan.json
#   包含 case_id、原始 command、env_fingerprint、证据路径、期望结果
# 以下为按该注释的最小实现。文档未定义抽样算法与"期望结果"的具体形式，
# 此处：随机抽样用 random.sample，期望结果取 passed；其余字段直接取自记录。
import argparse, json, os, random

def resolve_run_dir(run):
    return run if os.path.isdir(run) else os.path.join("runs", run)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--n", type=int, default=5)
    a = ap.parse_args()

    run_dir = resolve_run_dir(a.run)
    records_path = os.path.join(run_dir, "execution_records.jsonl")
    passed = []
    with open(records_path, encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            r = json.loads(line)
            if r["status"] == "passed":
                passed.append(r)

    n = min(a.n, len(passed))
    sample = random.sample(passed, n) if n > 0 else []
    replay_plan = [
        {
            "case_id": r["case_id"],
            "command": r["command"],
            "env_fingerprint": r.get("env_fingerprint"),
            "evidence_dir": r.get("evidence_dir"),
            "expected_result": "passed",
        }
        for r in sample
    ]
    out = os.path.join(run_dir, "replay_plan.json")
    json.dump(replay_plan, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"wrote {out} ({len(replay_plan)} cases)")

if __name__ == "__main__":
    main()
