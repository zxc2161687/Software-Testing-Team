#!/usr/bin/env node
/**
 * api-health-probe.js — 执行前 API 健康度探针
 * 
 * 解决的问题：用例执行到一半才发现关键 API 返回 code=500（HTTP 200 但 body 内部错误）
 * 等发现时已经浪费了大量执行时间，还产生了一堆 blocked 记录。
 * 
 * 本脚本：登录 → 调一遍核心 API → 报告哪些正常、哪些 code=500、哪些 HTTP 非 200
 * 用法：node api-health-probe.js --url http://host:port --user xxx --password xxx
 * 
 * 配合 playwright-automation 的登录流程使用（复用同一个 captcha 闭环）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

// ============ 配置 ============
const args = process.argv.slice(2);
const getArg = (k, def) => {
  const i = args.indexOf('--' + k);
  return i >= 0 ? args[i + 1] : def;
};

const BASE_URL = getArg('url', 'http://example.test:8080').replace(/\/$/, '');
const USER = getArg('user', 'demo_user');
const PASSWORD = getArg('password', process.env.QA_AUTH_TOKEN || require('../config.js').getConfig().resolved_password);
const OUT_DIR = getArg('out', './health-probe-out');
const ANSWER_FILE = getArg('answer-file', path.join(OUT_DIR, 'answer.txt'));

// ============ 要探测的 API 列表 ============
// 按模块分组，code=200 视为正常
const APIS = [
  // 认证 & 用户
  { group: '认证', method: 'GET', path: '/prod-api/system/user/profile', expectCode: 200 },
  
  // 工作台 - 核心功能
  { group: '工作台', method: 'GET', path: '/prod-api/workspace/approval/tabCounts', expectCode: 200 },
  { group: '工作台', method: 'GET', path: '/prod-api/workspace/approval/list?view=pending&pageNum=1&pageSize=10', expectCode: 200 },
  { group: '工作台', method: 'GET', path: '/prod-api/workspace/task/list?view=my', expectCode: 200 },
  
  // 工作台 - 已知可能出问题的（标注 ⚠️ 如果你环境里这些一直 500，可以从基线中移除）
  { group: '工作台(已知问题)', method: 'GET', path: '/prod-api/workspace/todoCounts', expectCode: 200, knownIssue: true },
  { group: '工作台(已知问题)', method: 'GET', path: '/prod-api/workspace/statistics', expectCode: 200, knownIssue: true },
  { group: '工作台(已知问题)', method: 'GET', path: '/prod-api/workspace/calendar/events', expectCode: 200, knownIssue: true },
  { group: '工作台(已知问题)', method: 'GET', path: '/prod-api/workspace/quickEntries', expectCode: 200, knownIssue: true },
  { group: '工作台(已知问题)', method: 'GET', path: '/prod-api/workspace/ai/insights', expectCode: 200, knownIssue: true },
  
  // 系统
  { group: '系统(已知问题)', method: 'GET', path: '/prod-api/system/user/getInfo', expectCode: 200, knownIssue: true },
];

// ============ 主逻辑 ============
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log('🔍 API 健康度探针');
  console.log(`   目标: ${BASE_URL}`);
  console.log(`   账号: ${USER}`);
  console.log('');

  // 登录
  let token = null;
  let cookies = null;

  try {
    const b = await chromium.launch({ headless: true });
    const c = await b.newContext({ viewport: { width: 1400, height: 900 } });
    const p = await c.newPage();

    // 打开登录页
    await p.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 15000 });
    console.log('✅ 登录页加载');

    // 填账号密码
    await p.fill('input[name="username"], input[placeholder*="账号"], .login-form input[type="text"]', USER);
    await p.fill('input[name="password"], input[type="password"]', PASSWORD);

    // 写验证码图片
    const captchaPath = path.join(OUT_DIR, 'captcha.png');
    try {
      const captchaImg = p.locator('img[src*="captcha"], .captcha img, img.captcha');
      await captchaImg.screenshot({ path: captchaPath, timeout: 3000 });
      console.log(`\n📸 验证码已截图: ${captchaPath}`);
      console.log('   请将算术题答案写入: ' + ANSWER_FILE);

      // 等答案（最多 60s）
      for (let i = 0; i < 60; i++) {
        if (fs.existsSync(ANSWER_FILE)) {
          const ans = fs.readFileSync(ANSWER_FILE, 'utf8').trim();
          console.log(`   收到答案: ${ans}`);
          await p.fill('input[placeholder*="验证码"], input[name="captcha"], .captcha-input input', ans);
          break;
        }
        await new Promise(r => setTimeout(r, 1000));
      }
    } catch (e) {
      // 没有验证码，直接点登录
      console.log('   无验证码，直接登录');
    }

    // 点登录
    await p.click('button:has-text("登录"), button[type="submit"], .login-btn');
    await p.waitForTimeout(1500);
    await p.waitForTimeout(1500);

    // 取 cookie（Admin-Token）
    cookies = await c.cookies();
    const tokenCookie = cookies.find(c => c.name === 'Admin-Token' || c.name.toLowerCase().includes('token'));
    if (tokenCookie) {
      token = tokenCookie.value;
      console.log(`\n✅ 登录成功，token: ${token.slice(0, 30)}...`);
    } else {
      console.log('\n⚠️  登录后未找到 token cookie，尝试 localStorage');
      token = await p.evaluate(() => localStorage.getItem('Admin-Token') || localStorage.getItem('token') || '');
      if (!token) {
        console.log('❌ 登录失败，无法获取 token');
        await b.close();
        process.exit(1);
      }
    }

    await b.close();
  } catch (e) {
    console.error('❌ 登录异常:', e.message);
    process.exit(1);
  }

  // 开始探测
  console.log('\n' + '─'.repeat(70));
  console.log('📊 API 探测结果');
  console.log('─'.repeat(70));

  const results = { passed: [], failed: [], errors: [], knownIssues: [] };

  for (const api of APIS) {
    const headers = {
      'Cookie': cookies
        ? cookies.map(c => `${c.name}=${c.value}`).join('; ')
        : `Admin-Token=${token}`,
      'Accept': 'application/json',
    };

    try {
      const url = `${BASE_URL}${api.path}`;
      const resp = await fetch(url, { method: api.method, headers });
      const httpStatus = resp.status;
      const bodyText = await resp.text();

      let body = null;
      try { body = JSON.parse(bodyText); } catch (e) {
        // 不是 JSON（可能是 HTML 错误页）
      }

      const bodyCode = body?.code ?? null;
      const bodyMsg = body?.msg ?? body?.message ?? '';

      // 判定逻辑
      const isOk = httpStatus === 200 && bodyCode === api.expectCode;
      const isKnown = api.knownIssue;

      const record = {
        ...api,
        httpStatus,
        bodyCode,
        bodyMsg,
        ok: isOk,
        knownIssue: isKnown,
      };

      if (isOk) {
        results.passed.push(record);
        console.log(`  ✅ [${api.group}] ${api.method} ${api.path} → HTTP ${httpStatus}, code=${bodyCode}`);
      } else if (isKnown) {
        results.knownIssues.push(record);
        console.log(`  ⚠️  [${api.group}] ${api.method} ${api.path} → HTTP ${httpStatus}, code=${bodyCode} (已知问题，不阻塞执行)`);
      } else {
        results.failed.push(record);
        console.log(`  ❌ [${api.group}] ${api.method} ${api.path} → HTTP ${httpStatus}, code=${bodyCode}, msg="${bodyMsg}"`);
      }
    } catch (e) {
      results.errors.push({ ...api, error: e.message });
      console.log(`  ❌ [${api.group}] ${api.method} ${api.path} → 请求异常: ${e.message}`);
    }
  }

  // 汇总
  console.log('\n' + '─'.repeat(70));
  console.log('📋 汇总');
  console.log('─'.repeat(70));
  console.log(`  ✅ 正常:  ${results.passed.length}`);
  console.log(`  ⚠️  已知问题: ${results.knownIssues.length}（标记 knownIssue=true 可在 SKILL.md 里说明）`);
  console.log(`  ❌ 异常:  ${results.failed.length} + ${results.errors.length}`);

  if (results.failed.length > 0 || results.errors.length > 0) {
    console.log('\n🚨 建议：阻塞性异常 API 请先修复后端再执行用例，或在 APIS 里标记 knownIssue');
  }

  // 写报告
  const reportPath = path.join(OUT_DIR, 'health-report.json');
  fs.writeFileSync(reportPath, JSON.stringify({
    timestamp: new Date().toISOString(),
    baseUrl: BASE_URL,
    passed: results.passed,
    failed: results.failed,
    errors: results.errors,
    knownIssues: results.knownIssues,
    summary: {
      total: APIS.length,
      ok: results.passed.length,
      knownIssue: results.knownIssues.length,
      broken: results.failed.length + results.errors.length,
    },
  }, null, 2));

  console.log(`\n📄 完整报告: ${reportPath}`);
}

main().catch(e => {
  console.error('探针运行异常:', e);
  process.exit(1);
});
