#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""多账号切换与角色唯一性校验（V3 新增）。
   用法：
     python3 account_switcher.py --check              # 检查各账号角色组合是否唯一（权限测试前置门禁）
     python3 account_switcher.py --login <账号> <密码> # API 登录取 token（验证码按闭环约定处理）
     python3 account_switcher.py --cookie-js <TOKEN>  # 输出 CDP Cookie 注入 JS 片段
   关键：本类系统（若依框架）登录态 token 存于浏览器 Cookie(Admin-Token)，非 localStorage。
"""
import argparse, json, urllib.request, urllib.error, urllib.parse, os, base64

BASE = os.environ.get('QA_BASE', 'http://example.test:8080')
PREFIX = os.environ.get('QA_API_PREFIX', '/prod-api')
TMP = os.environ.get('QA_TMP', os.path.join(os.getcwd(), '.qa_tmp'))


def get(path, token=None):
    h = {'Authorization': 'Bearer ' + token} if token else {}
    with urllib.request.urlopen(urllib.request.Request(BASE + path, headers=h), timeout=15) as r:
        return json.loads(r.read().decode())


def post(path, body, token=None):
    h = {'Content-Type': 'application/json'}
    if token:
        h['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(BASE + path, data=json.dumps(body, ensure_ascii=False).encode(), headers=h, method='POST')
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode())


def check_roles():
    """校验账号角色绑定唯一性。若多数账号角色组合相同 → 权限类用例结论无效。"""
    tok_path = os.path.join(TMP, '_credential.json')
    admin_tok = open(tok_path).read().strip() if os.path.exists(tok_path) else None
    if not admin_tok:
        print('需要 demo_user token：请先运行验证码闭环登录，或把 token 写入 ' + tok_path)
        return
    users = get(PREFIX + '/system/user/list?pageNum=1&pageSize=100', admin_tok)
    combos = {}
    for u in users.get('rows') or []:
        ar = get(PREFIX + f"/system/user/authRole/{u['userId']}", admin_tok)
        # 注意：若依 authRole 响应键是 roles，不是 data
        roles = tuple(sorted(x['roleName'] for x in (ar.get('roles') or [])))
        combos.setdefault(roles, []).append(u['userName'])
    print(f'账号数: {sum(len(v) for v in combos.values())} | 不同角色组合: {len(combos)}')
    for combo, accts in combos.items():
        print(f'  [{len(accts)}账号] {combo}')
        print(f'    {accts}')
    if len(combos) <= 2 and max(len(v) for v in combos.values()) > 10:
        print('\n[警告] 角色组合高度重复：权限类用例（菜单隐藏/越权拦截/数据范围）无法真实验证，')
        print('       请按角色矩阵重建单角色账号后重跑。在此之前相关 passed 只能视为"页面可达+存证"。')
    else:
        print('\n[通过] 角色组合已分化，可进行多账号权限验证。')


def login(account, password):
    """API 登录取 token。验证码：脚本侧走识别→填入→提交→验证闭环，最多3次。"""
    cap = get(PREFIX + '/captchaImage')
    uuid = cap['uuid']
    img = cap['img'].split(',', 1)[1] if ',' in cap['img'] else cap['img']
    os.makedirs(TMP, exist_ok=True)
    cap_path = os.path.join(TMP, '_switch_captcha.png')
    open(cap_path, 'wb').write(base64.b64decode(img))
    print(f'验证码已保存: {cap_path} | uuid: {uuid}')
    print('按约定：脚本侧识别答案并填入提交验证，连续3次因验证码失败才转人工。')
    for n in range(1, 4):
        answer = input(f'第{n}/3次 验证码答案（脚本侧OCR/视觉识别结果）: ').strip()
        res = post(PREFIX + '/login', {'username': account, 'password': password,
                                       'code': answer, 'uuid': uuid, 'forceLogin': False})
        if res.get('code') == 200 and res.get('token'):
            out = os.path.join(TMP, f'_token_{account}.txt')
            open(out, 'w').write(res['token'])
            print(f'登录成功，token 已保存: {out}')
            return res['token']
        print(f'  失败 code={res.get("code")} msg={res.get("msg")}')
        # 刷新验证码（换 uuid）
        cap = get(PREFIX + '/captchaImage')
        uuid = cap['uuid']
        img = cap['img'].split(',', 1)[1] if ',' in cap['img'] else cap['img']
        open(cap_path, 'wb').write(base64.b64decode(img))
    print('连续3次失败，按约定转人工接入。')
    return None


def cookie_js(token):
    host = urllib.parse.urlparse(BASE).netloc.split(':')[0]
    return f"""// 在 playwright/CDP 中切换账号（token 存 Cookie，非 localStorage）
await context.clearCookies();
await context.addCookies([{{name:'Admin-Token', value:'{token}', domain:'{host}', path:'/'}}]);
await page.goto('{BASE}/workspace/index', {{waitUntil:'domcontentloaded'}});
// 校验：应停留在 workspace，不再跳 /login"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--check', action='store_true', help='检查账号角色绑定是否唯一')
    ap.add_argument('--login', nargs=2, metavar=('ACCOUNT', 'PASSWORD'), help='登录取token')
    ap.add_argument('--cookie-js', metavar='TOKEN', help='输出Cookie注入JS片段')
    a = ap.parse_args()
    if a.check:
        check_roles()
    elif a.login:
        login(*a.login)
    elif a.cookie_js:
        print(cookie_js(a.cookie_js))
    else:
        ap.print_help()


if __name__ == '__main__':
    main()
