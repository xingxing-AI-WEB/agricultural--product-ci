/**
 * 小程序商家版商品录入预检：与服务端 server/src/goodsValidation.js、
 * 运营端 admin/src/utils/goodsValidation.ts 同一套口径。
 */

const MAX_NAME_LEN = 30;
const MAX_PRICE_FEN = 99999999;
const MAX_STOCK = 999999;

const BANNED = [
  { category: '极限词', words: ['最好', '最佳', '最优', '最强', '最高级', '最低价', '第一', '顶级', '国家级', '世界级', '绝无仅有', '独一无二', '史无前例', '万能', '百分百', '100%有效'] },
  { category: '医疗功效', words: ['治疗', '治愈', '根治', '包治百病', '药效', '抗癌', '降血压', '降血糖', '增强免疫', '预防疾病', '疗效'] },
  { category: '站外导流', words: ['微信号', '加微信', '加V', 'QQ号', '联系方式', '扫码加', '私聊'] },
];

const BANNED_MAP = {};
BANNED.forEach(function (group) {
  group.words.forEach(function (word) { BANNED_MAP[word.toLowerCase()] = group.category; });
});

function findBannedWords(text, extraWords, includeDefaults) {
  const src = String(text == null ? '' : text);
  const lower = src.toLowerCase();
  const hits = [];
  if (includeDefaults !== false) {
    Object.keys(BANNED_MAP).forEach(function (word) {
      if (lower.indexOf(word) > -1 && hits.indexOf(word) < 0) hits.push(word);
    });
  }
  (extraWords || []).forEach(function (word) {
    const w = String(word || '').toLowerCase();
    if (w && lower.indexOf(w) > -1 && hits.indexOf(word) < 0) hits.push(word);
  });
  return hits;
}

function bannedMessage(hits) {
  return '商品文案包含违禁词：' + hits.join('、') + '，请修改后再提交';
}

function checkName(name, extraWords, includeDefaults) {
  const text = String(name == null ? '' : name).trim();
  if (!text) return '请填写商品名称';
  if (Array.from(text).length > MAX_NAME_LEN) return '商品名称最多 ' + MAX_NAME_LEN + ' 个字';
  const hits = findBannedWords(text, extraWords, includeDefaults);
  if (hits.length) return bannedMessage(hits);
  return '';
}

function parsePriceInput(input) {
  const text = String(input == null ? '' : input).trim();
  if (!text) return { ok: false, fen: 0, message: '请输入商品价格' };
  if (!/^\d+(\.\d+)?$/.test(text)) return { ok: false, fen: 0, message: '请输入正确的商品价格' };
  const parts = text.split('.');
  if (parts[1] && parts[1].length > 2) {
    return { ok: false, fen: 0, message: '商品价格最多保留两位小数' };
  }
  const fen = Math.round(Number(text) * 100);
  if (!Number.isFinite(fen)) return { ok: false, fen: 0, message: '请输入正确的商品价格' };
  if (fen <= 0) return { ok: false, fen: 0, message: '商品价格必须大于 0' };
  if (fen > MAX_PRICE_FEN) {
    return { ok: false, fen: 0, message: '商品价格不能超过 ¥' + (MAX_PRICE_FEN / 100).toFixed(2) };
  }
  return { ok: true, fen: fen, message: '' };
}

function parseStockInput(input) {
  const text = String(input == null ? '' : input).trim();
  if (!text) return { ok: false, value: 0, message: '请输入库存' };
  if (!/^\d+$/.test(text)) {
    if (/^-/.test(text)) return { ok: false, value: 0, message: '库存不能为负数' };
    return { ok: false, value: 0, message: '库存必须为整数' };
  }
  const n = Number(text);
  if (!Number.isSafeInteger(n)) return { ok: false, value: 0, message: '库存必须为整数' };
  if (n > MAX_STOCK) return { ok: false, value: 0, message: '库存不能超过 ' + MAX_STOCK + ' 件' };
  return { ok: true, value: n, message: '' };
}

module.exports = {
  MAX_NAME_LEN: MAX_NAME_LEN,
  MAX_PRICE_FEN: MAX_PRICE_FEN,
  MAX_STOCK: MAX_STOCK,
  BANNED: BANNED,
  findBannedWords: findBannedWords,
  checkName: checkName,
  parsePriceInput: parsePriceInput,
  parseStockInput: parseStockInput,
};
