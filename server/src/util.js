/** 通用工具（与小程序端 utils/util.js 保持同一套格式化口径） */

function pad(n) {
  return n < 10 ? '0' + n : '' + n;
}

function formatTime(ts, pattern) {
  const p = pattern || 'YYYY-MM-DD HH:mm';
  const d = ts instanceof Date ? ts : new Date(ts);
  if (isNaN(d.getTime())) return '';
  return p
    .replace('YYYY', d.getFullYear())
    .replace('MM', pad(d.getMonth() + 1))
    .replace('DD', pad(d.getDate()))
    .replace('HH', pad(d.getHours()))
    .replace('mm', pad(d.getMinutes()))
    .replace('ss', pad(d.getSeconds()));
}

/** 订单号：yyyyMMdd + 6 位序号 */
function genOrderNo() {
  const d = new Date();
  const head = '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
  return head + String(Math.floor(Math.random() * 900000) + 100000);
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function maskPhone(phone) {
  const s = String(phone || '');
  if (s.length < 7) return s;
  return s.slice(0, 3) + '****' + s.slice(-4);
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

module.exports = { pad, formatTime, genOrderNo, randInt, maskPhone, clone };
