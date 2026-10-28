/**
 * 曝光位售卖（农户购买故事流推荐位）
 *
 * 业务口径（2026-10-28 与客户确认）：
 * - 卖家 = 已认证农户；按天/周/月购买；微信支付（当前演示支付）
 * - 位置 = 故事流固定推荐位（第 2/5/8 条故事之后），每位置同一时段只卖一单
 * - 流程 = 选位置/周期/商品 → 下单支付 → 运营审核素材 → 到点投放 → 到期自动下刊
 * - 展示必须带「推广」标识，避免与真实故事混淆
 *
 * 数据复用 exposures 表：ad=1 为购买单，ad=0 为运营手工穿插卡。
 */

const util = require('./util');
const adminRules = require('./adminRules');
const { bizError } = require('./http');

const CYCLE_DAYS = { day: 1, week: 7, month: 30 };
const CYCLE_TEXT = { day: '天', week: '周', month: '月' };
const DAY_MS = 86400000;

const STATUS = {
  PENDING_PAY: 0,
  PENDING_AUDIT: 1,
  LIVE: 2,
  REJECTED: 3,
  ENDED: 4,
};

const STATUS_TEXT = {
  0: '待支付',
  1: '待审核',
  2: '投放中',
  3: '已驳回',
  4: '已结束',
};

/** 三个固定推荐位；价格分（演示价，运营可后续改成配置表） */
const SLOTS = [
  { slot: 2, name: '第 2 条故事之后', priceDayFen: 1990, priceWeekFen: 9900, priceMonthFen: 29900 },
  { slot: 5, name: '第 5 条故事之后', priceDayFen: 2590, priceWeekFen: 12900, priceMonthFen: 39900 },
  { slot: 8, name: '第 8 条故事之后', priceDayFen: 1790, priceWeekFen: 8900, priceMonthFen: 26900 },
];

function slotOf(slot) {
  return SLOTS.filter(function (s) { return Number(s.slot) === Number(slot); })[0] || null;
}

function priceOf(slot, cycle) {
  const s = slotOf(slot);
  if (!s || !CYCLE_DAYS[cycle]) return 0;
  if (cycle === 'day') return s.priceDayFen;
  if (cycle === 'week') return s.priceWeekFen;
  return s.priceMonthFen;
}

function slotsView() {
  return SLOTS.map(function (s) {
    return {
      slot: s.slot,
      name: s.name,
      prices: {
        day: { fen: s.priceDayFen, text: yuan(s.priceDayFen) },
        week: { fen: s.priceWeekFen, text: yuan(s.priceWeekFen) },
        month: { fen: s.priceMonthFen, text: yuan(s.priceMonthFen) },
      },
    };
  });
}

function yuan(fen) {
  return (Number(fen || 0) / 100).toFixed(2);
}

function dateText(ms) {
  return ms ? util.formatTime(ms, 'YYYY-MM-DD') : '';
}

function todayStart() {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
}

function parseStartDate(s) {
  const txt = String(s || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(txt)) throw bizError(40070, '请选择开始日期');
  const p = txt.split('-').map(Number);
  const ms = new Date(p[0], p[1] - 1, p[2]).getTime();
  const today = todayStart();
  if (ms < today) throw bizError(40070, '开始日期不能早于今天');
  if (ms > today + 30 * DAY_MS) throw bizError(40070, '最多只能预订 30 天内的档期');
  return ms;
}

function isExpired(row, now) {
  return Number(row.endAt || 0) > 0 && Number(row.endAt) < (now || Date.now());
}

function viewOf(row, now) {
  const t = now || Date.now();
  let status = Number(row.status);
  if (status === STATUS.LIVE && isExpired(row, t)) status = STATUS.ENDED;
  return {
    id: row.id,
    orderNo: row.orderNo,
    farmerId: row.farmerId,
    shopName: row.shopName,
    slot: row.slot,
    slotName: (slotOf(row.slot) || {}).name || '',
    cycle: row.cycle,
    cycleText: CYCLE_TEXT[row.cycle] || '',
    amountFen: row.amountFen,
    amountText: yuan(row.amountFen),
    status: status,
    statusText: STATUS_TEXT[status] || '未知',
    title: row.title,
    image: row.image,
    goodsId: row.linkType === 'goods' ? Number(row.linkValue) || 0 : 0,
    startAt: row.startAt,
    endAt: row.endAt,
    startText: dateText(row.startAt),
    endText: dateText(row.endAt),
    payTimeText: row.payTime ? util.formatTime(row.payTime, 'YYYY-MM-DD HH:mm') : '',
    auditNote: row.auditNote || '',
    viewCount: Number(row.viewCount) || 0,
    clickCount: Number(row.clickCount) || 0,
    ctr: Number(row.viewCount) ? Number(((row.clickCount / row.viewCount) * 100).toFixed(1)) : null,
  };
}

/** 下单：校验档期冲突 + 商品归属，写一条待支付订单 */
function createOrder(d, farmer, q) {
  if (!farmer || Number(farmer.certStatus) !== 1) throw bizError(40030, '认证通过后才能购买曝光位');
  const slot = Number(q.slot);
  const cycle = String(q.cycle || '');
  if (!slotOf(slot)) throw bizError(40071, '推荐位不存在');
  if (!CYCLE_DAYS[cycle]) throw bizError(40071, '购买周期只能是天/周/月');

  const startAt = parseStartDate(q.startDate);
  const endAt = startAt + CYCLE_DAYS[cycle] * DAY_MS - 1;

  const goods = (d.goods || []).filter(function (g) {
    return Number(g.goodsId) === Number(q.goodsId) && Number(g.farmerId) === Number(farmer.farmerId);
  })[0];
  if (!goods) throw bizError(40071, '请选择自己名下的商品');
  if (Number(goods.status) !== 1) throw bizError(40071, '商品下架中，不能投放');

  const conflict = (d.exposures || []).some(function (x) {
    if (!x.ad) return false;
    if (Number(x.slot) !== slot) return false;
    if ([STATUS.PENDING_PAY, STATUS.PENDING_AUDIT, STATUS.LIVE].indexOf(Number(x.status)) === -1) return false;
    if (Number(x.status) === STATUS.LIVE && isExpired(x)) return false;
    return !(Number(x.endAt) < startAt || Number(x.startAt) > endAt);
  });
  if (conflict) throw bizError(40072, '该推荐位这个时段已被预订，请换位置或换日期');

  const maxId = (d.exposures || []).reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0);
  const row = {
    id: maxId + 1,
    farmerId: farmer.farmerId,
    shopName: farmer.name || '',
    slot: slot,
    orderNo: 'AD' + String(Date.now()).slice(-9) + String(slot),
    cycle: cycle,
    amountFen: priceOf(slot, cycle),
    status: STATUS.PENDING_PAY,
    payTime: 0,
    auditTime: 0,
    auditNote: '',
    ad: true,
    title: goods.name,
    image: goods.mainImage || '',
    linkType: 'goods',
    linkValue: String(goods.goodsId),
    sort: slot * 10,
    enabled: false,
    startAt: startAt,
    endAt: endAt,
    viewCount: 0,
    clickCount: 0,
    createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
    updateTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  };
  d.exposures.push(row);
  return viewOf(row);
}

function findMine(d, farmerId, orderNo) {
  return (d.exposures || []).filter(function (x) {
    return x.ad && Number(x.farmerId) === Number(farmerId) && String(x.orderNo) === String(orderNo);
  })[0];
}

/** 支付（当前为演示支付；接微信商户号后替换这一层即可） */
function pay(d, farmer, orderNo) {
  const row = findMine(d, farmer && farmer.farmerId, orderNo);
  if (!row) throw bizError(40401, '订单不存在');
  if (Number(row.status) !== STATUS.PENDING_PAY) throw bizError(40073, '订单当前状态不能支付');
  row.status = STATUS.PENDING_AUDIT;
  row.payTime = Date.now();
  row.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  adminRules.pushAdminMessage(
    d, 'content', '曝光位订单待审核',
    row.shopName + ' 购买了' + (slotOf(row.slot) || {}).name + '（' + CYCLE_TEXT[row.cycle] + '），请审核素材',
    '/content/exposure-orders'
  );
  return viewOf(row);
}

function myOrders(d, farmer) {
  const now = Date.now();
  const rows = (d.exposures || [])
    .filter(function (x) { return x.ad && Number(x.farmerId) === Number(farmer && farmer.farmerId); })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })
    .map(function (x) { return viewOf(x, now); });
  return { list: rows, total: rows.length };
}

function adminList(d, q) {
  const now = Date.now();
  let rows = (d.exposures || []).filter(function (x) { return x.ad; });
  if (q.status !== undefined && q.status !== '' && q.status !== null && String(q.status) !== 'all') {
    rows = rows.filter(function (x) { return String(viewOf(x, now).status) === String(q.status); });
  }
  if (q.slot) rows = rows.filter(function (x) { return Number(x.slot) === Number(q.slot); });
  rows = rows.sort(function (a, b) { return Number(b.id) - Number(a.id); });
  const page = require('./rules').paginate(rows, q.pageNum, q.pageSize || 20);
  page.list = page.list.map(function (x) { return viewOf(x, now); });
  return page;
}

/** 审核：通过=上刊；驳回=记录原因 */
function audit(d, admin, q) {
  const row = (d.exposures || []).filter(function (x) { return x.ad && Number(x.id) === Number(q.id); })[0];
  if (!row) throw bizError(40401, '订单不存在');
  if (Number(row.status) !== STATUS.PENDING_AUDIT) throw bizError(40074, '只有待审核订单可以审核');
  const pass = !!q.pass;
  const note = String(q.note || '').trim();
  if (!pass && note.length < 4) throw bizError(40075, '驳回必须填写原因（至少 4 个字）');

  row.status = pass ? STATUS.LIVE : STATUS.REJECTED;
  row.enabled = pass;
  row.auditTime = Date.now();
  row.auditNote = note;
  row.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');

  adminRules.writeOperationLog(
    d, admin, '曝光位管理', pass ? '审核通过' : '审核驳回',
    row.orderNo, row.title, { status: STATUS.PENDING_AUDIT }, { status: row.status, note: note }
  );
  return viewOf(row);
}

/** 当前可投放的付费卡（供故事流） */
function liveCards(d, now) {
  const t = now || Date.now();
  return (d.exposures || [])
    .filter(function (x) {
      return x.ad && Number(x.status) === STATUS.LIVE && x.enabled
        && (!x.startAt || Number(x.startAt) <= t) && (!x.endAt || Number(x.endAt) >= t);
    })
    .sort(function (a, b) { return Number(a.slot) - Number(b.slot); });
}

/** 故事流里的付费卡结构 */
function cardOf(row) {
  return {
    cardType: 'exposure',
    ad: true,
    adLabel: '推广',
    exposureId: row.id,
    title: row.title,
    image: row.image,
    linkType: row.linkType,
    linkValue: row.linkValue,
    slot: row.slot,
  };
}

module.exports = {
  CYCLE_DAYS, CYCLE_TEXT, STATUS, STATUS_TEXT, SLOTS,
  slotsView, priceOf, createOrder, pay, myOrders, adminList, audit, liveCards, cardOf, viewOf,
};
