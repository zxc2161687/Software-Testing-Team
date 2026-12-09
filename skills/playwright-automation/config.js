/**
 * config.js — 环境配置唯一入口（机制化 R-004 / R-026）
 *
 * 唯一来源：config/env.json
 * 所有 .js 脚本必须 require('./config') 并用 getConfig() 读取地址、账号、前缀、超时。
 * 严禁在脚本里写死地址 / 账号 / 造数前缀 / admin 字样。
 *
 * 约定：base_url 不带尾部斜杠；路径带前导斜杠。buildUrl() 保证拼接后只有一个斜杠。
 */
const fs = require('fs');
const path = require('path');

const SKILL_DIR = __dirname;
const ENV_FILE = path.join(SKILL_DIR, 'config', 'env.json');

let cached = null;

/** 压缩 URL 中协议之后的连续斜杠（R-004：//path 静默阻塞） */
function normalizeUrl(url) {
  if (typeof url !== 'string') return url;
  return url.replace(/([^:])\/{2,}/g, '$1/');
}

/** 把相对路径拼到 base_url 上，保证恰好一个斜杠 */
function buildUrl(p, cfg) {
  const c = cfg || getConfig();
  if (!p) return c.base_url;
  const s = String(p);
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) return normalizeUrl(s);
  return normalizeUrl(c.base_url + '/' + s.replace(/^\/+/, ''));
}

/** 相对技能包根目录解析配置中的路径项 */
function resolvePath(p) {
  if (typeof p !== 'string') return p;
  return path.isAbsolute(p) ? p : path.join(SKILL_DIR, p);
}

function clone(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v));
}

/**
 * 读取配置。返回对象包含：
 * - env.json 全部字段（深拷贝）
 * - resolved_password：环境变量优先后的实际密码
 * - base_url：已去掉尾部斜杠
 * - url(p)：拼接函数（闭包绑定本配置）
 */
function getConfig(opts) {
  const options = opts || {};
  if (cached && !options.reload) return cached;

  if (!fs.existsSync(ENV_FILE)) {
    throw new Error('环境配置缺失：' + ENV_FILE + '（禁止在脚本中硬编码地址/账号）');
  }
  const env = JSON.parse(fs.readFileSync(ENV_FILE, 'utf8'));

  // 账号密码不得使用 admin（R-026）
  const user = String(env.username || '').toLowerCase();
  if (user === 'admin' || user === 'administrator') {
    throw new Error('配置违规：禁止使用 admin 账号，当前 username=' + env.username);
  }

  env.base_url = normalizeUrl(String(env.base_url || '').replace(/\/+$/, ''));
  let pwd = env.password || '';
  const envName = env.password_env || 'PW_PASSWORD';
  if (process.env[envName]) pwd = process.env[envName];
  env.resolved_password = pwd;
  env.password_env_name = envName;
  env.config_file = ENV_FILE;
  env.skill_dir = SKILL_DIR;
  env.url = function (p) { return buildUrl(p, env); };
  env.resolvePath = resolvePath;
  env.timeout = function (key, fallback) {
    const v = env.timeouts && env.timeouts[key];
    return typeof v === 'number' ? v : fallback;
  };

  cached = env;
  return cached;
}

/** 取某个表单的必填字段清单（R-021） */
function getRequiredFields(formName) {
  const c = getConfig();
  return clone((c.required_fields && c.required_fields[formName]) || []);
}

/** 取造数前缀（R-022） */
function getPrefix() {
  return getConfig().data_prefix;
}

module.exports = {
  SKILL_DIR,
  ENV_FILE,
  getConfig,
  getRequiredFields,
  getPrefix,
  buildUrl,
  normalizeUrl,
  resolvePath,
  reloadConfig: function () { cached = null; return getConfig(); }
};
