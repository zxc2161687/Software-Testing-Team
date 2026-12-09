/**
 * project-recall.js — 项目业务知识包召回器
 *
 * 与测试经验知识库 kb/recall.js 并列，但内容不同：
 *   kb/recall.js        = 怎么测（测试踩坑/规范/资产）
 *   project-recall.js   = 测什么（业务规则/状态机/条件约束）
 *
 * 用法:
 *   node PROJECT_CONTEXT/project-recall.js --module "采购申请" --stage design
 *   node PROJECT_CONTEXT/project-recall.js --module "库存单据" --stage execution
 *   node PROJECT_CONTEXT/project-recall.js --stage analysis   # 需求分析：必读概览+待确认
 *   node PROJECT_CONTEXT/project-recall.js --stats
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
const FILES = {
  overview: '00-项目概览.md',
  states: '10-状态机定义.md',
  rules: '20-业务规则.md',
  constraints: '30-条件约束.md',
  open: '40-待确认事项.md',
};
const STAGE_NEED = {
  analysis: ['overview', 'open'],
  design: ['constraints', 'states', 'rules'],
  execution: ['constraints', 'states'],
};

function read(name) {
  const p = path.join(ROOT, FILES[name]);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
}

// 按模块抽取文件中的相关章节（以 ## 或 ### 开头的模块标记）
function extractByModule(text, module) {
  if (!module) return text;
  const lines = text.split('\n');
  const out = [];
  let keep = false;
  let inBody = false; // 跳过 YAML 头（--- 之间），只读正文
  for (const line of lines) {
    if (line.trim() === '---' && out.length === 0 && !inBody) { inBody = true; continue; }
    if (!inBody) continue;
    // 章节标题含模块标签 → 进入该章节；全模块/跨模块章节始终保留
    if (/^#{2,4} /.test(line)) {
      keep = line.includes(module) || line.includes('全模块') || line.includes('跨模块');
    }
    if (keep) out.push(line);
  }
  return out.length ? out.join('\n') : '(该文件无匹配模块章节)';
}

function main() {
  if (has('--stats')) {
    console.log('=== 项目业务知识包健康度 ===');
    for (const [k, f] of Object.entries(FILES)) {
      const txt = read(k);
      const todo = (txt.match(/【推断】/g) || []).length;
      console.log(`${f}: ${txt.length}字 | 推断项 ${todo} | ${txt ? '存在' : '缺失'}`);
    }
    return;
  }
  const module = arg('--module', '');
  const stage = arg('--stage', 'execution');
  const need = STAGE_NEED[stage] || STAGE_NEED.execution;

  console.log(`=== 项目业务知识召回（阶段:${stage} | 模块:${module || '全部'}）===`);
  console.log('规则：最相关放首（阶段必读），次相关放尾（模块相关），弱相关丢弃\n');

  const first = need[0], tail = need.slice(1);
  console.log('--- 首部：阶段必读 ---');
  console.log(`[${FILES[first]}]`);
  console.log(extractByModule(read(first), module).slice(0, 1800));

  if (tail.length) {
    console.log('\n--- 尾部：模块相关 ---');
    for (const k of tail) {
      const content = extractByModule(read(k), module);
      if (!content.includes('(该文件无匹配')) {
        console.log(`[${FILES[k]}]`);
        console.log(content.slice(0, 2200));
      }
    }
  }
  console.log('\n[提示] 标【推断】的规则不可直接作断言依据，须验证或列入待确认。');
}

main();
