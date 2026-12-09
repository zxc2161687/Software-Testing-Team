#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""状态流转校验器（V3.0.3 新增）：提交/取消/审核/过账类用例的必选证据。

用法：
  # 操作前取快照
  python3 state_verifier.py snapshot --case TC-0042 --evidence <run>/evidence/TC-0042 --phase before [--entity task --key 17]
  # 操作后取快照并对比
  python3 state_verifier.py snapshot --case TC-0042 --evidence <run>/evidence/TC-0042 --phase after  [--entity task --key 17]
  python3 state_verifier.py compare  --case TC-0042 --evidence <run>/evidence/TC-0042 \
      --expect-status "进行中" --expect-log-action "取消"

输出：
  state_before.json / state_after.json / state_check.json（写入案例证据目录）
  compare 返回码：0=状态与日志校验通过；1=校验失败；2=参数/数据不足（执行器应据此标 blocked）。

设计原则（对应 TC-0042 假通过根因）：
  - 没有实体 key（无法定位测试对象）→ 判定失败，绝不凭"点到文字"推断通过；
  - 操作后状态无变化且日志无新增 → 判定失败（未产生业务影响）；
  - 全程记录原始响应，供人工复核。
"""
import argparse, json, os, re, sys, urllib.request, urllib.error

BASE = os.environ.get('QA_BASE', 'http://example.test:8080')
PREFIX = os.environ.get('QA_API_PREFIX', '/prod-api')
TOKEN_FILE = os.environ.get('QA_TOKEN', '')

# 实体 -> (列表接口, 详情接口模板, id字段候选, 日志接口模板, 状态字段)
ENTITIES = {
    'task':      ('/workspace/task/list', '/workspace/task/{id}', ['id','taskId'], '/workspace/task/log/list/{id}', 'status'),
    'approval':  ('/workspace/approval/list', '/workspace/approval/{id}', ['id','approvalId'], None, 'status'),
    'stock-in':  ('/supply/inventory/stock-in/list', '/supply/inventory/stock-in/{id}', ['id','stockInId'], None, 'status'),
    'stock-out': ('/supply/inventory/stock-out/list', '/supply/inventory/stock-out/{id}', ['id','stockOutId'], None, 'status'),
    'transfer':  ('/supply/inventory/stock-transfer/list', '/supply/inventory/stock-transfer/{id}', ['id','transferId'], None, 'status'),
    'check':     ('/supply/inventory/stock-check/list', '/supply/inventory/stock-check/{id}', ['id','checkId'], None, 'status'),
    'rework':    ('/supply/inventory/material-rework/list', '/supply/inventory/material-rework/{id}', ['id','reworkId'], None, 'status'),
    'rfq':       ('/supply/rfq/list', '/supply/rfq/{id}', ['id','rfqId'], None, 'status'),
    'purchase':  ('/supply/purchase/request/list', '/supply/purchase/request/{id}', ['id','prId'], None, 'status'),
    'invoice':   ('/finance/invoice/list', '/finance/invoice/{id}', ['id','invoiceId'], None, 'status'),
    'project':   ('/project/management/list', '/project/management/{id}', ['id','projectId'], None, 'status'),
}

# 模块关键词 -> 实体（最长优先）
MODULE_MAP = {
    '任务中心':'task','我的审批':'approval','审批':'approval',
    '入库':'stock-in','出库':'stock-out','调拨':'transfer','盘点':'check','改料':'rework',
    '询价':'rfq','采购':'purchase','发票':'invoice','项目':'project',
}

def token():
    if TOKEN_FILE and os.path.exists(TOKEN_FILE):
        return open(TOKEN_FILE).read().strip()
    for p in ['.qa_tmp/_credential.json', os.path.expanduser('~/.qa_tmp/_credential.json')]:
        if os.path.exists(p): return open(p).read().strip()
    return None

def call(path):
    h = {}
    t = token()
    if t: h['Authorization'] = 'Bearer ' + t
    req = urllib.request.Request(BASE + PREFIX + path, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        try: return json.loads(e.read().decode())
        except Exception: return {'code': e.code, 'msg': 'HTTP error'}
    except Exception as e:
        return {'code': -1, 'msg': str(e)[:120]}

def detect_entity(module, text):
    for k in sorted(MODULE_MAP, key=len, reverse=True):
        if k in module or k in text: return MODULE_MAP[k]
    return None

def extract_key(text, entity):
    """从文本提取实体ID（RFQ-2026-0003 这类单号先查列表匹配；纯数字当ID）。"""
    # 单号模式
    m = re.search(r'\b(RFQ|PR|PO|RK|CK|DB|GL|PD|HT|FP)[-—]?\d[\d\-]{2,20}', text)
    no = m.group(0) if m else None
    # 纯数字ID（优先长数字）
    ids = re.findall(r'(?<!\d)(\d{1,6})(?!\d)', text)
    return {'orderNo': no, 'idCandidates': ids}

def resolve_id(entity, hint):
    """根据单号/ID候选定位真实记录ID，返回 (id, 记录摘要)。"""
    cfg = ENTITIES.get(entity)
    if not cfg: return None, None
    lst_path, _, id_fields, _, status_field = cfg
    data = call(lst_path + '?pageNum=1&pageSize=100')
    rows = data.get('rows') or (data.get('data') or {}).get('rows') or []
    no = hint.get('orderNo')
    if no:
        for r in rows:
            for k, v in r.items():
                if isinstance(v, str) and no in v:
                    return pick_id(r, id_fields), r
    # 数字候选：按ID字段精确匹配
    for cand in hint.get('idCandidates', []):
        for r in rows:
            for f in id_fields:
                if str(r.get(f)) == cand:
                    return pick_id(r, id_fields), r
    return None, None

def pick_id(row, id_fields):
    for f in id_fields:
        if row.get(f) is not None: return row[f]
    return row.get('id')

def take_snapshot(entity, eid):
    cfg = ENTITIES.get(entity)
    if not cfg or not eid: return None
    _, detail_tpl, _, log_tpl, status_field = cfg
    det = call(detail_tpl.replace('{id}', str(eid)))
    d = det.get('data') or det
    snap = {
        'entity': entity, 'id': eid,
        'status': d.get(status_field) if isinstance(d, dict) else None,
        'statusName': d.get('statusName') or d.get('statusLabel') if isinstance(d, dict) else None,
        'raw': det,
    }
    if log_tpl:
        lg = call(log_tpl.replace('{id}', str(eid)))
        ld = lg.get('data') or lg.get('rows') or []
        if isinstance(ld, dict): ld = ld.get('rows') or []
        snap['logs'] = ld
        snap['log_count'] = len(ld)
    else:
        snap['logs'] = []; snap['log_count'] = 0
    return snap

def snapshot(args):
    os.makedirs(args.evidence, exist_ok=True)
    hint = {'orderNo': args.order_no, 'idCandidates': ([args.key] if args.key else [])}
    entity = args.entity
    eid = args.key
    if not entity:
        print(json.dumps({'error':'缺少 --entity'}, ensure_ascii=False)); return 2
    if not eid:
        eid, rec = resolve_id(entity, hint)
    snap = take_snapshot(entity, eid)
    out = {'case': args.case, 'phase': args.phase, 'snapshot': snap}
    with open(os.path.join(args.evidence, f'state_{args.phase}.json'), 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print(json.dumps({'case':args.case,'phase':args.phase,'entity':entity,'id':eid,
                      'status':snap.get('status') if snap else None,'log_count':snap.get('log_count') if snap else 0}, ensure_ascii=False))
    return 0 if snap else 2

def compare(args):
    p = os.path.join(args.evidence, 'state_before.json')
    q = os.path.join(args.evidence, 'state_after.json')
    if not os.path.exists(p) or not os.path.exists(q):
        reason = '缺少操作前/后的状态快照，无法校验状态流转'
        json.dump({'case':args.case,'passed':False,'reason':reason},
                  open(os.path.join(args.evidence,'state_check.json'),'w',encoding='utf-8'),ensure_ascii=False,indent=2)
        print(json.dumps({'passed':False,'reason':reason},ensure_ascii=False)); return 2
    b = json.load(open(p,encoding='utf-8'))['snapshot']
    a = json.load(open(q,encoding='utf-8'))['snapshot']
    if not b or not a or not b.get('id'):
        reason = '未能定位测试实体（无ID），状态流转无法验证'
        json.dump({'case':args.case,'passed':False,'reason':reason,'before':b,'after':a},
                  open(os.path.join(args.evidence,'state_check.json'),'w',encoding='utf-8'),ensure_ascii=False,indent=2)
        print(json.dumps({'passed':False,'reason':reason},ensure_ascii=False)); return 2
    status_changed = b.get('status') != a.get('status')
    logs_added = a.get('log_count',0) - b.get('log_count',0)
    expect_ok = True
    expect_msgs=[]
    if args.expect_status:
        expect_ok = expect_ok and (args.expect_status in str(a.get('status')) or args.expect_status in str(a.get('statusName')))
        expect_msgs.append(f"期望状态{args.expect_status} 实际{a.get('status')}/{a.get('statusName')}")
    if args.expect_log_action:
        acts = ' '.join(str(x.get('action','')) for x in a.get('logs',[]))
        hit = args.expect_log_action in acts
        expect_ok = expect_ok and hit
        expect_msgs.append(f"期望日志动作{args.expect_log_action} 命中={hit}")
    # 判定：状态或日志须有可观测变化，且期望满足
    passed = expect_ok and (status_changed or logs_added>0)
    reason = ('状态/日志校验通过' if passed else
              f"状态变化={status_changed}({b.get('status')}→{a.get('status')})，日志新增={logs_added}；"+'；'.join(expect_msgs))
    result = {'case':args.case,'passed':passed,'reason':reason,
              'status_before':b.get('status'),'status_after':a.get('status'),
              'status_changed':status_changed,'log_before':b.get('log_count'),'log_after':a.get('log_count'),
              'logs_added':logs_added,'expect_msgs':expect_msgs,
              'logs_after':a.get('logs',[])}
    json.dump(result,open(os.path.join(args.evidence,'state_check.json'),'w',encoding='utf-8'),ensure_ascii=False,indent=2)
    print(json.dumps({'passed':passed,'reason':reason},ensure_ascii=False))
    return 0 if passed else 1

def main():
    ap=argparse.ArgumentParser(description='状态流转校验器')
    sub=ap.add_subparsers(dest='cmd')
    for name in ['snapshot','compare']:
        p=sub.add_parser(name)
        p.add_argument('--case',required=True);p.add_argument('--evidence',required=True)
        if name=='snapshot':
            p.add_argument('--phase',required=True,choices=['before','after'])
            p.add_argument('--entity',help='实体类型(task/rfq/stock-in/...)')
            p.add_argument('--key',help='实体ID')
            p.add_argument('--order-no',help='单号如 RFQ-2026-0003')
        else:
            p.add_argument('--expect-status',help='期望操作后状态')
            p.add_argument('--expect-log-action',help='期望日志动作关键词')
    a=ap.parse_args()
    if a.cmd=='snapshot': return snapshot(a)
    if a.cmd=='compare': return compare(a)
    ap.print_help();return 2

if __name__=='__main__':
    sys.exit(main())
