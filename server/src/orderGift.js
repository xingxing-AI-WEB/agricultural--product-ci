/**
 * 买家奖励与破冰勋章触发（批次 G，2026-10-30 评审拍板）
 *
 * 三件事，全部幂等可重跑：
 *  ① 首单奖励：用户首笔「已完成」订单 → 爱心值 +100（FIRST_ORDER_LOVE，
 *     评审拍板 ×10 换算：原方案 1 元 = 1 值的 +10 → 现行汇率下的 +100）
 *     同时点亮用户勋章「初遇暖阳」。
 *     放 sweep 扫描而不是下单链路：订单状态推进（确认收货 / 演示自动履约）在 sweep，
 *     这里只认终态，避免「下单即发、退款照发」的漏洞；退款回收由 loveValue.revokeByOrder
 *     统一处理（FIRST_ORDER 已列入 REVOKABLE_TYPES）。
 *  ② 复购奖励：~~复用买货赠送系数（BUY_BONUS / buyLoveRateBp）~~
 *     **已下线**（2026-11-02）：买货全额返值等价 100% 返现，整条途径删除。
 *  ③ 残友首单勋章：某农户首笔「已完成」订单 → 点亮「开门迎客」。
 *
 * 每日暖心（daily_stay）不在这里：它由故事流 feed 路由触发（stayReward），
 * 与「关爱他一下」明确分离 —— care 红线：关爱不发爱心值；打开阅读是自己的行为，发。
 * 2026-11-02 起每日暖心积分**不可换零钱**（只能捐赠/公益时长），见 loveValue 的分桶说明。
 */

const loveValue = require('./loveValue');
const medal = require('./medal');
const notify = require('./notify');
const config = require('./config');
const { bizError } = require('./http');

const BIZ = config.BIZ;

/**
 * 模块加载时间：首单奖励只认本进程启动之后完成的订单。
 * 否则每次部署上线，所有存量用户的最早历史单都会被当作"首单"补发一遍奖励 ——
 * 补发与否是运营决策，不该是部署的副作用（与 sweep.js 的 STARTED_AT 同思路）。
 */
const INIT_TS = Date.now();

/** 用户是否已有更早的已完成订单（首单判定：只认终态，取消/退款不算） */
function firstDoneOrder(d, userId, orderNo, finishTime) {
  let earlier = false;
  (d.orders || []).forEach(function (o) {
    if (Number(o.userId) !== Number(userId)) return;
    if (o.status !== BIZ.enums.orderStatus.DONE) return;
    if (String(o.orderNo) === String(orderNo)) return;
    const base = Number(o.finishTime || o.receiveTime || 0);
    if (base && base < Number(finishTime)) earlier = true;
  });
  return !earlier;
}

/**
 * 扫描已完成订单发放奖励（幂等，sweep 定时调用）。
 * @returns {boolean} 本次是否有写入
 */
function runDue(d) {
  let changed = false;
  (d.orders || []).forEach(function (o) {
    if (o.status !== BIZ.enums.orderStatus.DONE) return;
    const base = Number(o.finishTime || o.receiveTime || 0);
    if (!base) return;

    // ① 首单奖励 + 初遇暖阳：只有首笔 DONE 单才发（老订单扫描靠 firstDoneOrder 判定）
    if (base >= INIT_TS && firstDoneOrder(d, o.userId, o.orderNo, base)) {
      const tx = loveValue.credit(d, {
        userId: o.userId,
        type: loveValue.TX_TYPE.FIRST_ORDER,
        amount: medal.FIRST_ORDER_LOVE,
        refNo: o.orderNo,
        remark: '首单奖励（订单 ' + o.orderNo + '）',
        notifyTitle: '首单奖励 爱心值 +' + medal.FIRST_ORDER_LOVE,
        notifyBody: '这是你的第一笔助残订单，订单 ' + o.orderNo + ' 的首单奖励 ' +
          medal.FIRST_ORDER_LOVE + ' 爱心值已入账。感谢你为残友家庭出的一份力。',
      });
      if (tx) changed = true;
      if (medal.grant(d, medal.GROUP.USER, o.userId, 'first-sun', o.orderNo)) changed = true;
    }

    // ③ 残友首单勋章（每户首笔 DONE 单；订单可能含多农户商品，按主农户记）
    const farmerId = Number(o.farmerId || 0) ||
      Number(((o.items || [])[0] || {}).farmerId || 0);
    if (farmerId && base >= INIT_TS && firstFarmerDoneOrder(d, farmerId, o.orderNo, base) &&
        medal.grant(d, medal.GROUP.FARMER, farmerId, 'open-door', o.orderNo)) {
      changed = true;
    }
  });
  // ④ 频次层 / 贡献层勋章（二期第一阶段）：全量统计 + 幂等，随 sweep 顺带跑
  if (medalSweep(d)) changed = true;
  return changed;
}

/** 该农户是否首笔 DONE 单（grant 幂等兜底，判定减少无谓调用） */
function firstFarmerDoneOrder(d, farmerId, orderNo, finishTime) {
  let earlier = false;
  (d.orders || []).forEach(function (o) {
    if (o.status !== BIZ.enums.orderStatus.DONE) return;
    if (String(o.orderNo) === String(orderNo)) return;
    const ofarmer = Number(o.farmerId || 0) ||
      Number(((o.items || [])[0] || {}).farmerId || 0);
    if (ofarmer !== Number(farmerId)) return;
    const base = Number(o.finishTime || o.receiveTime || 0);
    if (base && base < Number(finishTime)) earlier = true;
  });
  return !earlier;
}

/** 北京时区自然日（与 careValue 同口径） */
function shanghaiDate(ts) {
  return new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/** 昨天的自然日（连签判定用） */
function shanghaiYesterday(ts) {
  return shanghaiDate(Number(ts || Date.now()) - 24 * 3600 * 1000);
}

/**
 * 每日暖心：每天第一次打开故事流 +10；连续 7 天额外 +50。
 * 幂等键 = STAY-<uid>-<date> / STAY7-<uid>-<date>，同一天刷多少次 feed 都只发一次。
 * 连签判定查流水（daily_stay 收入）而不是另建集合 —— 账只有一处，判定就只有一处。
 */
function stayReward(d, userId, now) {
  const uid = Number(userId || 0);
  if (!uid) return null;
  const ts = Number(now || Date.now());
  const today = shanghaiDate(ts);

  const daily = loveValue.credit(d, {
    userId: uid,
    type: loveValue.TX_TYPE.DAILY_STAY,
    amount: medal.DAILY_STAY_LOVE,
    refNo: 'STAY-' + uid + '-' + today,
    remark: '每日暖心（' + today + '）',
    notifyTitle: '每日暖心 爱心值 +' + medal.DAILY_STAY_LOVE,
    notifyBody: '今天也来看残友的故事了，' + medal.DAILY_STAY_LOVE +
      ' 爱心值已入账（仅可用于捐赠/公益时长，不可换零钱）。连续签到每 7 天还有额外奖励。',
  });

  // 连续 7 天：昨天往前数 6 天每天都有 STAY 流水（含今天共 7 天）才加发一次。
  // 且**每 7 天最多一次**：近 6 天若已发过 STAY7，就跳过 —— 否则从第 7 天起每天都
  // 命中「前 6 天都有 STAY」，连签奖会变成每天 +50（2026-11-02 修复）。
  let streakBonus = null;
  if (daily) {
    let streak = true;
    let recentBonus = false;
    for (let i = 1; i <= 6; i++) {
      const day = shanghaiDate(ts - i * 24 * 3600 * 1000);
      const hit = (d.loveTransactions || []).some(function (t) {
        return Number(t.userId) === uid && t.type === loveValue.TX_TYPE.DAILY_STAY &&
          t.direction === 1 && String(t.refNo) === 'STAY-' + uid + '-' + day;
      });
      if (!hit) { streak = false; break; }
      recentBonus = recentBonus || (d.loveTransactions || []).some(function (t) {
        return Number(t.userId) === uid && String(t.refNo) === 'STAY7-' + uid + '-' + day;
      });
    }
    if (streak && !recentBonus) {
      streakBonus = loveValue.credit(d, {
        userId: uid,
        type: loveValue.TX_TYPE.DAILY_STAY,
        amount: medal.STAY_STREAK7_LOVE,
        refNo: 'STAY7-' + uid + '-' + today,
        remark: '连续 7 天暖心奖励（' + today + '）',
        notifyTitle: '连续 7 天 爱心值 +' + medal.STAY_STREAK7_LOVE,
        notifyBody: '你已连续 7 天来看残友的故事，额外 ' + medal.STAY_STREAK7_LOVE +
          ' 爱心值已入账（仅可用于捐赠/公益时长）。',
      });
    }
  }

  return { granted: !!daily, streakBonus: streakBonus ? streakBonus.amount : 0 };
}

/**
 * 分享勋章：首次分享（poster_share 等分享类埋点落库时）点亮「举手之劳」；
 * 累计 share/poster 类埋点 ≥ 20 次点亮「传声筒」（二期第一阶段）。
 * 防刷口径：只认登录用户的埋点（匿名 userId=0 不发）；
 * 计数型「分享得值」在第二期再开（需与佣金互斥规则一起上，见评审决策项 3）。
 * 传声筒计数直接从 trackEvents 统计（上限 1000 条，演示规模可接受；
 * 真要抗截断时再落独立计数器，不值得为它加一个集合同步点）。
 */
function shareMedal(d, userId, event) {
  const uid = Number(userId || 0);
  if (!uid) return;
  if (String(event || '').indexOf('share') < 0 && String(event || '').indexOf('poster') < 0) return;
  medal.grant(d, medal.GROUP.USER, uid, 'first-voice', String(event || '') + '-' + Date.now());
  const shares = (d.trackEvents || []).filter(function (x) {
    if (Number(x.userId) !== uid) return false;
    const e = String(x.event || '');
    return e.indexOf('share') > -1 || e.indexOf('poster') > -1;
  }).length;
  if (shares >= 20) {
    medal.grant(d, medal.GROUP.USER, uid, 'share-star', 'shares-' + shares);
  }
}

/* ------------------------------------------------------------------ */
/* 频次层 / 贡献层勋章扫描（二期第一阶段，随 sweep 幂等执行）            */
/* ------------------------------------------------------------------ */

/** 北京时区自然月 'YYYY-MM'（频次判定用） */
function shanghaiMonth(ts) {
  return shanghaiDate(ts).slice(0, 7);
}

/** 自然月回退：monthShift('2026-11', 2) = '2026-09'（不能用 ts-31d 硬减，跨月会跳月） */
function monthShift(ym, back) {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7)) - Number(back || 0);
  const ny = y + Math.floor((m - 1) / 12);
  const nm = ((m - 1) % 12 + 12) % 12 + 1;
  return ny + '-' + String(nm).padStart(2, '0');
}

/**
 * 频次层 / 贡献层勋章（口径与首单一致：只认 DONE 终态）：
 *  - 常客暖心   用户累计 DONE 订单 ≥ 5
 *  - 月度之约   用户最近连续 2 个自然月（含当月）都有 DONE 订单
 *  - 点灯人     用户累计捐赠 ≥ 1000 爱心值（donations.loveAmount 汇总；DONATE 不可撤回）
 *  - 稳步前行   农户累计 DONE 订单 ≥ 20
 *  - 自强之星   农户累计 DONE 订单 ≥ 100
 *  - 品牌店主   农户最近连续 3 个自然月每月都有 DONE 订单
 * 全量统计 + grant 幂等兜底：不存游标、可重跑；演示规模全量遍历可接受，
 * 数据量上来后再换增量（medals.refNo 已能存触发事实）。
 */
function medalSweep(d, now) {
  let changed = false;
  const thisMonth = shanghaiMonth(Number(now || Date.now()));

  const userStats = {};    // uid -> { count, months: {ym:true} }
  const farmerStats = {};  // fid -> { count, months: {ym:true} }
  (d.orders || []).forEach(function (o) {
    if (o.status !== BIZ.enums.orderStatus.DONE) return;
    const base = Number(o.finishTime || o.receiveTime || 0);
    if (!base) return;
    const month = shanghaiMonth(base);
    const uid = Number(o.userId || 0);
    if (uid) {
      const s = userStats[uid] || (userStats[uid] = { count: 0, months: {} });
      s.count += 1;
      s.months[month] = true;
    }
    const fid = Number(o.farmerId || 0) ||
      Number(((o.items || [])[0] || {}).farmerId || 0);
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
    if (s.count >= 5 &&
        medal.grant(d, medal.GROUP.USER, uid, 'regular-warm', 'orders-' + s.count)) changed = true;
    if (hasMonths(s, [thisMonth, monthShift(thisMonth, 1)]) &&
        medal.grant(d, medal.GROUP.USER, uid, 'month-keeper', 'months-' + thisMonth)) changed = true;
  });

  // 点灯人：捐赠全量汇总（donate 不可撤回，无需防负）
  const donateSum = {};
  (d.donations || []).forEach(function (x) {
    const uid = Number(x.userId || 0);
    if (!uid) return;
    donateSum[uid] = (donateSum[uid] || 0) + (Number(x.loveAmount) || 0);
  });
  Object.keys(donateSum).forEach(function (k) {
    if (donateSum[k] >= 1000 &&
        medal.grant(d, medal.GROUP.USER, Number(k), 'lamp-keeper', 'donate-' + donateSum[k])) changed = true;
  });

  Object.keys(farmerStats).forEach(function (k) {
    const fid = Number(k);
    const s = farmerStats[k];
    if (s.count >= 20 &&
        medal.grant(d, medal.GROUP.FARMER, fid, 'steadily', 'orders-' + s.count)) changed = true;
    if (s.count >= 100 &&
        medal.grant(d, medal.GROUP.FARMER, fid, 'strong-star', 'orders-' + s.count)) changed = true;
    if (hasMonths(s, [thisMonth, monthShift(thisMonth, 1), monthShift(thisMonth, 2)]) &&
        medal.grant(d, medal.GROUP.FARMER, fid, 'brand-keeper', 'months-' + thisMonth)) changed = true;
  });

  return changed;
}

module.exports = {
  runDue: runDue,
  stayReward: stayReward,
  shareMedal: shareMedal,
  medalSweep: medalSweep,
  firstDoneOrder: firstDoneOrder,
  shanghaiDate: shanghaiDate,
  shanghaiMonth: shanghaiMonth,
};
