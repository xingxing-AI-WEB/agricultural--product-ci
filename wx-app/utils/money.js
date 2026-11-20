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

/** 分 → 万元展示（平台数据条：128 万） */
function fen2wan(fen) {
  const wan = (Number(fen) || 0) / 100 / 10000;
  if (wan >= 100) return Math.round(wan).toString();
  return (Math.round(wan * 10) / 10).toString();
}

/**
 * 分 → 自适应展示值（不含 ¥，模板自行决定是否加符号）。
 * 999.00 / 1千 / 1.23千 / 2万 / 12.5万
 * 明细金额继续使用 fen2yuan，保证对账精确。
 */
function fen2compact(fen) {
  const n = Number(fen) || 0
  const sign = n < 0 ? '-' : ''
  const yuan = Math.abs(n) / 100
  if (yuan < 1000) return sign + yuan.toFixed(2).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')
  if (yuan < 10000) {
    const thousand = compactScaled(yuan / 1000)
    if (thousand < 10) return sign + thousand.toFixed(2).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1') + '千'
  }
  return sign + compactScaled(yuan / 10000).toFixed(2).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1') + '万'
}

function compactScaled(value) {
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2
  return Number(value.toFixed(digits))
}

/**
 * 整数千分位（爱心值是「个」，不是「分」，不能走 fen2yuan）
 * 75620 → '75,620'
 */
function groupInt(n) {
  const v = Math.round(Number(n) || 0);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 爱心值保留最多两位小数，整数不显示小数尾巴。 */
function groupLove(n) {
  const rounded = Math.round((Number(n) || 0) * 100) / 100;
  const [whole, decimal] = rounded.toFixed(2).split('.');
  const body = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decimal.replace(/0+$/, '') ? body + '.' + decimal.replace(/0+$/, '') : body;
}

module.exports = {
  fen2yuan,
  fen2wan,
  fen2compact,
  groupInt,
  groupLove,
};
