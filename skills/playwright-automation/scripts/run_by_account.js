#!/usr/bin/env node
// 多账号分组执行编排器（V3.0.5 配套）：按账号注入 Cookie 后执行该组用例。
// 用法：
//   NODE_PATH=<playwright-core目录> node run_by_account.js <账号> <用例JSON> <run-evidence目录> <start> <end>
// 前置：.qa_tmp/_token_<账号>.txt 已存在（每个账号登录一次导出）。
// 机制：context.clearCookies() + addCookies(Admin-Token=token) → reload → 校验登录人 → 调用同目录 robust_case_runner。
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ACCOUNT = process.argv[2];
const CASES = process.argv[3];
const OUT = process.argv[4];
const START = process.argv[5] || '0';
const END = process.argv[6] || '9999';
const BASE = process.env.QA_BASE || 'http://example.test:8080';
const CDP = process.env.QA_CDP || 'http://localhost:9222';
const PROJECT = process.env.QA_PROJECT || process.cwd();
const TOKEN_FILE = path.join(PROJECT, '.qa_tmp', `_token_${ACCOUNT}.txt`);

(async () => {
  if (!fs.existsSync(TOKEN_FILE)) {
    console.error(`缺少 token：${TOKEN_FILE}（请先登录该账号）`);
    process.exit(2);
  }
  const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  const b = await chromium.connectOverCDP(CDP);
  const ctx = b.contexts()[0];
  const p = ctx.pages()[0] || await ctx.newPage();

  // 1) 注入该账号 Cookie（本系统 token 存 Cookie，非 localStorage）
  await ctx.clearCookies();
  await ctx.addCookies([{ name: 'Admin-Token', value: token, domain: 'example.test', path: '/' }]);
  // 注意：不同角色的首页路由不同（admin=/workspace/index，design_mgr=/workspace），
  // 统一用 /workspace 让路由守卫跳到该账号实际首页；等待自然跳转后再校验。
  await p.goto(BASE + '/workspace', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  await p.waitForTimeout(3000); // 等待路由守卫跳转完成（不同角色跳转目标不同，过渡态会误判404）

  // 2) 从 JWT payload 解析登录账号并校验
  const actual = await p.evaluate(() => {
    const cks = document.cookie.split(';').map(x => x.trim());
    const tk = cks.find(x => /^Admin-Token=/.test(x));
    if (!tk) return null;
    const payload = tk.split('=')[1].split('.')[1];
    if (!payload) return null;
    try {
      const d = JSON.parse(decodeURIComponent(Array.from(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))
        .map(ch => '%' + ('0' + ch.charCodeAt(0).toString(16)).slice(-2)).join('')));
      return d.user_name || d.userName || d.sub || d.username || null;
    } catch (_) { return null; }
  });
  console.log(`[账号切换] 目标=${ACCOUNT} 实际=${actual}`);
  if (actual && actual.toLowerCase() !== ACCOUNT.toLowerCase()) {
    console.error(`登录人校验失败：期望 ${ACCOUNT} 实际 ${actual}`);
    process.exit(3);
  }
  if (p.url().includes('/login')) {
    console.error('注入后仍在登录页，token 可能已失效');
    process.exit(4);
  }

  // 3) 用 Python+token 查询该账号真实路由（页面内 fetch 鉴权不可靠，实测返回0路由）
  let homeRoute = '/workspace';
  try {
    const py = `
import json,urllib.request,os
tok=open(os.environ['QA_TOK'],encoding='utf-8').read().strip()
H={'Authorization':'Bearer '+tok}
d=json.loads(urllib.request.urlopen(urllib.request.Request(os.environ['QA_BASE']+'/prod-api/getRouters',headers=H),timeout=12).read().decode())
paths=[]
def walk(ns,pre=''):
    for n in ns or []:
        full=n['path'] if n['path'].startswith('/') else (pre+'/'+n['path']).replace('//','/')
        if n.get('component'):paths.append(full)
        walk(n.get('children'),full)
walk(d.get('data') or [])
print(json.dumps(paths,ensure_ascii=False))
`;
    const tmpPy = path.join(require('os').tmpdir(), 'v3_routes.py');
    fs.writeFileSync(tmpPy, py);
    const routesJson = execFileSync('python3', [tmpPy], {
      encoding: 'utf8',
      env: { ...process.env, QA_TOK: TOKEN_FILE, QA_BASE: BASE },
      timeout: 20000,
    });
    const paths = JSON.parse(routesJson.trim());
    // 选该账号确定可达的首页：优先 index，其次 /workspace，再取第一个含 workspace 的，最后第一个路由
    homeRoute = paths.find(x => x === '/workspace/index') || paths.find(x => x === '/workspace') ||
                paths.find(x => x.includes('workspace')) || paths[0] || '/workspace';
    console.log(`[路由] 该账号首页=${homeRoute}（可访问路由${paths.length}个）`);
  } catch (e) { console.log('[路由] 查询失败，使用默认 /workspace:', e.message.slice(0, 60)); }
  // 用 QA_ROUTES 覆盖 robust_case_runner 的工作台类路由
  const override = {
    '工作台': homeRoute, '欢迎栏': homeRoute, '今日待办': homeRoute, '我的任务': homeRoute,
    'AI助手': homeRoute, '项目日历': homeRoute, '快捷入口': homeRoute,
  };

  // 4) 调用 robust_case_runner 执行该组用例
  const runner = path.join(__dirname, 'robust_case_runner.js');
  const args = [runner, CASES, OUT, START, END];
  const env = { ...process.env, QA_ROUTES: JSON.stringify(override) };
  console.log(`[执行] node ${runner} ${START}-${END}`);
  try {
    execFileSync(process.execPath, args, { encoding: 'utf8', stdio: 'inherit', timeout: 260000, env });
  } catch (e) {
    console.error('执行器异常：', e.message.slice(0, 150));
  }
  await b.close();
})().catch(e => { console.error('ERR:', e.message); process.exit(1); });
