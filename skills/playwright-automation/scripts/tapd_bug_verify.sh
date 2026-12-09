#!/usr/bin/env bash
# TAPD BUG 批量验证一键命令（V1.9）
# 用法:
#   ./scripts/tapd_bug_verify.sh \
#     --url http://example.test:8080/ --user demo_user \
#     --cases scenarios/tapd-bug-cases.json --out ./verify-out
# 流程：启动执行器 → 在提示处读取 verify-out/captcha.png 的算术题 → 把答案写入 verify-out/answer.txt
set -e
SKILL_DIR="$(cd "$(dirname "$0")/.." && pwd)"
URL="http://example.test:8080/"
USER="${QA_USER:-demo_user}"
CASES="$SKILL_DIR/scenarios/tapd-bug-cases.json"
OUT="./tapd-bug-out"
ANSWER=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --url) URL="$2"; shift 2;;
    --user) USER="$2"; shift 2;;
    --cases) CASES="$2"; shift 2;;
    --out) OUT="$2"; shift 2;;
    --answer-file) ANSWER="$2"; shift 2;;
    *) shift;;
  esac
done
mkdir -p "$OUT"
[[ -n "$ANSWER" ]] || ANSWER="$OUT/answer.txt"
echo "[1/2] 启动执行器（一次登录）… 验证码图片: $OUT/captcha.png"
echo "      识别算术题后执行: echo '<答案>' > $ANSWER"
node "$SKILL_DIR/scripts/tapd_bug_verify.js" \
  --url "$URL" --user "$USER" --cases "$CASES" \
  --answer-file "$ANSWER" --out "$OUT"
echo "[2/2] 完成。结果: $OUT/results.json"
