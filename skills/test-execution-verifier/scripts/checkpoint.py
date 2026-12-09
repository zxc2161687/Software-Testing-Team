#!/usr/bin/env python3
# 来源文档仅给出注释级描述：
#   --run <id>           显示 total/done/pending/last_case
#   --run <id> --resume  输出未完成 case_id 列表，供 Agent 续跑
# 以下为按该注释的最小实现。文档未定义输出格式，故采用可读文本；
# checkpoint.json 的写入由 record_case.py 完成（来源文档源码如此），本脚本不改写文件。
import argparse, json, os, sys

def resolve_run_dir(run):
    return run if os.path.isdir(run) else os.path.join("runs", run)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--resume", action="store_true")
    a = ap.parse_args()

    run_dir = resolve_run_dir(a.run)
    plan = json.load(open(os.path.join(run_dir, "plan.json"), encoding="utf-8"))
    ck = json.load(open(os.path.join(run_dir, "checkpoint.json"), encoding="utf-8"))

    all_ids = [c["case_id"] for c in plan["cases"]]
    done = ck.get("done") or []
    pending = [cid for cid in all_ids if cid not in done]

    if a.resume:
        for cid in pending:
            print(cid)
        return

    print(f"total: {len(all_ids)}")
    print(f"done: {len(done)}")
    print(f"pending: {len(pending)}")
    print(f"last_case: {ck.get('last_case')}")

if __name__ == "__main__":
    main()
