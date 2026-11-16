/**
 * 商品录入统一校验（运营端 / 小程序商家版共用）
 *
 * 背景（2026-11-16 实测）：
 *   - 商品名上限前后端不一致（前端 60、需求 30），超长被前端截断；
 *   - 违禁词零拦截，「最顶级第一包治百病」可直接入库；
 *   - 售价 9.999 被前端静默四舍五入成 10.00，且无金额上限；
 *   - 库存 1.5 被静默取整成 2、-1 变 0。
 *
 * 这里把所有「资金/库存/文案」的硬约束收在一处：路由层只调用，不再各写一套。
 */

const { bizError } = require('./http');
const bannedWords = require('./bannedWords');

const MAX_NAME_LEN = 30;
const MAX_DESC_LEN = 500;
const MAX_STOCK = 999999;
/** 售价上限（分）：默认 ¥999,999.99；商务/财务定新值后改环境变量即可 */
const MAX_PRICE_FEN = (function () {
  const n = Number(process.env.XZ_MAX_GOODS_PRICE_FEN);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 99999999;
})();

/** 没有数据快照时（单测/脚本）用默认词库兜底 */
const DEFAULT_ROWS = bannedWords.seedRows();

/**
 * 命中违禁词：优先读业务快照里的 `bannedWords` 集合（运营可增删启停），
 * 没有快照时用默认词库。返回 [{word, category, level}]。
 */
function findBannedHits(d, text) {
  // 兼容 findBannedHits(text) 单参调用（单测 / 旧调用点）
  if (text === undefined || typeof d === 'string') {
    text = d;
    d = null;
  }
  const data = (d && typeof d === 'object' && Array.isArray(d.bannedWords)) ? d : { bannedWords: DEFAULT_ROWS };
  return bannedWords.match(data, text);
}

/** 兼容旧调用：只返回命中词 */
function findBannedWords(d, text) {
  return findBannedHits(d, text).map(function (hit) { return hit.word; });
}

function bannedMessage(hits) {
  return '商品文案包含违禁词：' + hits.join('、') + '，请修改后再提交';
}

function blockWordsOf(d, text) {
  return findBannedHits(d, text)
    .filter(function (hit) { return hit.level === 'block'; })
    .map(function (hit) { return hit.word; });
}

/** 商品名：非空、≤30 字、无违禁词；返回 trim 后的值 */
function assertName(name, d) {
  const text = String(name == null ? '' : name).trim();
  if (!text) throw bizError(40030, '请填写商品名称');
  if (Array.from(text).length > MAX_NAME_LEN) {
    throw bizError(40030, '商品名称最多 ' + MAX_NAME_LEN + ' 个字');
  }
  const hits = blockWordsOf(d, text);
  if (hits.length) throw bizError(40030, bannedMessage(hits));
  return text;
}

/** 商品简介 / 规格名等文案：限长 + 违禁词 */
function assertText(text, label, maxLen, d) {
  const value = String(text == null ? '' : text).trim();
  if (!value) return '';
  const limit = Number(maxLen) || MAX_DESC_LEN;
  if (Array.from(value).length > limit) {
    throw bizError(40030, (label || '文案') + '最多 ' + limit + ' 个字');
  }
  const hits = blockWordsOf(d, value);
  if (hits.length) throw bizError(40030, bannedMessage(hits));
  return value;
}

/** 价格：整数分、>0、≤上限 */
function assertPriceFen(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw bizError(40030, '请填写商品价格');
  if (!Number.isInteger(n)) throw bizError(40030, '商品价格最多保留两位小数');
  if (n <= 0) throw bizError(40030, '商品价格必须大于 0');
  if (n > MAX_PRICE_FEN) {
    throw bizError(40030, '商品价格不能超过 ¥' + (MAX_PRICE_FEN / 100).toFixed(2));
  }
  return n;
}

/** 库存：非负整数、≤上限 */
function assertStock(value) {
  const n = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(n)) {
    throw bizError(40030, '请输入库存');
  }
  if (!Number.isInteger(n)) throw bizError(40030, '库存必须为整数');
  if (n < 0) throw bizError(40030, '库存不能为负数');
  if (n > MAX_STOCK) throw bizError(40030, '库存不能超过 ' + MAX_STOCK + ' 件');
  return n;
}

/** 整单校验（运营端）：名称、简介、规格名一起查违禁词 */
function assertGoodsText(input, d) {
  const name = assertName(input && input.name, d);
  const desc = assertText(input && input.description, '商品简介', MAX_DESC_LEN, d);
  const specs = Array.isArray(input && input.specs) ? input.specs : [];
  specs.forEach(function (spec) {
    assertText(spec, '规格名', MAX_NAME_LEN, d);
  });
  return { name: name, description: desc };
}

/**
 * 逐 SKU 校验（独立定价）：每一行都必须有合法价格与非负整数库存。
 * 返回原数组（已把数值归一为整数分/整数件），供 goodsSku.rebuild 使用。
 */
function assertSkuRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  list.forEach(function (row, index) {
    if (!row || typeof row !== 'object') {
      throw bizError(40030, '第 ' + (index + 1) + ' 个规格价格/库存不完整');
    }
    const price = assertPriceFen(row.priceFen !== undefined ? row.priceFen : row.price);
    const stock = assertStock(row.stock);
    row.priceFen = price;
    row.stock = stock;
  });
  return list;
}

module.exports = {
  MAX_NAME_LEN,
  MAX_DESC_LEN,
  MAX_STOCK,
  MAX_PRICE_FEN,
  findBannedHits,
  findBannedWords,
  blockWordsOf,
  assertName,
  assertText,
  assertPriceFen,
  assertStock,
  assertGoodsText,
  assertSkuRows,
};
