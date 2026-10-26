/**
 * 金额工具：全链路以「分」（int）传输与计算，展示时转两位小数。
 * 严禁在业务代码里直接用浮点做金额加减。
 */

/** 分 → 元字符串（默认 2 位小数） */
function fen2yuan(fen, digits) {
  const d = typeof digits === 'number' ? digits : 2;
  const n = Number(fen) || 0;
  return (n / 100).toFixed(d);
}

/** 元 → 分（四舍五入到整数分） */
function yuan2fen(yuan) {
  return Math.round((Number(yuan) || 0) * 100);
}

/** 分 → 展示价（默认带 ¥ 符号） */
function formatPrice(fen, options) {
  const opt = options || {};
  const symbol = opt.symbol === false ? '' : '¥';
  return symbol + fen2yuan(fen);
}

/** 分 → 万元展示（平台数据条：128 万） */
function fen2wan(fen) {
  const wan = (Number(fen) || 0) / 100 / 10000;
  if (wan >= 100) return Math.round(wan).toString();
  return (Math.round(wan * 10) / 10).toString();
}

/**
 * 整数千分位（爱心值是「个」，不是「分」，不能走 fen2yuan）
 * 75620 → '75,620'
 */
function groupInt(n) {
  const v = Math.round(Number(n) || 0);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

module.exports = {
  fen2yuan,
  yuan2fen,
  formatPrice,
  fen2wan,
  groupInt,
};
