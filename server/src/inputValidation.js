/** 运营端/商家端共用输入校验，避免各路由各写一套。 */

const { bizError } = require('./http');

const MOBILE_RE = /^1[3-9]\d{9}$/;
const LANDLINE_RE = /^0\d{2,3}-?\d{7,8}$/;
const HOURS_RE = /^(?:[01]\d|2[0-3]):[0-5]\d-(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/;

function isValidPhone(value) {
  const text = String(value || '').trim();
  return MOBILE_RE.test(text) || LANDLINE_RE.test(text);
}

function assertPhone(value, label) {
  const text = String(value || '').trim();
  if (text && !isValidPhone(text)) {
    throw bizError(40030, (label || '联系电话') + '格式不正确，请填写手机号或带区号的座机号');
  }
  return text;
}

/**
 * 支持一组或多组营业时间：
 *   08:00-19:00
 *   08:00-12:00,14:00-19:00
 * 允许跨午夜（20:00-02:00），但每个时间都必须在真实时钟范围内。
 */
function isValidBusinessHours(value) {
  const text = String(value || '').trim();
  if (!text) return false;
  return text.split(/[,，;；]/).every(function (part) {
    const range = part.trim();
    if (!HOURS_RE.test(range)) return false;
    const bits = range.split('-');
    return bits[0] !== bits[1];
  });
}

function assertBusinessHours(value, label) {
  const text = String(value || '').trim();
  if (text && !isValidBusinessHours(text)) {
    throw bizError(40030, (label || '营业时间') + '格式应为 HH:mm-HH:mm，例如 08:00-19:00');
  }
  return text;
}

module.exports = {
  MOBILE_RE,
  LANDLINE_RE,
  HOURS_RE,
  isValidPhone,
  assertPhone,
  isValidBusinessHours,
  assertBusinessHours,
};
