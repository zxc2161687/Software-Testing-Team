#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""V3.3 UI 自动化红线静态扫描器。

扫描指定的执行脚本 / 场景文件，检出任何「写接口调用」与「伪造操作的 evaluate」。
退出码：0=干净可跑；1=发现红线违规（禁止执行）；2=参数错误。

用法：
    python ui_only_guard.py <脚本或目录> [更多路径...]
    python ui_only_guard.py /path/to/runner.js /path/to/scenarios/
"""
import os, re, sys

# 写 HTTP 方法调用模式（JS / Python 常见写法）
WRITE_PATTERNS = [
    (r"\.request\.(post|put|delete|patch)\s*\(", "page.request.{m} 写接口"),
    (r"(fetch|axios|request)\s*\([^)]*method\s*:\s*['\"](POST|PUT|DELETE|PATCH)['\"]", "HTTP {m} 写请求"),
    (r"method\s*[:=]\s*['\"](POST|PUT|DELETE|PATCH)['\"]", "method={m} 写请求"),
    (r"(requests|urllib|httpx)\s*\.\s*(post|put|delete|patch)\s*\(", "{m} 写请求"),
    (r"(curl|Invoke-WebRequest)\b[^\n]*-X\s*(POST|PUT|DELETE|PATCH)\b", "curl -X {m}"),
    (r"\bapi\s*(POST|PUT|DELETE)\b", "标注为写接口 {m}"),
]
# 已知的写接口路径（即使没标 method 也告警）
WRITE_PATH = re.compile(r"/prod-api/[a-zA-Z0-9_/{}\-]+\b(?=[^\n]*(status|approve|reject|withdraw|void|submit|audit|changeStatus|import|generate|confirm|cancel))", re.I)
# evaluate 改 DOM/状态的伪造操作
EVAL_WRITE = re.compile(r"evaluate\s*\([^)]*(click\(\)|\.value\s*=|\.status\s*=|dispatchEvent|form\s*\.\s*submit)")

SCAN_EXT = {'.js', '.mjs', '.py', '.ts', '.json', '.csv'}
# 登录/认证相关的写请求不属于"用例操作"，合法（登录可走 API/验证码闭环/cookie 注入）
AUTH_OK = re.compile(r"(login|captcha|auth|getInfo|getRouters|token|qa_password|save-auth)", re.I)

# 已知纯认证辅助脚本（登录/验证码/角色查询），其写请求仅用于登录，不是用例操作，允许
AUTH_SCRIPTS = {'account_switcher.py', 'captcha_login_closedloop.js', 'arithmetic_captcha_login.js',
                'login.py', 'force_login.js', 'force_login2.js', 'get_login_captcha.js', 'grab_login_cap.js'}

# V2.4.0 新增：setup 前置层造数豁免。
# 依据 references/00-UI自动化红线.md 第3条：查询类用例允许在 setup 层调接口/fixture 造数，
# 接口仅用于准备数据不作断言。命中这些标记时写接口调用降级为 WARN（不阻断），但要求登记台账。
SEEDING_OK = re.compile(r"(data\.fixture|seed(ing|er)?\b|apiSeed|seeding_layer\s*[:=]\s*['\"]setup|@seeding|/setup/|fixture\s*造数|前置造数)", re.I)
SEEDING_FILES = re.compile(r"(fixtures?[/\\]|[/\\]fixtures?[/\\]|data\.fixture|[a-z_-]*fixture[a-z_-]*\.(js|py)$|seed(er|ing)?[^/\\]*\.(js|py)$|.*seed.*\.js$)", re.I)

def scan_file(path):
    issues = []
    if os.path.basename(path) in AUTH_SCRIPTS:
        return issues
    # setup 造数脚本/目录整体豁免（仍要求台账，见 WARN）
    if SEEDING_FILES.search(path.replace('\\', '/')):
        return [('SETUP', 'SETUP 造数脚本：写接口调用合法，但须登记造数台账并加前缀')]
    try:
        text = open(path, encoding='utf-8', errors='replace').read()
    except Exception as e:
        return [('READ_ERROR', str(e)[:100])]
    for lineno, line in enumerate(text.splitlines(), 1):
        stripped = line.strip()
        if stripped.startswith(('#', '//', '/*', '*')):
            continue
        # 登录/认证写请求放行（如 account_switcher.py 的 POST /login）
        if AUTH_OK.search(line):
            continue
        # V2.4.0：setup 前置层造数（查询类用例）放行，记 WARN 要求台账
        if SEEDING_OK.search(line):
            issues.append((f'{lineno}', 'SETUP 造数：写接口合法（须登记台账+前缀，断言只认 UI）'))
            continue
        for pat, desc in WRITE_PATTERNS:
            m = re.search(pat, line, re.I)
            if m:
                method = (m.group(1) or m.group(2) or 'WRITE').upper()
                issues.append((f'{lineno}', desc.format(m=method) + ': ' + stripped[:120]))
        if WRITE_PATH.search(line) and re.search(r"(POST|PUT|DELETE|request\.(post|put|delete)|method)", line, re.I):
            issues.append((f'{lineno}', '疑似写接口路径: ' + stripped[:120]))
        if EVAL_WRITE.search(line):
            issues.append((f'{lineno}', 'evaluate 伪造操作: ' + stripped[:120]))
    return issues

def main():
    paths = sys.argv[1:]
    if not paths:
        print('用法: python ui_only_guard.py <脚本或目录> [...]', file=sys.stderr)
        return 2
    files = []
    for p in paths:
        if os.path.isdir(p):
            for root, _, fs in os.walk(p):
                for f in fs:
                    if os.path.splitext(f)[1].lower() in SCAN_EXT:
                        files.append(os.path.join(root, f))
        elif os.path.isfile(p):
            files.append(p)
        else:
            print(f'[WARN] 不存在: {p}', file=sys.stderr)
    errors = 0
    warns = 0
    for f in files:
        issues = scan_file(f)
        if issues:
            print(f'\n[检查] {f}')
            for ln, desc in issues:
                if desc.startswith('SETUP'):
                    print(f'  L{ln} [WARN]: {desc}')
                    warns += 1
                else:
                    print(f'  L{ln} [ERROR]: {desc}')
                    errors += 1
    print(f'\n扫描 {len(files)} 个文件，发现 {errors} 处违规、{warns} 处 setup 造数提示。')
    if errors:
        print('结论：FAIL —— 存在用例步骤内的写接口调用/evaluate 伪造操作，禁止执行。')
        print('（注：查询类用例在 setup 前置层的接口/fixture 造数合法，须登记台账并加前缀，记为 WARN 不阻断）')
        return 1
    if warns:
        print('结论：PASS（含 setup 造数）—— 写接口仅出现在前置准备层，请确认已登记造数台账。')
    else:
        print('结论：PASS —— 未发现写接口调用，可用于 UI 自动化执行。')
    return 0

if __name__ == '__main__':
    sys.exit(main())
