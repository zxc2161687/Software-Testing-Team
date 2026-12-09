#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""V3.3：从 execution_records.jsonl 导出「无法执行用例清单.csv」。

用例状态为 blocked / skipped 的，全部导出，供人工接手。
字段：用例编号、标题、所属模块、优先级、状态、无法执行原因、建议人工操作步骤、证据路径。

用法：
    python list_unexecutable.py --run <RUN_DIR> [--cases <测试用例.csv>] [--out <输出.csv>]
"""
import argparse, csv, io, json, os, sys
from collections import Counter

def load_cases(path):
    if not path or not os.path.exists(path):
        return {}
    out = {}
    with io.open(path, encoding='utf-8-sig', newline='') as f:
        for r in csv.DictReader(f):
            out[r.get('用例编号', '')] = r
    return out

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--run', required=True, help='run 目录（含 execution_records.jsonl）')
    ap.add_argument('--cases', help='测试用例 CSV（可选，补充标题/模块/优先级）')
    ap.add_argument('--out', help='输出 CSV 路径（默认 <run>/无法执行用例清单.csv）')
    a = ap.parse_args()

    recs = []
    with io.open(os.path.join(a.run, 'execution_records.jsonl'), encoding='utf-8') as f:
        for line in f:
            if line.strip():
                recs.append(json.loads(line))
    # 每个 case 取最后一条
    latest = {}
    for r in recs:
        latest[r['case_id']] = r
    cases = load_cases(a.cases)
    targets = [r for r in latest.values() if r.get('status') in ('blocked', 'skipped')]
    targets.sort(key=lambda r: r['case_id'])

    FIELDS = ['用例编号', '用例标题', '所属模块', '优先级', '状态', '无法执行原因', '建议人工操作步骤', '证据路径']
    out_path = a.out or os.path.join(a.run, '无法执行用例清单.csv')
    with io.open(out_path, 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.DictWriter(f, fieldnames=FIELDS, quoting=csv.QUOTE_ALL)
        w.writeheader()
        for r in targets:
            cid = r['case_id']
            c = cases.get(cid, {})
            reason = r.get('reason') or ''
            # 建议人工步骤：blocked/skipped 默认从用例操作步骤取，便于人工接手
            steps = c.get('操作步骤', '')
            advice = steps if steps else '按用例标题在页面上手工执行，并记录页面可见结果。'
            w.writerow({
                '用例编号': cid,
                '用例标题': c.get('用例标题', ''),
                '所属模块': c.get('所属模块', ''),
                '优先级': c.get('优先级', ''),
                '状态': '阻塞' if r.get('status') == 'blocked' else '跳过',
                '无法执行原因': reason,
                '建议人工操作步骤': advice,
                '证据路径': r.get('evidence_dir') or '',
            })
    print(f'导出 {len(targets)} 条无法执行用例 -> {out_path}')
    print('状态分布:', dict(Counter(r.get('status') for r in targets)))
    return 0

if __name__ == '__main__':
    sys.exit(main())
