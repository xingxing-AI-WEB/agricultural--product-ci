/**
 * 违禁词库（运营可维护）
 *
 * 2026-11-16 实测：「最顶级第一包治百病」可直接入库。原方案要求词库落表，
 * 这里把默认词、分类、级别、启停与增删改查集中到 `banned_words` 集合。
 *
 * 口径：
 *   - level=block：命中直接拒绝保存；
 *   - level=warn ：只提示，不阻断（给运营留误报空间）；
 *   - 匹配大小写不敏感；单字「最」不进默认词库，避免误伤「最新鲜」。
 */

const util = require('./util');
const { bizError } = require('./http');

const CATEGORIES = ['极限词', '医疗功效', '站外导流', '其他违规'];
const LEVELS = ['block', 'warn'];

const DEFAULTS = [
  // 极限词（广告法第九条）
  ['最好', '极限词'], ['最佳', '极限词'], ['最优', '极限词'], ['最强', '极限词'],
  ['最高级', '极限词'], ['最低价', '极限词'], ['第一', '极限词'], ['顶级', '极限词'],
  ['国家级', '极限词'], ['世界级', '极限词'], ['绝无仅有', '极限词'], ['独一无二', '极限词'],
  ['史无前例', '极限词'], ['万能', '极限词'], ['百分百', '极限词'], ['100%有效', '极限词'],
  // 医疗功效
  ['治疗', '医疗功效'], ['治愈', '医疗功效'], ['根治', '医疗功效'], ['包治百病', '医疗功效'],
  ['药效', '医疗功效'], ['抗癌', '医疗功效'], ['降血压', '医疗功效'], ['降血糖', '医疗功效'],
  ['增强免疫', '医疗功效'], ['预防疾病', '医疗功效'], ['疗效', '医疗功效'],
  // 站外导流
  ['微信号', '站外导流'], ['加微信', '站外导流'], ['加V', '站外导流'],
  ['QQ号', '站外导流'], ['联系方式', '站外导流'], ['扫码加', '站外导流'], ['私聊', '站外导流'],
];

function rowsOf(d) {
  if (!d.bannedWords) d.bannedWords = [];
  return d.bannedWords;
}

function seedRows() {
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  return DEFAULTS.map(function (row, index) {
    return {
      id: index + 1,
      word: row[0],
      category: row[1],
      level: 'block',
      enabled: 1,
      createTime: now,
      updateTime: now,
    };
  });
}

function view(row) {
  return {
    id: Number(row.id),
    word: row.word,
    category: row.category || '其他违规',
    level: row.level === 'warn' ? 'warn' : 'block',
    enabled: Number(row.enabled) === 0 ? 0 : 1,
    createTime: row.createTime || '',
    updateTime: row.updateTime || '',
  };
}

function nextId(d) {
  const max = rowsOf(d).reduce(function (m, row) { return Math.max(m, Number(row.id) || 0); }, 0);
  d.seq = d.seq || {};
  d.seq.bannedWord = Math.max(Number(d.seq.bannedWord || 0), max) + 1;
  return d.seq.bannedWord;
}

function normalizeWord(text) {
  const word = String(text == null ? '' : text).trim();
  if (!word) throw bizError(40030, '请输入违禁词');
  if (Array.from(word).length > 32) throw bizError(40030, '违禁词最多 32 个字');
  return word;
}

function save(d, input, admin) {
  const src = input || {};
  const id = Number(src.id || 0);
  const word = normalizeWord(src.word);
  const category = CATEGORIES.indexOf(src.category) > -1 ? src.category : '其他违规';
  const level = src.level === 'warn' ? 'warn' : 'block';
  const enabled = src.enabled === 0 || src.enabled === '0' || src.enabled === false ? 0 : 1;
  const rows = rowsOf(d);
  const dup = rows.filter(function (row) {
    return row.word.toLowerCase() === word.toLowerCase() && Number(row.id) !== id;
  })[0];
  if (dup) throw bizError(40030, '「' + word + '」已在词库中');
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  if (id) {
    const row = rows.filter(function (r) { return Number(r.id) === id; })[0];
    if (!row) throw bizError(40400, '违禁词不存在');
    row.word = word;
    row.category = category;
    row.level = level;
    row.enabled = enabled;
    row.updateTime = now;
    return view(row);
  }
  const row = {
    id: nextId(d),
    word: word,
    category: category,
    level: level,
    enabled: enabled,
    createTime: now,
    updateTime: now,
  };
  rows.unshift(row);
  return view(row);
}

function remove(d, id) {
  const rows = rowsOf(d);
  const index = rows.findIndex(function (row) { return Number(row.id) === Number(id); });
  if (index < 0) throw bizError(40400, '违禁词不存在');
  rows.splice(index, 1);
  return { ok: true, id: Number(id) };
}

function list(d, query) {
  const q = query || {};
  let rows = rowsOf(d).slice();
  if (q.keyword) {
    const kw = String(q.keyword).trim().toLowerCase();
    rows = rows.filter(function (row) { return String(row.word).toLowerCase().indexOf(kw) > -1; });
  }
  if (q.category && q.category !== 'all') rows = rows.filter(function (row) { return row.category === q.category; });
  if (q.level && q.level !== 'all') rows = rows.filter(function (row) { return row.level === q.level; });
  if (String(q.enabled) === '1') rows = rows.filter(function (row) { return Number(row.enabled) !== 0; });
  if (String(q.enabled) === '0') rows = rows.filter(function (row) { return Number(row.enabled) === 0; });
  rows.sort(function (a, b) { return Number(b.id) - Number(a.id); });
  const pageNum = Math.max(1, Math.floor(Number(q.pageNum) || 1));
  const pageSize = Math.min(500, Math.max(1, Math.floor(Number(q.pageSize) || 20)));
  const start = (pageNum - 1) * pageSize;
  return {
    list: rows.slice(start, start + pageSize).map(view),
    total: rows.length,
    pageNum: pageNum,
    pageSize: pageSize,
    hasMore: start + pageSize < rows.length,
  };
}

/** 启用中的词（供保存校验与前端预检） */
function enabledRows(d) {
  return rowsOf(d).filter(function (row) { return Number(row.enabled) !== 0; });
}

/** 匹配文本：返回命中项（同词去重，优先 block） */
function match(d, text) {
  const src = String(text == null ? '' : text).toLowerCase();
  if (!src) return [];
  const hits = [];
  const seen = {};
  enabledRows(d).forEach(function (row) {
    const word = String(row.word || '').toLowerCase();
    if (!word || src.indexOf(word) === -1) return;
    const key = word;
    const level = row.level === 'warn' ? 'warn' : 'block';
    if (seen[key]) {
      if (level === 'block') seen[key].level = 'block';
      return;
    }
    const hit = { word: row.word, category: row.category || '其他违规', level: level };
    seen[key] = hit;
    hits.push(hit);
  });
  return hits;
}

function blockHits(d, text) {
  return match(d, text).filter(function (hit) { return hit.level === 'block'; });
}

module.exports = {
  CATEGORIES,
  LEVELS,
  DEFAULTS,
  rowsOf,
  seedRows,
  view,
  save,
  remove,
  list,
  enabledRows,
  match,
  blockHits,
};
