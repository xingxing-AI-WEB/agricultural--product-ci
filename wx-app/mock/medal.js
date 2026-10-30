/**
 * 勋章 Mock（批次 G）：与 server/src/medal.js + orderGift.js 同口径的演示实现。
 * mock 下订单确认收货（order/confirm）、分享埋点（track.js onTrackEvent）
 * 会走到这里点亮勋章；勋章墙数据由 /api/mp/medal/list 返回。
 */

const util = require('../utils/util');

const MEDALS = [
  { code: 'first-sun', group: 'user', name: '初遇暖阳', icon: 'sun', active: true, condition: '完成第一笔助残订单', desc: '你的第一笔订单，已让一位残友多了一份收入。' },
  { code: 'regular-warm', group: 'user', name: '常客暖心', icon: 'heart', active: true, condition: '累计下单 5 笔', desc: '陪伴是最长情的告白。' },
  { code: 'month-keeper', group: 'user', name: '月度之约', icon: 'calendar', active: true, condition: '连续 2 个月都有下单', desc: '每个月，都记得回来看看。' },
  { code: 'share-star', group: 'user', name: '传声筒', icon: 'share', active: true, condition: '累计分享 20 次', desc: '让更多人听见残友的故事。' },
  { code: 'invite-heart', group: 'user', name: '引路人', icon: 'users', active: false, condition: '邀请新用户首单 3 人', desc: '你把朋友带进了这片善意。' },
  { code: 'lamp-keeper', group: 'user', name: '点灯人', icon: 'sun', active: true, condition: '累计捐赠 1000 爱心值', desc: '你点亮的不只是勋章。' },
  { code: 'first-voice', group: 'sharer', name: '举手之劳', icon: 'share', active: true, condition: '第一次把残友故事分享出去', desc: '转发也是助力，你的分享正在被听见。' },
  { code: 'stall-open', group: 'sharer', name: '小摊开张', icon: 'gift', active: false, condition: '开通我的小摊并完成首笔分享订单', desc: '善意开始流动。' },
  { code: 'warm-messenger', group: 'sharer', name: '暖心使者', icon: 'shield', active: false, condition: '累计带单 10 笔', desc: '你是残友与用户之间的桥。' },
  { code: 'love-envoy', group: 'sharer', name: '爱心大使', icon: 'star', active: false, condition: '累计带单 50 笔', desc: '一个人影响一群人。' },
  { code: 'open-door', group: 'farmer', name: '开门迎客', icon: 'leaf', active: true, condition: '收到第一笔来自平台的订单', desc: '第一位顾客推开了你的店门。' },
  { code: 'steadily', group: 'farmer', name: '稳步前行', icon: 'trending-up', active: true, condition: '累计成交 20 单', desc: '每一单都是踏实的脚印。' },
  { code: 'strong-star', group: 'farmer', name: '自强之星', icon: 'award', active: true, condition: '累计成交 100 单', desc: '把日子过成别人眼里的光。' },
  { code: 'brand-keeper', group: 'farmer', name: '品牌店主', icon: 'award', active: true, condition: '连续 3 个月稳定出货', desc: '值得被推荐给更多人。' },
];

const GROUP_TEXT = { user: '爱心用户', sharer: '爱心推销员', farmer: '残友创业者' };

function medalsOf(d) {
  if (!d.medals) d.medals = [];
  return d.medals;
}

function grantedOf(d, kind, id, code) {
  const key = kind + ':' + id;
  return medalsOf(d).some(function (x) { return x.code === code && x.holderKey === key; });
}

function grant(d, kind, id, code, refNo) {
  const def = MEDALS.filter(function (m) { return m.code === code; })[0];
  if (!def) return null;
  const hid = Number(id || 0);
  if (!hid) return null;
  if (grantedOf(d, kind, hid, code)) return null;
  const rec = {
    id: medalsOf(d).reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0) + 1,
    code: code, holderKind: kind, holderId: hid, holderKey: kind + ':' + hid,
    refNo: String(refNo || ''),
    grantedAt: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  };
  medalsOf(d).push(rec);
  return rec;
}

/** 订单完成：首单点亮「初遇暖阳」+ 残友首单「开门迎客」+ 频次层扫描（mock 只在 confirm 时调用，天然单笔） */
function onOrderDone(d, order) {
  if (!order) return;
  grant(d, 'user', order.userId, 'first-sun', order.orderNo);
  const farmerId = Number(order.farmerId || 0) || Number(((order.items || [])[0] || {}).farmerId || 0);
  if (farmerId) grant(d, 'farmer', farmerId, 'open-door', order.orderNo);
  sweep(d);
}

/** 分享埋点：点亮「举手之劳」+ 传声筒累计（≥20 次） */
function onShare(d, userId, event) {
  const uid = Number(userId || 0);
  if (!uid) return;
  const ev = String(event || '');
  if (ev.indexOf('share') < 0 && ev.indexOf('poster') < 0) return;
  grant(d, 'user', uid, 'first-voice', ev);
  const shares = (d.trackEvents || []).filter(function (x) {
    if (Number(x.userId) !== uid) return false;
    const e = String(x.event || '');
    return e.indexOf('share') > -1 || e.indexOf('poster') > -1;
  }).length;
  if (shares >= 20) grant(d, 'user', uid, 'share-star', 'shares-' + shares);
}

/** 勋章墙 */
function listOf(d, userId, farmerId) {
  const groups = ['user', 'sharer', 'farmer'].map(function (g) {
    return {
      group: g,
      groupText: GROUP_TEXT[g],
      medals: MEDALS.filter(function (m) { return m.group === g; }).map(function (m) {
        const kind = g === 'farmer' ? 'farmer' : 'user';
        const hid = g === 'farmer' ? Number(farmerId || 0) : Number(userId || 0);
        const mine = hid ? medalsOf(d).filter(function (x) {
          return x.code === m.code && x.holderKey === kind + ':' + hid;
        })[0] : null;
        const wins = medalsOf(d).filter(function (x) { return x.code === m.code; });
        const denom = g === 'farmer'
          ? (d.farmers || []).length + (d.farmerSelf ? 1 : 0)
          : (d.user ? 1 : 0) + 1;
        const percent = denom > 0 && wins.length ? Math.round((wins.length / denom) * 10000) / 100 : 0;
        return {
          code: m.code, group: m.group, name: m.name, icon: m.icon,
          desc: m.desc, condition: m.condition, active: !!m.active,
          granted: !!mine, grantedAt: mine ? mine.grantedAt : '',
          holderCount: wins.length,
          percentText: wins.length ? ('仅 ' + percent.toFixed(2) + '% 拥有') : '',
        };
      }),
    };
  });
  let granted = 0;
  groups.forEach(function (g) { g.medals.forEach(function (m) { if (m.granted) granted++; }); });
  return { groups: groups, grantedCount: granted, totalCount: MEDALS.length };
}

/** 北京时区自然月（与 server/orderGift.js medalSweep 同口径） */
function shanghaiMonth(ts) {
  const t = Number(ts || Date.now());
  return new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 7);
}

/** 自然月回退（不能用 ts-31d 硬减，跨月会跳月） */
function monthShift(ym, back) {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7)) - Number(back || 0);
  const ny = y + Math.floor((m - 1) / 12);
  const nm = ((m - 1) % 12 + 12) % 12 + 1;
  return ny + '-' + String(nm).padStart(2, '0');
}

/**
 * 频次层 / 贡献层勋章（二期第一阶段，与 server medalSweep 同口径）：
 * 常客暖心 ≥5 单 / 月度之约连续 2 月 / 点灯人捐赠 ≥1000 / 
 * 稳步前行 ≥20 单 / 自强之星 ≥100 单 / 品牌店主连续 3 月出货。
 * 订单只认 DONE（status 3）终态，grant 幂等可重跑。
 */
function sweep(d) {
  if (!d) return;
  const thisMonth = shanghaiMonth(Date.now());
  const userStats = {};
  const farmerStats = {};
  (d.orders || []).forEach(function (o) {
    if (Number(o.status) !== 3) return;
    const base = Number(o.finishTime || o.receiveTime || 0);
    if (!base) return;
    const month = shanghaiMonth(base);
    const uid = Number(o.userId || 0);
    if (uid) {
      const s = userStats[uid] || (userStats[uid] = { count: 0, months: {} });
      s.count += 1;
      s.months[month] = true;
    }
    const fid = Number(o.farmerId || 0) || Number(((o.items || [])[0] || {}).farmerId || 0);
    if (fid) {
      const s = farmerStats[fid] || (farmerStats[fid] = { count: 0, months: {} });
      s.count += 1;
      s.months[month] = true;
    }
  });
  function hasMonths(s, months) {
    return months.every(function (m) { return s && s.months[m]; });
  }
  Object.keys(userStats).forEach(function (k) {
    const uid = Number(k);
    const s = userStats[k];
    if (s.count >= 5) grant(d, 'user', uid, 'regular-warm', 'orders-' + s.count);
    if (hasMonths(s, [thisMonth, monthShift(thisMonth, 1)])) grant(d, 'user', uid, 'month-keeper', 'months-' + thisMonth);
  });
  const donateSum = {};
  (d.donations || []).forEach(function (x) {
    const uid = Number(x.userId || 0);
    if (uid) donateSum[uid] = (donateSum[uid] || 0) + (Number(x.loveAmount) || 0);
  });
  Object.keys(donateSum).forEach(function (k) {
    if (donateSum[k] >= 1000) grant(d, 'user', Number(k), 'lamp-keeper', 'donate-' + donateSum[k]);
  });
  Object.keys(farmerStats).forEach(function (k) {
    const fid = Number(k);
    const s = farmerStats[k];
    if (s.count >= 20) grant(d, 'farmer', fid, 'steadily', 'orders-' + s.count);
    if (s.count >= 100) grant(d, 'farmer', fid, 'strong-star', 'orders-' + s.count);
    if (hasMonths(s, [thisMonth, monthShift(thisMonth, 1), monthShift(thisMonth, 2)])) grant(d, 'farmer', fid, 'brand-keeper', 'months-' + thisMonth);
  });
}

module.exports = {
  MEDALS: MEDALS,
  grant: grant,
  grantedOf: grantedOf,
  onOrderDone: onOrderDone,
  onShare: onShare,
  sweep: sweep,
  listOf: listOf,
};
