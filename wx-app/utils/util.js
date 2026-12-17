/** 通用工具 */

function pad(n) {
  return n < 10 ? '0' + n : '' + n;
}

/** 时间戳 → 'YYYY-MM-DD HH:mm' */
function formatTime(ts, pattern) {
  const p = pattern || 'YYYY-MM-DD HH:mm';
  const d = ts instanceof Date ? ts : new Date(ts);
  return p
    .replace('YYYY', d.getFullYear())
    .replace('MM', pad(d.getMonth() + 1))
    .replace('DD', pad(d.getDate()))
    .replace('HH', pad(d.getHours()))
    .replace('mm', pad(d.getMinutes()))
    .replace('ss', pad(d.getSeconds()));
}

/** 毫秒 → 倒计时文案（15:00 形式） */
function countdownText(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return pad(m) + ':' + pad(s);
}

/** 订单号：yyyyMMdd + 6 位序号（演示用） */
function genOrderNo() {
  const d = new Date();
  const head = '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
  const tail = String(Math.floor(Math.random() * 900000) + 100000);
  return head + tail;
}

/** 生成一个本地自增 id */
let _seed = Date.now() % 1000000;
function genId(prefix) {
  _seed += 1;
  return (prefix || 'id') + '_' + _seed;
}

/** [min,max] 随机整数 */
function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/** 深拷贝（纯 JSON 数据） */
function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/** 手机号脱敏 */
function maskPhone(phone) {
  const s = String(phone || '');
  if (s.length < 7) return s;
  return s.slice(0, 3) + '****' + s.slice(-4);
}

function isValidPhone(phone) {
  const s = String(phone || '').trim();
  return /^1[3-9]\d{9}$/.test(s) || /^0\d{2,3}-?\d{7,8}$/.test(s);
}

function isValidBusinessHours(value) {
  const text = String(value || '').trim();
  const rangeRe = /^(?:[01]\d|2[0-3]):[0-5]\d-(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/;
  if (!text) return false;
  // 与 server/src/inputValidation.js 对齐：中英文逗号/分号都算分隔符
  return text.split(/[,，;；]/).every(function (raw) {
    const range = raw.trim();
    if (!rangeRe.test(range)) return false;
    const bits = range.split('-');
    return bits[0] !== bits[1];
  });
}

/**
 * 相对资源路径（如 /uploads/avatar-1.jpg、/assets/images/x.jpg）拼成可访问地址。
 * 服务端只存相对路径，各端按自己的域名拼接，避免把 127.0.0.1 / 测试域名写进库里。
 */
function absoluteUrl(url) {
  const s = String(url || '');
  if (!s) return '';
  if (/^(https?:|wxfile:|data:|blob:)/.test(s)) return s;
  const config = require('../config/index');
  return (config.baseUrl || '') + (s.charAt(0) === '/' ? s : '/' + s);
}

/**
 * 服务端上传资源（/uploads/...）专用：这类路径在小程序里会被当包内路径解析而 404，
 * 必须拼 baseUrl。而 /assets/... 是包内静态资源（种子图），拼了反而坏 ——
 * QA 严重项：goods-detail 等页把两者混在一起原样透传，运营一换真图就破图。
 * 规则：以 /uploads/ 开头才拼；其余（http/包内/data）原样返回。
 */
function serverAssetUrl(url) {
  const s = String(url || '');
  if (!s) return '';
  if (/^(https?:|wxfile:|data:|blob:)/.test(s)) return s;
  if (s.indexOf('/uploads/') !== 0) return s;
  const config = require('../config/index');
  return (config.baseUrl || '') + s;
}

module.exports = {
  pad,
  formatTime,
  countdownText,
  genOrderNo,
  genId,
  randInt,
  clone,
  maskPhone,
  isValidPhone,
  isValidBusinessHours,
  absoluteUrl,
  serverAssetUrl,
};
