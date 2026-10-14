/**
 * 极简文件日志（按天切分 + 自动清理），用于服务化部署时留痕
 *
 * 为什么不用第三方日志库：本项目零额外依赖，且需求只是「结构化落文件 + 轮转」。
 * 输出：logs/app-YYYY-MM-DD.log，默认保留 14 天（XZ_LOG_KEEP_DAYS 可调）。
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

function write(level, message, meta) {
  const line = '[' + stamp() + '] [' + level + '] ' + message +
    (meta === undefined ? '' : ' ' + JSON.stringify(meta)) + '\n';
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
};
