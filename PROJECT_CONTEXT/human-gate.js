/**
 * human-gate.js — 业务知识包人工审核门禁执行器
 *
 * 核心机制：所有需人工判断/审核的环节强制人工介入（配置项默认开启），
 *          仅在人工判断与审核均通过后，流程才允许进入下一环节（fail-closed）。
 *
 * 用法:
 *   node PROJECT_CONTEXT/human-gate.js --list                    # 列出全部门禁及开关状态
 *   node PROJECT_CONTEXT/human-gate.js --check --stage 需求分析   # 检查某阶段门禁是否全部通过
 *   node PROJECT_CONTEXT/human-gate.js --approve --gate G-EVIDENCE --approver 席清源 --note "已逐条标注"
 *   node PROJECT_CONTEXT/human-gate.js --status                  # 查看当前审核状态
 *   node PROJECT_CONTEXT/human-gate.js --reset                   # 清空审核状态（重新走流程）
 *
 * 审核记录落在 PROJECT_CONTEXT/config/.gate-state.json（本地，随包迁移）
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}
const has = (n) => args.includes(n);

const ROOT = __dirname;
const CFG_FILE = path.join(ROOT, 'config', 'human-gate.json');
const STATE_FILE = path.join(ROOT, 'config', '.gate-state.json');

function loadCfg() {
  if (!fs.existsSync(CFG_FILE)) { console.error('[gate] 配置缺失:', CFG_FILE); process.exit(1); }
  return JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'));
}
function loadState() {
  if (!fs.existsSync(STATE_FILE)) return { approvals: {}, updated_at: null };
  return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
}
function saveState(s) {
  s.updated_at = new Date().toISOString();
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2), 'utf8');
}

function list(cfg) {
  console.log('=== 人工审核门禁清单（默认强制）===');
  console.log(`总开关: ${cfg.global.enforce ? '强制开启' : '已关闭（不推荐）'} | fail-closed: ${cfg.global.fail_closed ? '是' : '否（不推荐）'}\n`);
  for (const g of cfg.gates) {
    console.log(`[${g.id}] ${g.name}`);
    console.log(`  阶段: ${g.stage} | 强制: ${g.required ? '是' : '否'} | 缺记录阻断: ${g.block_if_missing ? '是' : '否'}`);
    console.log(`  审核人: ${g.approver_role} | 说明: ${g.description}\n`);
  }
}

function status(cfg) {
  const st = loadState();
  console.log('=== 审核状态 ===');
  for (const g of cfg.gates) {
    const a = st.approvals[g.id];
    console.log(`[${g.id}] ${a ? '✅ 已通过' : '❌ 未审核'} ${a ? `by ${a.approver} @ ${a.at}` : ''}`);
    if (a && a.note) console.log(`   备注: ${a.note}`);
  }
  console.log('\n最后更新:', st.updated_at || '无');
}

function approve(cfg) {
  const gid = arg('--gate', '');
  const approver = arg('--approver', '');
  const note = arg('--note', '');
  const g = cfg.gates.find(x => x.id === gid);
  if (!g) { console.error('[gate] 未知门禁:', gid); process.exit(1); }
  if (!approver) { console.error('[gate] 必须指定审核人 --approver（人工介入不可省略）'); process.exit(1); }
  const st = loadState();
  st.approvals[gid] = { approver, note, at: new Date().toISOString(), status: 'approved' };
  saveState(st);
  console.log(`[gate] ✅ ${gid} ${g.name} 已由 ${approver} 审核通过`);
}

/** 检查门禁。返回 exit code：0=全部通过可进入下一环节；1=阻断 */
function check(cfg) {
  if (!cfg.global.enforce) {
    console.log('[gate] ⚠️ 总开关已关闭（enforce=false），跳过强制检查——不推荐');
    return 0;
  }
  const st = loadState();
  const stage = arg('--stage', '');
  const targets = stage ? cfg.gates.filter(g => g.stage === stage) : cfg.gates;
  if (!targets.length) { console.log('[gate] 该阶段无门禁'); return 0; }

  const blocked = [];
  const passed = [];
  for (const g of targets) {
    const a = st.approvals[g.id];
    if (a && a.status === 'approved' && a.approver) {
      passed.push(g.id);
    } else if (g.required && g.block_if_missing) {
      blocked.push(g);
    }
  }
  if (blocked.length) {
    console.log(`[gate] 🛑 阻断：${blocked.length} 个强制门禁未通过，流程不得进入下一环节`);
    for (const g of blocked) console.log(`  - [${g.id}] ${g.name}（${g.stage}）— 需 ${g.approver_role} 审核`);
    console.log('\n通过项:', passed.length ? passed.join(', ') : '无');
    console.log('审核命令: node PROJECT_CONTEXT/human-gate.js --approve --gate <ID> --approver <姓名> --note "说明"');
    return 1;
  }
  console.log(`[gate] ✅ ${stage || '全部'} 阶段门禁全部通过（${passed.length}项），允许进入下一环节`);
  return 0;
}

function main() {
  const cfg = loadCfg();
  if (has('--list')) return list(cfg);
  if (has('--status')) return status(cfg);
  if (has('--approve')) return approve(cfg);
  if (has('--check')) process.exit(check(cfg));
  if (has('--reset')) {
    saveState({ approvals: {}, updated_at: null });
    console.log('[gate] 审核状态已清空，需重新走人工审核');
    return;
  }
  console.log('用法: --list | --status | --check [--stage 阶段] | --approve --gate ID --approver 姓名 [--note 说明] | --reset');
}

main();
