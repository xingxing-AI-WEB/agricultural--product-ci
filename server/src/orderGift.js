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
const settlementConfig = require('./settlementConfig');
const { bizError } = require('./http');

const BIZ = config.BIZ;

function farmerUserIdOf(d, farmerId) {
  const fid = Number(farmerId || 0);
  if (!fid) return 0;
  const farmer = (d.farmers || []).filter(function (f) {
    return Number(f.farmerId) === fid;
  })[0] || (d.farmerSelf && Number(d.farmerSelf.farmerId) === fid ? d.farmerSelf : null);
  return Number(farmer && farmer.userId || 0);
}

/** 点亮勋章并通知持有人；已点亮（grant 返回 null）不重复发消息 */
function grantMedal(d, kind, holderId, code, refNo, userId) {
  const rec = medal.grant(d, kind, holderId, code, refNo);
  if (!rec) return null;
  const uid = Number(userId || 0);
  const def = medal.medalOf(code);
  if (uid && def) {
    notify.push(
      d, uid, notify.TYPE.ORDER,
      '勋章已点亮：' + def.name,
      (def.desc || '获得新勋章') + '，可在勋章墙查看。',
      { noticeKey: 'medal:' + code + ':' + Number(holderId || 0) }
    );
  }
  return rec;
}

/** First completed order is evaluated from persisted DONE orders, independent of process uptime. */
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

    // ① 初遇暖阳勋章：只有首笔 DONE 单才发（老订单扫描靠 firstDoneOrder 判定）
    //    2026-11-03 客户拍板：**首单奖励爱心值停发**（+100 取消）——「我的爱心」页
    //    不应再出现首单奖励流水；勋章照常点亮，作为「第一次帮助残友家庭」的纪念。
    //    历史已发的流水保留在库里（文案映射 loveValue 仍在，老流水不至于渲染成乱码）。
    if (firstDoneOrder(d, o.userId, o.orderNo, base)) {
      if (grantMedal(d, medal.GROUP.USER, o.userId, 'first-sun', o.orderNo, o.userId)) changed = true;
    }

    // ③ 残友首单勋章（每户首笔 DONE 单；订单可能含多农户商品，按主农户记）
    const farmerId = Number(o.farmerId || 0) ||
      Number(((o.items || [])[0] || {}).farmerId || 0);
    if (farmerId && firstFarmerDoneOrder(d, farmerId, o.orderNo, base) &&
        grantMedal(d, medal.GROUP.FARMER, farmerId, 'open-door', o.orderNo, farmerUserIdOf(d, farmerId))) {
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
  // 1105 会议：签到/连签金额进后台配置；未配置时回退代码常量（老环境兼容）
  const cfg = settlementConfig.effective(d, {}).config;
  const dailyLove = Number(cfg.dailyStayLove);
  const streakLove = Number(cfg.stayStreak7Love);
  const dailyAmount = Number.isFinite(dailyLove) ? dailyLove : medal.DAILY_STAY_LOVE;
  const streakAmount = Number.isFinite(streakLove) ? streakLove : medal.STAY_STREAK7_LOVE;

  const daily = loveValue.credit(d, {
    userId: uid,
    type: loveValue.TX_TYPE.DAILY_STAY,
    amount: dailyAmount,
    refNo: 'STAY-' + uid + '-' + today,
    remark: '每日暖心（' + today + '）',
    notifyTitle: '每日暖心 爱心值 +' + dailyAmount,
    notifyBody: '今天也来看残友的故事了，' + dailyAmount +
      ' 爱心值已入账（仅可用于捐赠，不可换零钱）。连续签到每 7 天还有额外奖励。',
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
        amount: streakAmount,
        refNo: 'STAY7-' + uid + '-' + today,
        remark: '连续 7 天暖心奖励（' + today + '）',
        notifyTitle: '连续 7 天 爱心值 +' + streakAmount,
        notifyBody: '你已连续 7 天来看残友的故事，额外 ' + streakAmount +
          ' 爱心值已入账（仅可用于捐赠）。',
      });
    }
  }

  return {
    granted: !!daily,
    amount: daily ? dailyAmount : 0,
    streakBonus: streakBonus ? streakBonus.amount : 0,
  };
}

/**
 * 分享勋章：首次分享（poster_share 等分享类埋点落库时）点亮「举手之劳」；
 * 累计 share/poster 类埋点 ≥ 20 次点亮「传声筒」（二期第一阶段）。
 * 防刷口径：只认登录用户的埋点（匿名 userId=0 不发）；
 * 计数型「分享得值」在第二期再开（需与佣金互斥规则一起上，见评审决策项 3）。
 * 传声筒计数直接从 trackEvents 统计（上限 1000 条，演示规模可接受；
 * 真要抗截断时再落独立计数器，不值得为它加一个集合同步点）。
 */
/**
 * 计入「分享」的埋点事件。
 * 不能只判断事件名里有没有 share：medal_share 是分享勋章墙本身，
 * 把它算进来会出现「点分享勋章墙 → 点亮分享勋章」的循环。
 */
const SHARE_EVENTS = ['story_share', 'stall_share', 'poster_share'];

function isShareEvent(event) {
  return SHARE_EVENTS.indexOf(String(event || '')) > -1;
}

/**
 * @param {number} [totalShares] 历史分享次数（含本次 batch）；不传时回退到当前快照的 trackEvents
 */
function shareMedal(d, userId, event, totalShares) {
  const uid = Number(userId || 0);
  if (!uid || !isShareEvent(event)) return;
  medal.grant(d, medal.GROUP.USER, uid, 'first-voice', String(event || '') + '-' + Date.now());
  let shares = Number(totalShares);
  if (!Number.isFinite(shares) || shares < 1) {
    shares = (d.trackEvents || []).filter(function (x) {
      return Number(x.userId) === uid && isShareEvent(x.event);
    }).length;
  }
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
        grantMedal(d, medal.GROUP.USER, uid, 'regular-warm', 'orders-' + s.count, uid)) changed = true;
    if (hasMonths(s, [thisMonth, monthShift(thisMonth, 1)]) &&
        grantMedal(d, medal.GROUP.USER, uid, 'month-keeper', 'months-' + thisMonth, uid)) changed = true;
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
        grantMedal(d, medal.GROUP.USER, Number(k), 'lamp-keeper', 'donate-' + donateSum[k], Number(k))) changed = true;
  });

  Object.keys(farmerStats).forEach(function (k) {
    const fid = Number(k);
    const s = farmerStats[k];
    const uid = farmerUserIdOf(d, fid);
    if (s.count >= 20 &&
        grantMedal(d, medal.GROUP.FARMER, fid, 'steadily', 'orders-' + s.count, uid)) changed = true;
    if (s.count >= 100 &&
        grantMedal(d, medal.GROUP.FARMER, fid, 'strong-star', 'orders-' + s.count, uid)) changed = true;
    if (hasMonths(s, [thisMonth, monthShift(thisMonth, 1), monthShift(thisMonth, 2)]) &&
        grantMedal(d, medal.GROUP.FARMER, fid, 'brand-keeper', 'months-' + thisMonth, uid)) changed = true;
  });

  return changed;
}

module.exports = {
  runDue: runDue,
  stayReward: stayReward,
  SHARE_EVENTS: SHARE_EVENTS,
  isShareEvent: isShareEvent,
  shareMedal: shareMedal,
  medalSweep: medalSweep,
  firstDoneOrder: firstDoneOrder,
  shanghaiDate: shanghaiDate,
  shanghaiMonth: shanghaiMonth,
};
