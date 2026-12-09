/**
 * recall.js — 知识卡片按场景召回器
 *
 * 设计原则（用户硬性要求）：
 * 1. 按场景召回，不做全量注入 —— 只有命中标签的卡片才进上下文
 * 2. 最相关的放上下文首尾，弱相关的丢弃 —— 三分桶布局，不平铺
 * 3. 规则型开工前全量校验（单独注入）；场景/问题型按模块召回；资产型只给路径不进上下文
 * 4. 过期卡片自动降级为 expired，不作结论使用
 * 5. 稳定规范在系统知识包，不混进知识库
 *
 * 用法:
 *   node kb/recall.js --scene "库存单据 审核" --module "库存单据" [--top 3]
 *   node kb/recall.js --open-check          # 开工前规则型全量校验清单
 *   node kb/recall.js --stats               # 知识库健康度统计
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}
const has = (name) => args.includes(name);

// 卡片库路径（成员产出的 JSON 数组；兼容 yaml 目录的 index.json）
// 默认走技能包下的 config/env.json 里的 knowledge_base_dir，避免相对层级算错
let DEFAULT_KB_DIR;
try {
  DEFAULT_KB_DIR = (require('../config.js').getConfig().paths || {}).knowledge_base_dir;
} catch (e) {
  DEFAULT_KB_DIR = undefined;
}
if (!DEFAULT_KB_DIR) {
  DEFAULT_KB_DIR = 'kb/cards';   // 相对技能包根，随包迁移
}
const SKILL_ROOT = path.resolve(__dirname, '..');
function resolveKbDir(p) {
  return path.isAbsolute(p) ? p : path.join(SKILL_ROOT, p);
}
const KB_DIR = resolveKbDir(arg('--kb-dir', DEFAULT_KB_DIR));
// 兼容 index.json 直接在根目录或在 cards/ 子目录
function pickCardsFile() {
  for (const p of [path.join(KB_DIR, 'cards', 'index.json'), path.join(KB_DIR, 'index.json')]) {
    if (fs.existsSync(p)) return p;
  }
  return path.join(KB_DIR, 'cards', 'index.json');
}
const CARDS_FILE = path.resolve(arg('--cards', pickCardsFile()));
const SYSTEM_KB = path.resolve(arg('--system', path.join(KB_DIR, 'SYSTEM_KNOWLEDGE.md')));
const TODAY = arg('--today', new Date().toISOString().slice(0, 10));

// 类型显示别名：机器内部用英文枚举（card_type 判断依赖），展示层转中文，团队无需记英文
// 这是"命名中文 vs 效率"的解法：不动 schema，只动输出，两全其美
const TYPE_LABEL = {
  rule: '规则型', scenario: '场景型', problem: '问题型', asset: '资产型'
};
const typeLabel = (t) => TYPE_LABEL[t] || String(t || '未知');

function loadCards() {
  if (!fs.existsSync(CARDS_FILE)) {
    console.error(`[recall] 卡片库不存在: ${CARDS_FILE}`);
    return [];
  }
  const raw = fs.readFileSync(CARDS_FILE, 'utf8').trim();
  let cards;
  try {
    cards = JSON.parse(raw);
  } catch (e) {
    // 兼容 { cards: [...] } 包装
    const obj = JSON.parse(raw);
    cards = obj.cards || [];
  }
  return Array.isArray(cards) ? cards : [];
}

// 过期判定：status 非 active 或 valid_until < 今天 → 降级，不作结论
function usable(c) {
  if (c.status && c.status !== 'active') return false;
  if (c.valid_until && String(c.valid_until) < TODAY) return false;
  return true;
}

// 标签召回打分：模块命中权重最高，场景词次之，问题特征再次之
function score(card, { scene = '', module = '', keywords = [] } = {}) {
  let s = 0;
  const tags = (card.tags || []).map(String);
  const sceneModules = (card.scene_modules || []).map(String);
  const hay = tags.concat([card.title || '', card.module || '']).join(' ').toLowerCase();

  // 业务模块精确匹配权重最高（scene_modules 是用户要求的"执行到相关用例才召回"依据）
  if (module) {
    const m = String(module);
    if (sceneModules.includes(m)) s += 12;
    else if (sceneModules.includes('全模块')) s += 5;   // 全局规范次优先
    else if (String(card.module || '').includes(m)) s += 8;
    else if (tags.some(t => String(t).includes(m))) s += 6;
    // 业务模块不匹配就强扣分，防止"失败/超时"等通用词把别的模块卡片拉上来
    else s -= 10;
  }
  const terms = [...new Set([...scene.split(/[\s,，/、]+/), ...keywords])].filter(Boolean);
  for (const t of terms) {
    const tl = String(t).toLowerCase();
    if (hay.includes(tl)) s += 2;
    if (sceneModules.some(sm => sm.includes(tl) || tl.includes(sm))) s += 3;
  }
  // 问题型卡片在失败归因场景加权
  if (/失败|报错|阻塞|超时|坑|归因|为什么/.test(scene) && card.card_type === 'problem') s += 1;
  // 场景型在模块执行场景加权
  if (/执行|用例|模块|流转|造数/.test(scene) && card.card_type === 'scenario') s += 1;
  return s;
}

// 三分桶：最强放首、次强放尾、弱相关丢弃
function layout(cards, topN) {
  const ranked = cards.slice().sort((a, b) => (b._score || 0) - (a._score || 0));
  const strong = ranked[0] || null;
  // 尾部只保留分数达标的（>=8：至少命中业务模块+场景词），弱相关直接丢弃
  const TAIL_MIN = 8;
  const tail = ranked.length > 1 ? ranked.slice(1).filter(c => (c._score || 0) >= TAIL_MIN).slice(0, topN) : [];
  const keptIds = new Set([strong && strong.card_id, ...tail.map(c => c.card_id)]);
  const dropped = ranked.filter(c => !keptIds.has(c.card_id));
  return { strong, tail, dropped };
}

function renderCard(c, idx) {
  const lines = [
    `[${idx}] ${c.card_id} (${typeLabel(c.card_type)}) ${c.title}`,
    `  模块: ${c.module} | 标签: ${(c.tags || []).join(', ')} | owner: ${c.owner} | 复核: ${c.valid_until}`,
  ];
  // 条件→动作→判据（按类型映射扩展字段）
  const c2a = {
    rule: ['条件: ' + (c.check_point || '执行前'), '动作: ' + (c.rule || ''), '判据: ' + (c.violation || '')],
    scenario: ['条件: ' + (c.trigger || ''), '动作: ' + (c.key_path || ''), '判据: ' + (c.boundary || '') + ' | 易漏: ' + (c.pitfall || '')],
    problem: ['条件: ' + (c.symptom || ''), '动作: ' + (c.diagnose || ''), '判据: ' + (c.fix || '') + ' | 机制化: ' + (c.mechanized || 'no') + ((c.mechanized === 'yes') ? '（已固化进框架，本卡仅作背景，勿重复修复）' : '（未闭环，优先推动机制化）')],
    asset: ['条件: ' + (c.asset_type || ''), '动作: ' + (c.usage || ''), '判据: ' + (c.location || '') + ' | 依赖: ' + (c.dependency || '无')],
  }[c.card_type] || [];
  return lines.concat(c2a.map(x => '  ' + x)).join('\n');
}

function main() {
  const cards = loadCards();
  if (!cards.length) { console.log('[recall] 卡片库为空'); return; }

  if (has('--stats')) {
    const byType = {}, byStatus = {}, expired = [];
    for (const c of cards) {
      byType[c.card_type] = (byType[c.card_type] || 0) + 1;
      byStatus[c.status] = (byStatus[c.status] || 0) + 1;
      if (!usable(c)) expired.push(c.card_id);
    }
    console.log('=== 知识库健康度 ===');
    console.log('总数:', cards.length);
    console.log('按类型:', Object.entries(byType).map(([k, v]) => `${typeLabel(k)} ${v}`).join(' / '));
    console.log('按状态:', JSON.stringify(byStatus));
    console.log('不可用/过期:', expired.length, expired.join(', '));
    console.log('系统知识包:', fs.existsSync(SYSTEM_KB) ? '存在' : '缺失');
    return;
  }

  if (has('--open-check')) {
    const rules = cards.filter(c => c.card_type === 'rule' && usable(c));
    console.log('=== 开工前规则型全量校验（' + rules.length + '条）===');
    rules.forEach((c, i) => console.log(renderCard(c, i + 1)));
    console.log('\n=== 系统知识包（稳定规范）===');
    console.log(fs.existsSync(SYSTEM_KB) ? fs.readFileSync(SYSTEM_KB, 'utf8').slice(0, 2000) : '（缺失，请先建设）');
    return;
  }

  const scene = arg('--scene', '');
  const module = arg('--module', '');
  const keywords = arg('--keywords', '').split(',').filter(Boolean);
  const topN = parseInt(arg('--top', '3'), 10);

  if (!scene && !module && !keywords.length) {
    console.error('用法: node kb/recall.js --scene "... " --module "..." [--keywords a,b] [--top 3]');
    console.error('      node kb/recall.js --open-check | --stats');
    process.exit(1);
  }

  // 打分召回：
  // - rule 型已在 --open-check 开工前全量注入，场景召回时排除，避免重复注入
  // - asset 型只给路径，单独处理
  const scored = cards
    .filter(usable)
    .filter(c => c.card_type !== 'asset' && c.card_type !== 'rule')
    .map(c => ({ ...c, _score: score(c, { scene, module, keywords }) }))
    .filter(c => c._score > 0);

  const assets = cards.filter(c => usable(c) && c.card_type === 'asset' && score(c, { scene, module, keywords }) > 0);
  const { strong, tail, dropped } = layout(scored, topN);

  console.log('=== 召回结果（场景: ' + scene + ' | 模块: ' + module + '）===');
  if (!strong) {
    console.log('无命中卡片——按场景召回，不做全量注入。');
  } else {
    console.log('\n--- 首部：最相关（优先阅读）---');
    console.log(renderCard(strong, 1));
    if (tail.length) {
      console.log('\n--- 尾部：次相关（补充参考）---');
      tail.forEach((c, i) => console.log(renderCard(c, i + 2)));
    }
    if (dropped.length) console.log('\n[已丢弃弱相关 ' + dropped.length + ' 张: ' + dropped.map(c => c.card_id).join(', ') + ']');
  }
  if (assets.length) {
    console.log('\n--- 资产型（仅路径，不进上下文）---');
    assets.forEach(c => console.log('  ' + c.card_id + ' [' + typeLabel(c.card_type) + '] ' + c.title + ' → ' + (c.location || '')));
  }
}

main();
