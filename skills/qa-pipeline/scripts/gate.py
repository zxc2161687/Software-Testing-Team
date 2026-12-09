#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""人工审核门禁（文件协议）。

门禁点：写一个 review-request.json，等待人工写入同名 review-decision.json 后放行。
- 配置 review_gates.<gate>=false → 自动放行（记录 decision=auto）
- =true → 阻塞等待人工决策：approve 继续 / reject 停止

供人工操作的命令：
  python gate.py pending  --run-dir <run>            列出待审核门禁
  python gate.py approve  --run-dir <run> --gate <name> --reviewer <name> [--comment ...]
  python gate.py reject   --run-dir <run> --gate <name> --reviewer <name> --comment <原因>

供编排器调用的函数：
  is_enabled(config, gate) / request_review(config, run_dir, gate, artifacts) -> decision dict
"""
import argparse, json, os, sys, time

GATE_NAMES = ["after_testpoint", "after_testcase", "after_execution"]
GATE_LABEL = {"after_testpoint": "测试点输出", "after_testcase": "测试用例设计", "after_execution": "测试用例执行"}


def _review_dir(config, run_dir):
    d = os.path.join(run_dir, config.get("review", {}).get("decision_dir", "reviews"))
    os.makedirs(d, exist_ok=True)
    return d


def is_enabled(config, gate):
    return bool(config.get("review_gates", {}).get(gate, False))


def request_review(config, run_dir, gate, artifacts):
    """返回 {'decision': 'auto'|'approve'|'reject', 'reviewer':..., 'comment':...}"""
    d = _review_dir(config, run_dir)
    req = os.path.join(d, gate + ".review-request.json")
    dec = os.path.join(d, gate + ".review-decision.json")

    if not is_enabled(config, gate):
        result = {"decision": "auto", "reviewer": "system", "comment": "审核门禁未开启，自动放行",
                  "gate": gate, "time": time.strftime("%Y-%m-%d %H:%M:%S")}
        json.dump(result, open(dec, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
        print(f"[GATE {gate}] 未开启 → 自动放行")
        return result

    payload = {"gate": gate, "label": GATE_LABEL.get(gate, gate),
               "requested_at": time.strftime("%Y-%m-%d %H:%M:%S"), "artifacts": artifacts}
    json.dump(payload, open(req, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"[GATE {gate}] 已开启 → 等待人工审核：{req}")

    rv = config.get("review", {})
    timeout = rv.get("timeout_seconds", 600)
    interval = rv.get("poll_interval_ms", 500) / 1000.0
    start = time.time()
    while not os.path.exists(dec):
        if time.time() - start > timeout:
            result = {"decision": "reject", "reviewer": "system", "comment": "审核超时，自动按拒绝处理",
                      "gate": gate, "time": time.strftime("%Y-%m-%d %H:%M:%S")}
            json.dump(result, open(dec, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
            print(f"[GATE {gate}] 审核超时 → 拒绝")
            return result
        time.sleep(interval)
    result = json.load(open(dec, encoding="utf-8"))
    print(f"[GATE {gate}] 人工决策：{result.get('decision')}（{result.get('reviewer')}）")
    return result


def main():
    ap = argparse.ArgumentParser(description="人工审核门禁")
    ap.add_argument("action", choices=["pending", "approve", "reject"])
    ap.add_argument("--run-dir", required=True)
    ap.add_argument("--gate", choices=GATE_NAMES)
    ap.add_argument("--reviewer", default="human")
    ap.add_argument("--comment", default="")
    a = ap.parse_args()
    d = os.path.join(a.run_dir, "reviews")
    os.makedirs(d, exist_ok=True)

    if a.action == "pending":
        reqs = [f for f in os.listdir(d) if f.endswith(".review-request.json")]
        for f in sorted(reqs):
            gate = f.replace(".review-request.json", "")
            dec = os.path.join(d, gate + ".review-decision.json")
            status = "已决策" if os.path.exists(dec) else "待审核"
            req = json.load(open(os.path.join(d, f), encoding="utf-8"))
            print(f"[{status}] {gate} - {req.get('label','')} | 产物 {len(req.get('artifacts',[]))} 个")
        if not reqs:
            print("无审核请求")
        return 0

    if not a.gate:
        print("approve/reject 需要 --gate", file=sys.stderr); return 2
    dec = os.path.join(d, a.gate + ".review-decision.json")
    result = {"decision": a.action, "reviewer": a.reviewer, "comment": a.comment,
              "gate": a.gate, "time": time.strftime("%Y-%m-%d %H:%M:%S")}
    json.dump(result, open(dec, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"已写入决策：{dec} → {a.action}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
