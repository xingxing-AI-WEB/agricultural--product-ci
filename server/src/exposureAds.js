/**
 * 视频加热（原曝光位）。
 *
 * 2026-11-06 口径：
 * - 爱心值兑换后，直接提升该商家当前及活动期内全部视频的权重；
 * - 权重固定 3 倍，多笔权益不叠加；
 * - 不生成故事图片卡，不再审核素材，视频发布由短视频内容页负责；
 * - 同一商家禁止时间重叠的待支付/待生效/生效中订单。
 */

const util = require('./util');
const adminRules = require('./adminRules');
const loveValue = require('./loveValue');
const notify = require('./notify');
const settlementConfig = require('./settlementConfig');
const storyVideos = require('./storyVideos');
const exposureStatus = require('./exposureStatus');
const { claim } = require('./claim');
const { bizError } = require('./http');

const CYCLE_DAYS = { day: 1, week: 7, month: 30 };
const CYCLE_TEXT = { day: '1 天', week: '7 天', month: '30 天' };
const DAY_MS = 86400000;
const BOOST_WEIGHT = 3;

const STATUS = exposureStatus.STATUS;
const STATUS_TEXT = exposureStatus.STATUS_TEXT;

function cfg(d) {
  const c = settlementConfig.effective(d || {}, {}).config;
  return {
    day: Number(c.boostDayFen) || 1990,
    week: Number(c.boostWeekFen) || 9900,
    month: Number(c.boostMonthFen) || 29900,
    loveRate: Number(c.loveRate) || 10,
  };
}

function loveCostOf(fen, d) {
  return Math.max(0, Math.round(Number(fen || 0) * cfg(d).loveRate / 100));
}

function plansView(d) {
  const p = cfg(d);
  return Object.keys(CYCLE_DAYS).map(function (cycle) {
    return {
      cycle: cycle,
      cycleText: CYCLE_TEXT[cycle],
      days: CYCLE_DAYS[cycle],
      weight: BOOST_WEIGHT,
      fen: p[cycle],
      text: (p[cycle] / 100).toFixed(2),
      loveCost: loveCostOf(p[cycle], d),
    };
  });
}

function todayStart() {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
}

function parseStartDate(value) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw bizError(40070, '请选择开始日期');
  const parts = text.split('-').map(Number);
  const ms = new Date(parts[0], parts[1] - 1, parts[2]).getTime();
  const today = todayStart();
  if (ms < today) throw bizError(40070, '开始日期不能早于今天');
  if (ms > today + 30 * DAY_MS) throw bizError(40070, '最多只能预订 30 天内的档期');
  return ms;
}

const effectiveStatus = exposureStatus.effectiveStatus;

function viewOf(row, now) {
  const status = effectiveStatus(row, now);
  return {
    id: Number(row.id),
    orderNo: row.orderNo,
    farmerId: Number(row.farmerId),
    shopName: row.shopName || '',
    cycle: row.cycle,
    cycleText: CYCLE_TEXT[row.cycle] || '',
    weight: BOOST_WEIGHT,
    amountFen: Number(row.amountFen || 0),
    amountText: (Number(row.amountFen || 0) / 100).toFixed(2),
    payType: Number(row.payType || 2),
    loveCost: Number(row.loveCost || 0),
    lovePaidWelfare: Number(row.lovePaidWelfare || 0),
    lovePaidCash: Number(row.lovePaidCash || 0),
    status: status,
    statusText: STATUS_TEXT[status] || '未知',
    startAt: Number(row.startAt || 0),
    endAt: Number(row.endAt || 0),
    startText: row.startAt ? util.formatTime(row.startAt, 'YYYY-MM-DD') : '',
    endText: row.endAt ? util.formatTime(row.endAt, 'YYYY-MM-DD') : '',
    payTimeText: row.payTime ? util.formatTime(row.payTime, 'YYYY-MM-DD HH:mm') : '',
    cancelNote: row.auditNote || row.cancelNote || '',
    viewCount: Number(row.viewCount || 0),
    clickCount: Number(row.clickCount || 0),
    ctr: Number(row.viewCount) ? Number(((Number(row.clickCount || 0) / Number(row.viewCount)) * 100).toFixed(1)) : null,
  };
}

function assertHasPublishedVideo(d, farmerId) {
  /*
   * 2026-11-26（code-review 修复）：P3 把「已发布」提升为显式 status=published，
   * 老写法 `status===READY && enabled` 在迁移后永远为 false ——
   * 视频加热下单被 40071 全部拦住。改用领域层统一判定（含旧数据兼容）。
   */
  const has = storyVideos.rowsOf(d).some(function (v) {
    return Number(v.farmerId) === Number(farmerId) && storyVideos.isPublished(v);
  });
  if (!has) throw bizError(40071, '请先发布至少一条该商家的视频');
}

function createOrder(d, farmer, input) {
  if (!farmer || Number(farmer.certStatus) !== 1) {
    throw bizError(40030, '认证通过后才能购买视频加热');
  }
  const cycle = String(input && input.cycle || '');
  if (!CYCLE_DAYS[cycle]) throw bizError(40071, '加热周期只能是天/周/月');
  assertHasPublishedVideo(d, farmer.farmerId);
  const startAt = parseStartDate(input && input.startDate);
  const endAt = startAt + CYCLE_DAYS[cycle] * DAY_MS - 1;
  const conflict = (d.exposures || []).some(function (row) {
    if (!row.ad || Number(row.farmerId) !== Number(farmer.farmerId)) return false;
    if ([STATUS.PENDING_PAY, STATUS.SCHEDULED, STATUS.LIVE].indexOf(effectiveStatus(row)) === -1) {
      return false;
    }
    return !(Number(row.endAt || 0) < startAt || Number(row.startAt || 0) > endAt);
  });
  if (conflict) throw bizError(40072, '该商家已有时间重叠的视频加热订单');
  const p = cfg(d);
  const amountFen = p[cycle];
  const maxId = (d.exposures || []).reduce(function (m, x) {
    return Math.max(m, Number(x.id) || 0);
  }, 0);
  const row = {
    id: maxId + 1,
    farmerId: Number(farmer.farmerId),
    shopName: farmer.name || '',
    slot: 0,
    orderNo: 'BH' + util.genOrderNo(),
    cycle: cycle,
    amountFen: amountFen,
    payType: 2,
    loveCost: loveCostOf(amountFen, d),
    status: STATUS.PENDING_PAY,
    payTime: 0,
    auditTime: 0,
    auditNote: '',
    ad: true,
    title: '',
    image: '',
    linkType: 'none',
    linkValue: '',
    sort: 0,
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
    return x.ad && Number(x.farmerId) === Number(farmerId) &&
      String(x.orderNo) === String(orderNo);
  })[0] || null;
}

function payEntitlement(d, farmer, orderNo) {
  const row = findMine(d, farmer && farmer.farmerId, orderNo);
  if (!row) throw bizError(40401, '订单不存在');
  const current = effectiveStatus(row);
  if (current !== STATUS.PENDING_PAY) throw bizError(40073, '订单当前状态不能支付');
  const uid = Number(farmer.userId || 0);
  if (!uid) throw bizError(40030, '当前农户未绑定小程序账号，无法用爱心值支付');
  const loveCost = Math.max(0, Number(row.loveCost || 0));
  const acc = loveValue.findAccount(d, uid);
  const balance = acc ? Number(acc.balance) : 0;
  const gift = Math.max(0, loveValue.giftBalanceOf(d, uid));
  const welfare = Math.max(0, loveValue.welfareBalanceOf(d, uid));
  const cash = Math.max(0, balance - gift - welfare);
  const useWelfare = Math.min(loveCost, welfare);
  const useCash = loveCost - useWelfare;
  if (useCash > cash) {
    throw bizError(40072, '爱心值不足：可用公益积分 ' + welfare + '、可兑爱心值 ' + cash +
      '，本次需 ' + loveCost);
  }
  return { row: row, uid: uid, useWelfare: useWelfare, useCash: useCash };
}

async function pay(d, farmer, orderNo) {
  const checked = payEntitlement(d, farmer, orderNo);
  const target = Number(checked.row.startAt) <= Date.now() ? STATUS.LIVE : STATUS.SCHEDULED;
  await claim({
    table: 'exposures',
    pk: 'id',
    id: checked.row.id,
    expect: 'status = 0',
    set: { status: target },
    conflictCode: 40073,
    conflictMessage: '订单已被处理，请刷新',
  });
  checked.row.status = target;
  checked.row.payTime = Date.now();
  checked.row.lovePaidWelfare = checked.useWelfare;
  checked.row.lovePaidCash = checked.useCash;
  checked.row.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  if (checked.useWelfare > 0) {
    loveValue.debit(d, {
      userId: checked.uid,
      type: loveValue.TX_TYPE.EXPOSURE,
      bucket: 'welfare',
      amount: checked.useWelfare,
      refNo: checked.row.orderNo,
      remark: '视频加热（公益积分）',
    });
  }
  if (checked.useCash > 0) {
    loveValue.debit(d, {
      userId: checked.uid,
      type: loveValue.TX_TYPE.EXPOSURE,
      bucket: 'cash',
      amount: checked.useCash,
      refNo: checked.row.orderNo,
      remark: '视频加热（可兑爱心值）',
    });
  }
  adminRules.pushAdminMessage(
    d, 'content', '视频加热订单已支付',
    checked.row.shopName + ' · ' + CYCLE_TEXT[checked.row.cycle] + ' · ' +
      (target === STATUS.LIVE ? '已生效，视频权重 3 倍' : '等待开始日期生效'),
    '/content/exposure-orders',
    'exposure-paid-admin:' + checked.row.orderNo
  );
  // 付费农户本人也要收到站内信，否则扣了爱心值却看不到生效结果
  notify.push(
    d, checked.uid, notify.TYPE.ORDER,
    target === STATUS.LIVE ? '视频加热已生效' : '视频加热订单已支付',
    '订单 ' + checked.row.orderNo + ' · ' + CYCLE_TEXT[checked.row.cycle] + ' · ' +
      (target === STATUS.LIVE
        ? '已生效，店铺全部已发布视频权重提升为 3 倍。'
        : '已支付，将在开始日期自动生效。'),
    { noticeKey: 'exposure-paid:' + checked.row.orderNo, scope: 'merchant' }
  );
  return viewOf(checked.row);
}

function myOrders(d, farmer) {
  const now = Date.now();
  const rows = (d.exposures || [])
    .filter(function (x) { return x.ad && Number(x.farmerId) === Number(farmer && farmer.farmerId); })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })
    .map(function (x) { return viewOf(x, now); });
  return { list: rows, total: rows.length, boostWeight: BOOST_WEIGHT };
}

function adminList(d, query) {
  const q = query || {};
  const now = Date.now();
  let rows = (d.exposures || []).filter(function (x) { return x.ad; });
  if (q.status !== undefined && q.status !== '' && q.status !== null && String(q.status) !== 'all') {
    rows = rows.filter(function (x) {
      return String(effectiveStatus(x, now)) === String(q.status);
    });
  }
  const keyword = String(q.keyword || '').trim();
  if (keyword) {
    rows = rows.filter(function (x) {
      return String(x.shopName || '').indexOf(keyword) > -1 ||
        String(x.orderNo || '').indexOf(keyword) > -1;
    });
  }
  rows.sort(function (a, b) { return Number(b.id) - Number(a.id); });
  const page = require('./rules').paginate(rows, q.pageNum, q.pageSize || 20);
  page.list = page.list.map(function (x) { return viewOf(x, now); });
  return page;
}

async function cancel(d, admin, input) {
  const row = (d.exposures || []).filter(function (x) {
    return x.ad && Number(x.id) === Number(input && input.id);
  })[0];
  if (!row) throw bizError(40401, '加热订单不存在');
  const from = effectiveStatus(row);
  if ([STATUS.CANCELLED, STATUS.ENDED].indexOf(from) > -1) {
    throw bizError(40073, '订单已经结束');
  }
  await claim({
    table: 'exposures',
    pk: 'id',
    id: row.id,
    expect: 'status = ' + Number(row.status),
    set: { status: STATUS.CANCELLED },
    conflictCode: 40073,
    conflictMessage: '订单已被其他操作变更，请刷新',
  });
  const note = String(input && input.note || '运营取消视频加热').slice(0, 128);
  row.status = STATUS.CANCELLED;
  row.enabled = false;
  row.auditNote = note;
  row.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  if (from === STATUS.SCHEDULED || from === STATUS.LIVE) {
    const farmer = storyVideos.farmerOf(d, row.farmerId);
    const uid = Number(farmer && farmer.userId || 0);
    const welfare = Number(row.lovePaidWelfare || 0);
    const cash = Number(row.lovePaidCash || 0);
    if (uid && welfare > 0) {
      loveValue.credit(d, {
        userId: uid, type: loveValue.TX_TYPE.EXPOSURE_REFUND, bucket: 'welfare',
        amount: welfare, refNo: row.orderNo + ':refund:welfare',
        remark: '视频加热取消，退回公益积分',
        scope: 'merchant',
      });
    }
    if (uid && cash > 0) {
      loveValue.credit(d, {
        userId: uid, type: loveValue.TX_TYPE.EXPOSURE_REFUND, bucket: 'cash',
        amount: cash, refNo: row.orderNo + ':refund:cash',
        remark: '视频加热取消，退回可兑爱心值',
        scope: 'merchant',
      });
    }
  }
  adminRules.writeOperationLog(
    d, admin, '视频加热', '取消订单', row.orderNo, row.shopName,
    { status: from }, { status: row.status, note: note }
  );
  return viewOf(row);
}

module.exports = {
  CYCLE_DAYS,
  CYCLE_TEXT,
  STATUS,
  STATUS_TEXT,
  BOOST_WEIGHT,
  plansView,
  createOrder,
  pay,
  myOrders,
  adminList,
  cancel,
  effectiveStatus,
  viewOf,
};
