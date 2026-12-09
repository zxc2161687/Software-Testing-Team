#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""混合执行器桥接：selector 驱动主流程 + Midscene 视觉复核（可选）。

契约：
  - 输入: case = plan 中的一条用例 dict
          context = { base_url, page, assertion, review_mode, midscene_module_path, ... }
  - 输出: { status, actual, evidence: [path], error, timings, review }
  - 约束: actual 必须来自真实观察；视觉复核失败时给出明确原因供回传定位

实现委托给同目录的 hybrid-executor.mjs（Node + Playwright + 可选 @midscene/web）。
若 Node 或依赖不可用，显式报错，绝不静默伪造结果。

调用顺序（与 hybrid-executor.mjs 一致）：
  selector 步骤 -> 提交主结果 -> aiAssert 复核 -> 合并 -> 回传
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.join(HERE, "hybrid-executor.mjs")

VALID_STATUS = {"passed", "failed", "review_failed", "blocked", "not_run"}


def execute_case(case: dict, context: dict) -> dict:
    """Run one case through the hybrid executor and return a smoke-test-runner record."""
    base_url = context.get("base_url") or context.get("page")
    page = context.get("page") or base_url
    assertion = context.get("assertion") or case.get("视觉断言") or case.get("assertion")
    review_mode = context.get("review_mode", "sync")

    if not page:
        return {"status": "blocked", "actual": "", "evidence": [],
                "reason": "缺少被测页面地址（context.page / context.base_url）"}

    with tempfile.TemporaryDirectory(prefix="hybrid-") as out:
        cmd = [context.get("node_bin", "node"), BRIDGE, "execute",
               "--case", case.get("case", "TC-UNKNOWN"),
               "--page", page, "--out", out, "--review-mode", review_mode]
        if assertion:
            cmd += ["--assert", assertion]

        env = os.environ.copy()
        if context.get("midscene_module_path"):
            env["MIDSCENE_MODULE_PATH"] = context["midscene_module_path"]

        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, env=env,
                                  timeout=context.get("timeout", 300))
        except FileNotFoundError:
            return {"status": "blocked", "actual": "", "evidence": [],
                    "reason": "未找到 Node.js，混合执行器不可用"}
        except subprocess.TimeoutExpired:
            return {"status": "failed", "actual": "混合执行器超时", "evidence": [],
                    "reason": f"timeout > {context.get('timeout', 300)}s"}

        final_path = os.path.join(out, "final-result.json")
        if not os.path.exists(final_path):
            return {"status": "failed", "actual": "未产出 final-result.json", "evidence": [],
                    "reason": (proc.stderr or proc.stdout or "")[-500:]}

        with open(final_path, "r", encoding="utf-8") as f:
            final = json.load(f)

    verdict = final.get("finalVerdict", "failed")
    if verdict not in VALID_STATUS:
        verdict = "failed"

    return {
        "status": verdict,
        "actual": final.get("reason", ""),
        "evidence": [final["evidence"]] if final.get("evidence") else [],
        "error": None if verdict in ("passed", "review_failed") else final.get("reason"),
        "timings": {"main_ms": final.get("mainMs"), "review_ms": final.get("reviewMs")},
        "review": {"verdict": final.get("reviewVerdict"), "reason": final.get("reason", "")},
        "stdout": (proc.stdout or "")[-1000:],
    }


if __name__ == "__main__":
    print("Hybrid executor bridge. Use execute_case(case, context) from an orchestrator.")
    print(f"Bridge script: {BRIDGE}")
