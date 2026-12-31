/**
 * 极简文件日志（按天切分 + 自动清理），用于服务化部署时留痕
 *
 * 为什么不用第三方日志库：本项目零额外依赖，且需求只是「结构化落文件 + 轮转」。
 * 输出：logs/app-YYYY-MM-DD.log，默认保留 14 天（XZ_LOG_KEEP_DAYS 可调）。
 *
 * 为什么日志必须脱敏（S0-3，2026-12-14）
 * -------------------------------------
 * 改造前 meta 直接 JSON.stringify 落盘：一旦某处把 req.body、地址、支付回调
 * 或错误上下文整块打进来，手机号/身份证/银行卡就以明文长期躺在 logs/ 里，
 * 且日志保留 14 天、会被打包进备份与排障压缩包——这属于「日志落明文」的
 * 合规缺口（见 S0-3）。审计日志早就走 adminRules.sanitizeSensitive，唯独
 * **运行时日志**是漏网的。
 *
 * 这里刻意不复用 adminRules 的脱敏函数：adminRules 依赖 store/rules，而
 * logger 被 app.js、payment.js、mysqlStore 等底层模块引用，反向 require
 * 会形成启动环。所以本文件内置一份最小脱敏，保持 logger 的零依赖属性。
 */

const fs = require('fs');
const path = require('path');

const DIR = process.env.XZ_LOG_DIR || path.join(__dirname, '..', 'logs');
const KEEP_DAYS = parseInt(process.env.XZ_LOG_KEEP_DAYS, 10) || 14;
const ACCESS_LOG = process.env.XZ_ACCESS_LOG === 'true';

function stamp() {
  const d = new Date();
  const p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function dayKey() {
  return stamp().slice(0, 10);
}

let lastPruneDay = '';

function prune() {
  const today = dayKey();
  if (lastPruneDay === today) return;
  lastPruneDay = today;
  try {
    const files = fs.readdirSync(DIR).filter(function (f) { return /^app-\d{4}-\d{2}-\d{2}\.log$/.test(f); });
    const limit = Date.now() - KEEP_DAYS * 86400000;
    files.forEach(function (f) {
      const full = path.join(DIR, f);
      if (fs.statSync(full).mtimeMs < limit) fs.unlinkSync(full);
    });
  } catch (e) {}
}

/* ---------------- 敏感信息脱敏（日志专属，零依赖） ---------------- */

/** 手机号：前后不能还是数字，避免把长订单号截出「像手机号」的 11 位 */
function maskPhoneText(text) {
  return text.replace(/(?<!\d)(1[3-9]\d{9})(?!\d)/g, function (m) {
    return m.slice(0, 3) + '****' + m.slice(-4);
  });
}

/** 身份证：18 位（末位可为 X） */
function maskIdCardText(text) {
  return text.replace(/(?<!\d)(\d{17}[\dXx])(?!\d)/g, function (m) {
    return m.slice(0, 3) + '********' + m.slice(-4);
  });
}

/** 银行卡：16–19 位连续数字 */
function maskBankCardText(text) {
  return text.replace(/(?<!\d)(\d{4})\d{8,11}(\d{4})(?!\d)/g, '$1****$2');
}

/** 邮箱：保留首字符与域名 */
function maskEmailText(text) {
  return text.replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, '$1***$2');
}

/** 字符串级脱敏：四种模式一次过 */
function maskText(value) {
  let s = String(value == null ? '' : value);
  s = maskPhoneText(s);
  s = maskIdCardText(s);
  s = maskBankCardText(s);
  s = maskEmailText(s);
  return s;
}

/** key 名命中即整值替换，不依赖值的格式（如 receiverPhone 传了带空格的号码） */
const SENSITIVE_KEY = /(phone|mobile|tel|idcard|id_card|idno|id_no|bankcard|bank_card|accountno|account_no|licenseNo|license_no|openid|certificateNo|certificate_no|email)/i;
const NAME_KEY = /(name|nickname)$/i;
const ADDRESS_KEY = /(address|region|detail)$/i;

function maskName(value) {
  const s = String(value == null ? '' : value);
  if (!s) return s;
  if (s.length === 1) return s;
  if (s.length === 2) return s[0] + '*';
  return s[0] + '*'.repeat(Math.min(s.length - 2, 2)) + s[s.length - 1];
}

function maskByKey(key, value) {
  const s = String(value == null ? '' : value);
  if (ADDRESS_KEY.test(key)) return s.slice(0, 2) + '***';
  if (/(licenseNo|license_no|certificateNo|certificate_no)/i.test(key)) {
    return s ? s.slice(0, 6) + '***' + s.slice(-4) : s;
  }
  if (/openid/i.test(key)) return s ? s.slice(0, 4) + '***' : s;
  if (/email/i.test(key)) return maskEmailText(s);
  return maskText(s);
}

/**
 * 递归脱敏。深度上限防止异常循环引用把 logger 打挂——
 * 日志是排障的最后一道，宁可少打几个字段，也不能因为脱敏抛错而丢日志。
 */
function sanitize(value, depth) {
  const d = depth || 0;
  if (d > 6) return '[depth-limit]';
  if (value == null) return value;
  if (typeof value === 'string') return maskText(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(function (v) { return sanitize(v, d + 1); });
  if (value instanceof Error) {
    return { name: value.name, message: maskText(value.message), stack: maskText(String(value.stack || '').slice(0, 800)) };
  }
  let keys;
  try { keys = Object.keys(value); } catch (e) { return String(value); }
  const out = {};
  keys.forEach(function (key) {
    let v;
    try { v = value[key]; } catch (e) { return; }   // getter 抛错时跳过该字段，不整体失败
    if (SENSITIVE_KEY.test(key)) {
      out[key] = maskByKey(key, v);
      return;
    }
    if (ADDRESS_KEY.test(key)) {
      out[key] = maskByKey(key, v);
      return;
    }
    if (NAME_KEY.test(key)) {
      out[key] = maskName(v);
      return;
    }
    out[key] = sanitize(v, d + 1);
  });
  return out;
}

function metaText(meta) {
  let text;
  try {
    text = JSON.stringify(sanitize(meta));
  } catch (e) {
    // 循环引用等：退回安全占位，绝不把原始 meta 打出去
    text = '"[unserializable]"';
  }
  return text === undefined ? 'null' : text;
}

function write(level, message, meta) {
  const line = '[' + stamp() + '] [' + level + '] ' + maskText(message) +
    (meta === undefined ? '' : ' ' + metaText(meta)) + '\n';
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.appendFileSync(path.join(DIR, 'app-' + dayKey() + '.log'), line);
    prune();
  } catch (e) {}
  return line;
}

module.exports = {
  info: function (msg, meta) { return write('INFO', msg, meta); },
  warn: function (msg, meta) { return write('WARN', msg, meta); },
  error: function (msg, meta) { return write('ERROR', msg, meta); },
  access: function (msg, meta) { return ACCESS_LOG ? write('ACCESS', msg, meta) : ''; },
  dir: DIR,
  keepDays: KEEP_DAYS,
  // 导出供自测与其它日志消费者复用（勿在业务层直接依赖）
  maskText: maskText,
  sanitize: sanitize,
};
