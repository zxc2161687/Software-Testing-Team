#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""增删改(CRUD)校验器（V3.0.4 新增）：补上"新增/删除/编辑"三类未验证场景。

三类校验：
  create：操作前列表总数 N，操作后 N+1，且按名称/单号能在列表中定位到新记录（详情接口存在则一并取）；
  delete：操作前能定位目标记录，操作后该记录从列表消失；异常用例（预期被阻断）则记录应仍存在；
  update：操作前取详情字段旧值，操作后取详情字段新值，校验指定字段 = 期望值且旧值 != 新值。

用法（由验收契约驱动，也支持命令行直传）：
  # 操作前
  python3 crud_verifier.py snapshot --case TC-0343 --evidence <dir> --phase before --contract 验收契约.csv
  # 操作后 + 判定（退出码 0=通过 1=校验失败 2=数据不足）
  python3 crud_verifier.py snapshot --case TC-0343 --evidence <dir> --phase after  --contract 验收契约.csv
  python3 crud_verifier.py compare  --case TC-0343 --evidence <dir> --contract 验收契约.csv

验收契约 CSV 列（详见 references/crud-contract-guide.md）：
  用例编号,实体,校验类型,目标定位,期望字段,期望值,期望条数变化,备注

证据输出：crud_before.json / crud_after.json / crud_check.json（含原始响应）。
判定失败对 passed 一票否决——点到了按钮但数据没落库，不算通过。
"""
import argparse, csv, json, os, sys, urllib.request, urllib.error

BASE = os.environ.get('QA_BASE', 'http://example.test:8080')
PREFIX = os.environ.get('QA_API_PREFIX', '/prod-api')
TOKEN_FILE = os.environ.get('QA_TOKEN', '.qa_tmp/_credential.json')

# 实体 -> (列表接口, 详情接口模板或None, ID字段候选, 名称字段候选)
ENTITIES = {
    'supplier': ('/supply/supplier/list', '/supply/supplier/{id}', ['supplierId','id'], ['supplierName','name']),
    'client':   ('/customer/client/list', None, ['customerId','id'], ['customerName','name','companyName']),
    'contact':  ('/customer/contact/list', '/customer/contact/{id}', ['contactId','id'], ['contactName','name']),
    'contract': ('/customer/contract/list', '/customer/contract/{id}', ['contractId','id'], ['contractName','name']),
    'task':     ('/workspace/task/list', '/workspace/task/{id}', ['id','taskId'], ['taskName','name']),
    'project':  ('/project/management/list', '/project/management/{id}', ['id','projectId'], ['projectName','name']),
    'stock-in': ('/supply/inventory/stock-in/list', '/supply/inventory/stock-in/{id}', ['id','stockInId'], ['orderNo','code']),
    'stock-out':('/supply/inventory/stock-out/list', '/supply/inventory/stock-out/{id}', ['id','stockOutId'], ['orderNo','code']),
    'rfq':      ('/supply/rfq/list', '/supply/rfq/{id}', ['id','rfqId'], ['rfqNo','applicationNo','code']),
    'invoice':  ('/finance/invoice/list', '/finance/invoice/{id}', ['id','invoiceId'], ['applicationNo','invoiceTitle']),
}


def token():
    p = TOKEN_FILE if os.path.isabs(TOKEN_FILE) else os.path.join(os.getcwd(), TOKEN_FILE)
    if os.path.exists(p): return open(p).read().strip()
    for alt in ['.qa_tmp/_credential.json', os.path.expanduser('~/.qa_tmp/_credential.json')]:
        if os.path.exists(alt): return open(alt).read().strip()
    return None


def call(path):
    h = {}
    t = token()
    if t: h['Authorization'] = 'Bearer ' + t
    try:
        with urllib.request.urlopen(urllib.request.Request(BASE + PREFIX + path, headers=h), timeout=15) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        try: return json.loads(e.read().decode())
        except Exception: return {'code': e.code, 'msg': 'HTTP error'}
    except Exception as e:
        return {'code': -1, 'msg': str(e)[:120]}


def load_contract(csv_path, case):
    if not csv_path or not os.path.exists(csv_path): return None
    for r in csv.DictReader(open(csv_path, encoding='utf-8-sig')):
        if r.get('用例编号') == case: return r
    return None


def list_rows(entity):
    cfg = ENTITIES.get(entity)
    if not cfg: return [], 0, {}
    data = call(cfg[0] + '?pageNum=1&pageSize=100')
    rows = data.get('rows')
    total = data.get('total')
    if rows is None:
        d = data.get('data') or {}
        rows = d.get('rows') or []
        total = d.get('total', 0)
    return rows or [], (total if total is not None else len(rows or [])), cfg


def find_target(rows, cfg, locate):
    """按 名称/单号/ID 在列表中定位记录。"""
    _, _, idf, namef = cfg
    if not locate: return None
    for r in rows:
        vals = [str(r.get(k, '')) for k in namef + idf]
        if any(locate in v for v in vals if v): return r
    return None


def record_id(row, cfg):
    for f in cfg[2]:
        if row.get(f) is not None: return row[f]
    return row.get('id')


def take_snapshot(case, evidence, phase, entity, locate):
    rows, total, cfg = list_rows(entity)
    target = find_target(rows, cfg, locate)
    snap = {'case': case, 'phase': phase, 'entity': entity, 'locate': locate,
            'list_total': total, 'target': target, 'target_id': record_id(target, cfg) if target else None}
    if target and cfg[1]:
        det = call(cfg[1].replace('{id}', str(snap['target_id'])))
        snap['detail'] = det.get('data') or det
    with open(os.path.join(evidence, f'crud_{phase}.json'), 'w', encoding='utf-8') as f:
        json.dump(snap, f, ensure_ascii=False, indent=2, default=str)
    return snap


def compare(case, evidence, check_type, expect_field, expect_value, expect_delta, expect_exist):
    p = os.path.join(evidence, 'crud_before.json')
    q = os.path.join(evidence, 'crud_after.json')
    result = {'case': case, 'check_type': check_type, 'passed': False}
    if not os.path.exists(p) or not os.path.exists(q):
        result['reason'] = '缺少操作前/后快照，无法校验数据落库'
    else:
        b = json.load(open(p, encoding='utf-8')); a = json.load(open(q, encoding='utf-8'))
        result.update({'before_total': b.get('list_total'), 'after_total': a.get('list_total'),
                       'before_target': bool(b.get('target')), 'after_target': bool(a.get('target'))})
        tb, ta = bool(b.get('target')), bool(a.get('target'))
        delta = (a.get('list_total') or 0) - (b.get('list_total') or 0)
        if check_type == 'create':
            ok = (not tb) and ta and (expect_delta is None or delta >= expect_delta)
            result['reason'] = f'新增校验：前存在={tb}/后存在={ta}，条数变化={delta}（期望≥{expect_delta}）'
        elif check_type == 'delete':
            if expect_exist:  # 异常用例：预期删除被阻断，记录应仍存在
                # 契约矛盾检测：既要"仍存在"又期望条数-1，是填写错误，直接判失败暴露之
                if expect_delta is not None and expect_delta < 0:
                    ok = False
                    result['reason'] = f'契约矛盾：预期仍存在=是 但期望条数变化={expect_delta}（应为0）'
                else:
                    ok = tb and ta
                    result['reason'] = f'删除阻断校验：记录操作后仍存在={ta}（预期被阻断）'
            else:
                ok = tb and (not ta) and (expect_delta is None or delta <= expect_delta)
                result['reason'] = f'删除校验：前存在={tb}/后存在={ta}，条数变化={delta}（期望≤{expect_delta}）'
        elif check_type == 'update':
            bd = b.get('detail') if isinstance(b.get('detail'), dict) else {}
            ad = a.get('detail') if isinstance(a.get('detail'), dict) else {}
            old = bd.get(expect_field); new = ad.get(expect_field)
            ok = expect_field and (str(new) == str(expect_value)) and (str(old) != str(new))
            result.update({'field': expect_field, 'old_value': old, 'new_value': new})
            result['reason'] = f'编辑校验：字段{expect_field} 旧={old} 新={new} 期望={expect_value}'
        else:
            result['reason'] = f'未知校验类型：{check_type}'
        result['passed'] = bool(ok)
    with open(os.path.join(evidence, 'crud_check.json'), 'w', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2, default=str)
    print(json.dumps({'passed': result['passed'], 'reason': result['reason']}, ensure_ascii=False))
    if '缺少操作前/后快照' in result.get('reason', ''): return 2  # 数据不足
    return 0 if result['passed'] else 1


def main():
    ap = argparse.ArgumentParser(description='增删改(CRUD)数据落库校验器')
    sub = ap.add_subparsers(dest='cmd')
    for name in ['snapshot', 'compare']:
        p = sub.add_parser(name)
        p.add_argument('--case', required=True); p.add_argument('--evidence', required=True)
        p.add_argument('--contract', help='验收契约CSV路径')
        if name == 'snapshot':
            p.add_argument('--phase', required=True, choices=['before', 'after'])
            p.add_argument('--entity'); p.add_argument('--locate')
        else:
            p.add_argument('--check-type', choices=['create', 'delete', 'update'])
            p.add_argument('--expect-field'); p.add_argument('--expect-value')
            p.add_argument('--expect-delta', type=int); p.add_argument('--expect-exist', action='store_true')
    a = ap.parse_args()
    c = load_contract(getattr(a, 'contract', None), a.case) or {}
    os.makedirs(a.evidence, exist_ok=True)
    if a.cmd == 'snapshot':
        entity = a.entity or c.get('实体')
        locate = a.locate or c.get('目标定位')
        if not entity:
            print(json.dumps({'error': '缺少实体（命令行或契约中指定）'}, ensure_ascii=False)); return 2
        s = take_snapshot(a.case, a.evidence, a.phase, entity, locate)
        print(json.dumps({'case': a.case, 'phase': a.phase, 'entity': entity, 'list_total': s.get('list_total'),
                          'target_found': bool(s.get('target')), 'target_id': s.get('target_id')}, ensure_ascii=False))
        return 0
    if a.cmd == 'compare':
        ct = a.check_type or c.get('校验类型')
        ef = a.expect_field or c.get('期望字段')
        ev = a.expect_value or c.get('期望值')
        ed = a.expect_delta if a.expect_delta is not None else (int(c['期望条数变化']) if c.get('期望条数变化') else None)
        ee = a.expect_exist or str(c.get('预期仍存在', '')).lower() in ('1', 'true', '是', 'yes')
        if not ct:
            print(json.dumps({'error': '缺少校验类型'}, ensure_ascii=False)); return 2
        return compare(a.case, a.evidence, ct, ef, ev, ed, ee)
    ap.print_help(); return 2


if __name__ == '__main__':
    sys.exit(main())
