/**
 * 爱心值账户与流水（T5）
 *
 * 单轨口径下的唯一可变现资产（2026-10-26 拍板、2026-10-27 二次确认）：
 * 推广员拿到的**只有爱心值**，佣金池份额不发现金，解冻时按金额 × 汇率（默认 10：1）计入，
 * 爱心值保留两位小数；
 * 想用钱走「换零钱」这一个出口，**不是零钱 + 爱心值同时发**。
 *
 * 计入时机（与佣金同步解冻，避免回冲）：
 *   ① 卖货佣金       —— 佣金记录冻结期满（确认收货 + T+N）时按本人份额计入
 *   ② 推荐奖励       —— 直属上级的份额同样在冻结期满时计入，来源类型单列
 *   ③ 自购抵扣       —— **不再计入**（2026-10-27 拍板）：抵扣额就是佣金池那一份钱，
 *                      下单时已经以「少付现金」的形式给过买家，再记一遍爱心值等于同一份钱付两次
 *                      （付 80 拿回 20，等于 4 折）。自购也不再有任何额外积分途径
 *                      （买货赠送已于 2026-11-02 下线）。
 *                      `TX_TYPE.SELF_DEDUCT` 与历史流水保留，只读展示，不再新增。
 *   ④ 买货赠送       —— **已下线**（2026-11-02）：买货全额返值等价于 100% 返现，
 *                      可被「买→返→换→再买」循环套利，整条途径删除；历史流水保留只读。
 *
 * 积分分桶（2026-11-02 拍板）：
 *   - **签到积分（daily_stay）不可换零钱**，只能用于捐赠 / 公益时长；
 *   - 佣金、推荐奖励、首单奖励仍是可兑积分，换零钱只动这一部分；
 *   - 不新增账户字段：按流水重放「签到积分余额」——赠出/时长优先消耗签到积分，
 *     规则固定且可重算，避免 MySQL 加列与历史数据迁移。
 *
 * 现金出口只有一个：**换零钱**（批次 3，见本文档下半部分），且只能兑换可兑部分；
 * 非现金出口是爱心捐赠与公益时长，签到积分优先走这两个出口。
 * 兑换单 `love_exchanges` 是主表，爱心值流水只是它的账务投影 ——
 * 流水只记「扣了多少」，记不下打款状态、通道单号、拒绝原因，也记不下「钱到底付了没」。
 *
 * 硬约束：
 *   - 退款 / 售后置为失效（status=3）的佣金永不产生爱心值（扫描时直接跳过）
 *   - **退款要回收已发放的爱心值**（客户 2026-10-26 拍板，取代旧「已发放不回冲」）：
 *     回收不改历史流水，只追加一条 `refund_reverse` 的支出流水，审计链完整可追
 *   - 幂等键 = (userId, type, refNo)：同一单同一来源只入账一次、只回收一次
 *   - 余额 = 累计发放 − 累计消耗，任何写操作后都能对平（verify 可核对）
 *
 * 换算快照：流水记下入账当时的汇率与基数金额，事后改汇率不影响已入账记录；
 * 兑换单同样定格 `love_rate`，提交时的汇率说了算，之后调汇率不动已提交的单。
 */

const config = require('./config');
const rules = require('./rules');
const util = require('./util');
const notify = require('./notify');
const settlementConfig = require('./settlementConfig');
// 商家身份判定（P0 自捐拦截用）：唯一入口在 merchantIdentity，这里只消费不重复实现，
// 否则「谁是店主」的口径一旦分叉，自捐拦截就会漏人（见 merchantIdentity.js 头注释）。
const merchantIdentity = require('./merchantIdentity');
// 风控事件落库：拦截必须留痕 + 通知运营，口径收口在 riskEvents 模块内
const riskEvents = require('./riskEvents');
const { claim } = require('./claim');
const { bizError } = require('./http');

const BIZ = config.BIZ;

/** 流水来源/去向类型 */
const TX_TYPE = {
  COMMISSION: 'commission',      // 卖货佣金（直接推广员本人份额）
  REFERRAL: 'referral',          // 推荐奖励（直属上级份额）
  SELF_DEDUCT: 'self_deduct',    // 自购抵扣额计入
  BUY_BONUS: 'buy_bonus',        // 买货赠送（已下线 2026-11-02，仅历史流水分支展示）
  FIRST_ORDER: 'first_order',    // 首单奖励（批次 G：勋章体系评审拍板 2026-10-30，固定 100 值）
  DAILY_STAY: 'daily_stay',      // 每日打开故事（+10 / 天，连续 7 天额外 +50；独立于「关爱」——care 红线：关爱不发值）
  EXCHANGE: 'exchange',          // 兑换消耗（去向）
  EXCHANGE_REFUND: 'exchange_refund', // 兑换被拒退回（收入，把扣掉的还回去）
  REFUND_REVERSE: 'refund_reverse', // 退款回收（把已发放的收回）
  DONATE: 'donate',              // 捐赠消耗（F 批次，不可撤回）
  DURATION: 'duration',          // 公益时长兑换消耗（F 批次，审核通过时扣）
  DONATION_INCOME_CASH: 'donation_income_cash', // 农户收到的现金来源捐赠（可兑）
  DONATION_INCOME_GIFT: 'donation_income_gift', // 农户收到的签到积分捐赠（公益桶）
  EXPOSURE: 'exposure',          // 爱心值兑换曝光位（去向）
  EXPOSURE_REFUND: 'exposure_refund', // 曝光位审核驳回退回爱心值（收入）
  ORDER_DEDUCT: 'order_deduct',  // 下单使用可兑爱心值抵扣货款（去向）
  ORDER_DEDUCT_REFUND: 'order_deduct_refund', // 订单取消/退款退回抵扣爱心值（收入）
  ADMIN_GRANT: 'admin_grant',    // 运营手动发放（仅超管；测试/客服补偿，计入可兑桶）
  EXPIRE: 'expire',              // 到期失效（L8：按「批次先进先出」扣减已到期爱心值）
};

const TX_TYPE_TEXT = {
  commission: '卖货佣金',
  referral: '推荐奖励',
  self_deduct: '自购抵扣',
  buy_bonus: '买货赠送',
  first_order: '首单奖励',
  daily_stay: '每日暖心',
  exchange: '兑换消耗',
  exchange_refund: '兑换退回',
  refund_reverse: '退款回收',
  donate: '爱心捐赠',
  duration: '公益时长',
  donation_income_cash: '爱心捐赠收入',
  donation_income_gift: '公益积分收入',
  exposure: '视频加热',
  exposure_refund: '视频加热退回',
  order_deduct: '购物抵扣',
  order_deduct_refund: '购物抵扣退回',
  admin_grant: '运营发放',
  expire: '到期失效',
};

/*
 * C 端文案：与运营端台账分开两套。
 *
 * 原型 v2 的硬红线——卖货人端全站不得出现「佣金 / 返利 / 代理 / 上级 / 团队」，
 * 这些词出现一次就是将来被认定传销的书面证据。运营端台账仍用「佣金」因为那是
 * 内部对账口径，C 端一律说成「回馈」。
 */
const TX_TYPE_TEXT_MP = {
  commission: '卖货回馈',
  referral: '推荐奖励',
  self_deduct: '自购抵扣',
  buy_bonus: '购货赠送',
  first_order: '首单奖励',
  daily_stay: '每日暖心',
  exchange: '换零钱',
  exchange_refund: '换零钱退回',
  refund_reverse: '退款收回',
  donate: '爱心捐赠',
  duration: '公益时长',
  donation_income_cash: '爱心捐赠到账',
  donation_income_gift: '公益积分到账',
  exposure: '视频加热',
  exposure_refund: '视频加热退回',
  order_deduct: '购物抵扣',
  order_deduct_refund: '购物抵扣退回',
  admin_grant: '平台赠送',
  expire: '到期失效',
};

/** 可被退款回收的来源类型（兑换消耗 / 兑换退回不在其列，它们由兑换单自己管） */
const REVOKABLE_TYPES = [TX_TYPE.COMMISSION, TX_TYPE.REFERRAL, TX_TYPE.SELF_DEDUCT, TX_TYPE.BUY_BONUS, TX_TYPE.FIRST_ORDER];

/**
 * 兑换单状态机
 *   0 待打款 → 1 已打款（终态）
 *           → 2 已拒绝（终态，爱心值原额退回）
 * 只有 0 能被处理，其余再点一次都是 40077 —— 打款是资金动作，不能重放。
 */
const EXCHANGE_STATUS = { PENDING: 0, PAID: 1, REJECTED: 2 };
const EXCHANGE_STATUS_TEXT = ['待打款', '已打款', '已拒绝'];

/*
 * 收款方式（2026-11-13 补）：
 * 换零钱是平台真金白银打给个人，运营必须知道「打给谁、打到哪」。
 * 此前系统只收金额、不收账户，后台只有一串 userId —— 兑换单永远打不出去。
 */
const PAYEE_TYPE = { WECHAT: 'wechat', BANK: 'bank' };
const PAYEE_TYPE_TEXT = { wechat: '微信', bank: '银行卡' };

/**
 * 方向：1 收入 / -1 支出。回收也是「支出」而不是负数冲正 —— 入账那条流水原样留着。
 * 余额正常应 ≥ 0；被回收扣成负数属异常，由 verify() 报出来。
 */
const DIRECTION = { IN: 1, OUT: -1 };

const DIRECTION_TEXT = { 1: '收入', '-1': '支出' };

/** 捐赠优先消耗签到积分。
 * 2026-11-05 客户拍板收紧：签到积分**只能捐赠** —— 公益时长与兑换一样只动可兑部分。
 * 历史时长流水（2026-11-05 前）按旧规「时长也优先扣签到」重放，见 bucketsFrom。 */
const GIFT_FIRST_SPEND_TYPES = [TX_TYPE.DONATE];

/** 新口径生效时间：此前的时长兑换流水按旧规（gift-first）重放，保证老账户重放可平 */
const DURATION_CASH_ONLY_SINCE = '2026-11-05';

/* ---------------- 爱心值有效期（L8） ---------------- */

/**
 * 哪些入账会「过期」。
 *
 * 只对**奖励型可兑收入**设有效期：卖货佣金 / 推荐奖励 / 首单奖励 / 平台赠送。
 * 不设有效期的：
 *   - 签到积分、公益积分（gift/welfare 桶）—— 本来就是只能捐赠的情感资产，
 *     给它们设过期会让用户的捐赠账莫名缩水；
 *   - 捐赠收入（donation_income_cash）—— 别人捐给农户的钱，不能到期没收；
 *   - 各种「退回」（换零钱驳回、加热取消、抵扣退回）—— 那是把用户自己的钱还回去，
 *     还回去的钱再设个新有效期等于二次伤害。
 */
const EXPIRING_TYPES = [
  TX_TYPE.COMMISSION, TX_TYPE.REFERRAL, TX_TYPE.FIRST_ORDER, TX_TYPE.ADMIN_GRANT,
];

/** 该流水是否属于「可兑桶」（bucket 为空的老流水按旧规则：非签到即现金） */
function isCashBucket(t) {
  if (!t) return false;
  if (t.bucket === 'cash') return true;
  if (t.bucket === 'gift' || t.bucket === 'welfare') return false;
  return t.type !== TX_TYPE.DAILY_STAY;
}

/**
 * 入账时定格到期时间（毫秒）；返回 0 = 永久有效。
 * 运营把「有效期天数」改为 0 之后，**新入账**立刻不再过期；已入账的仍按当时查到的
 * expireAt 走完自己的生命周期 —— 与汇率快照同一个原则：入账时口径说了算。
 */
function expireAtOf(type, bucket, d, now, explicit) {
  if (Number(explicit) > 0) return Number(explicit);
  if (EXPIRING_TYPES.indexOf(type) === -1) return 0;
  if (bucket && bucket !== 'cash') return 0;
  const cfg = settlementConfig.effective(d, {}).config;
  const days = settlementConfig.daysOf(cfg.loveExpireDays, 0);
  if (!(days > 0)) return 0;
  return Number(now || Date.now()) + days * 24 * 3600 * 1000;
}

/**
 * 某用户的「现金桶批次表」：按时间正序重放，返回每个入账批次的剩余可兑数量。
 *
 * 为什么要批：
 *   有效期是**按笔**的，不是按总余额。用户先花掉哪一笔决定哪一笔还会过期。
 *   统一口径 = 先进先出：支出（换零钱/捐赠/抵扣/退款回收/到期扣除）先冲最老的批次。
 *   这样「余额 = 未过期批次之和」，用户看到的总余额与到期扣减不会自相矛盾。
 *
 * @returns {Array<{txId:number, amount:number, remaining:number, expireAt:number, createTime:string}>}
 */
function cashBatchesOf(list) {
  const sorted = (list || []).slice().sort(function (a, b) {
    const ta = txTimeKey(a);
    const tb = txTimeKey(b);
    if (ta !== tb) return ta < tb ? -1 : 1;
    return Number(a.id || 0) - Number(b.id || 0);
  });
  const batches = [];
  sorted.forEach(function (t) {
    const amount = roundLove(t.amount);
    if (!(amount > 0)) return;
    if (Number(t.direction) === DIRECTION.IN) {
      if (!isCashBucket(t)) return;
      batches.push({
        txId: Number(t.id || 0),
        amount: amount,
        remaining: amount,
        expireAt: Number(t.expireAt || 0),
        createTime: String(t.createTime || ''),
      });
      return;
    }
    // 到期扣除是「定向」扣某一批：运营改了有效期天数后，新批次可能比老批次先到期，
    // 这时按 FIFO 冲老批次会把「没过期的老批次」当成被扣掉 —— 所以到期流水的 refNo
    // 固定为 EXP-<批次txId>，重放时直接销对应那一批的剩余量（其它支出口仍按 FIFO）。
    if (t.type === TX_TYPE.EXPIRE) {
      const m = /^EXP-(\d+)$/.exec(String(t.refNo || ''));
      const target = m ? batches.filter(function (b) { return b.txId === Number(m[1]); })[0] : null;
      if (target) target.remaining = roundLove(Math.max(0, target.remaining - amount));
      return;
    }
    // 支出：先冲最老的批次（FIFO）。到期扣除也走这条路径：
    // 它自己就是一条支出，天然把对应批次的剩余量冲掉。
    // 但只对「动现金桶」的支出做 FIFO：gift / welfare 桶的支出（捐赠、公益时长、
    // 曝光）不碰现金桶余额，把它们的金额也拿来冲批次会把可兑余额算少。
    if (t.bucket === 'gift' || t.bucket === 'welfare') return;
    let left = amount;
    for (let i = 0; i < batches.length && left > 0; i += 1) {
      if (batches[i].remaining <= 0) continue;
      const used = Math.min(batches[i].remaining, left);
      batches[i].remaining = roundLove(batches[i].remaining - used);
      left = roundLove(left - used);
    }
  });
  return batches;
}

/**
 * 到期扣除（L8）：把已到期批次的剩余量写成 `expire` 支出流水。
 *
 * 幂等：同一批次只扣一次，判重键 = refNo `EXP-<批次txId>`（用 hasTx 查 type=expire）。
 * 重复扫描时该批次在前面的重放里已被扣成剩余 0，且 hasTx 也拦住。
 *
 * @returns {{count:number, amount:number}} 本次新扣的笔数与总爱心值
 */
function expireDue(d, now) {
  const t = Number(now || Date.now());
  const result = { count: 0, amount: 0 };
  const byUser = {};
  txsOf(d).forEach(function (tx) {
    const uid = Number(tx.userId || 0);
    if (!uid) return;
    (byUser[uid] = byUser[uid] || []).push(tx);
  });
  Object.keys(byUser).forEach(function (key) {
    const userId = Number(key);
    const batches = cashBatchesOf(byUser[key]);
    batches.forEach(function (b) {
      if (!(b.expireAt > 0) || b.expireAt > t) return;      // 未到期
      if (!(b.remaining > 0)) return;                        // 已用完/已扣过
      const refNo = 'EXP-' + b.txId;
      if (hasTx(d, userId, TX_TYPE.EXPIRE, refNo)) return;   // 幂等
      const acc = accountOf(d, userId);
      const amount = b.remaining;
      // 只扣「还剩的」：已经花掉的部分不再追扣。按 FIFO 重放保证批次剩余量之和
      // ≤ 可兑余额，正常不会扣成负数；万一脏数据越界，账不平由 verify() 报出来，
      // 这里不静默钳 0（否则 余额 = 累计发放 − 累计消耗 的恒等式会断）。
      acc.balance = roundLove(Number(acc.balance || 0) - amount);
      acc.totalOut = roundLove(Number(acc.totalOut || 0) + amount);
      acc.version = Number(acc.version || 0) + 1;
      acc.updateTime = nowText(t);
      d.seq.loveTx = (d.seq.loveTx || 0) + 1;
      const outTx = {
        id: d.seq.loveTx,
        userId: userId,
        type: TX_TYPE.EXPIRE,
        typeText: TX_TYPE_TEXT[TX_TYPE.EXPIRE],
        direction: DIRECTION.OUT,
        directionText: DIRECTION_TEXT[-1],
        amount: amount,
        bucket: 'cash',
        balanceAfter: acc.balance,
        baseFen: 0,
        loveRate: 0,
        refNo: refNo,
        remark: '爱心值到期（批次 #' + b.txId + '，' + String(b.createTime || '').slice(0, 10) + ' 入账）',
        createTime: nowText(t),
      };
      txsOf(d).unshift(outTx);
      result.count += 1;
      result.amount = roundLove(result.amount + amount);
      notify.push(
        d, userId, notify.TYPE.FUND,
        '爱心值到期  -' + amount,
        '你有 ' + amount + ' 爱心值到期未使用，已自动失效。' +
          '爱心值有效期为下单/奖励入账起算，记得及时在「我的爱心」里兑换或捐赠。',
        { noticeKey: 'love-expire:' + b.txId }
      );
    });
  });
  return result;
}

/**
 * 临期查询：给 C 端「即将到期」提示与 sweep 的到期前提醒用。
 *
 * @returns {{expiring:number, nextExpireAt:number, remindDays:number, expireDays:number}}
 */
function expiringOf(d, userId, now) {
  const t = Number(now || Date.now());
  const cfg = settlementConfig.effective(d, {}).config;
  const expireDays = settlementConfig.daysOf(cfg.loveExpireDays, 0);
  const remindDays = settlementConfig.daysOf(cfg.loveExpireRemindDays, 0);
  const out = { expiring: 0, nextExpireAt: 0, remindDays: remindDays, expireDays: expireDays };
  if (!(remindDays > 0)) return out;
  const mine = txsOf(d).filter(function (x) { return Number(x.userId) === Number(userId); });
  const until = t + remindDays * 24 * 3600 * 1000;
  cashBatchesOf(mine).forEach(function (b) {
    if (!(b.expireAt > 0)) return;
    if (b.remaining <= 0) return;
    if (b.expireAt <= t) return;            // 已到期，等 sweep 扣
    if (b.expireAt > until) return;
    out.expiring = roundLove(out.expiring + b.remaining);
    if (!out.nextExpireAt || b.expireAt < out.nextExpireAt) out.nextExpireAt = b.expireAt;
  });
  return out;
}

/**
 * 临期提醒（L8）：给「N 天内将到期」的每一笔批次推一条站内信。
 *
 * 幂等：notify.push 的 noticeKey = love-expire-soon:<批次txId>，同一批次只推一次；
 * 提醒过的批次如果后来被花掉一部分，提示里的数字是当时快照，不追改（不重复打扰）。
 *
 * @returns {{count:number, users:number}}
 */
function remindExpiring(d, now) {
  const t = Number(now || Date.now());
  const cfg = settlementConfig.effective(d, {}).config;
  const remindDays = settlementConfig.daysOf(cfg.loveExpireRemindDays, 0);
  const out = { count: 0, users: 0 };
  if (!(remindDays > 0)) return out;
  const until = t + remindDays * 24 * 3600 * 1000;
  const byUser = {};
  txsOf(d).forEach(function (tx) {
    const uid = Number(tx.userId || 0);
    if (!uid) return;
    (byUser[uid] = byUser[uid] || []).push(tx);
  });
  Object.keys(byUser).forEach(function (key) {
    const userId = Number(key);
    let sent = 0;
    cashBatchesOf(byUser[key]).forEach(function (b) {
      if (!(b.expireAt > 0) || b.expireAt <= t || b.expireAt > until) return;
      if (!(b.remaining > 0)) return;
      const day = String(b.expireAt).slice(0, 10);
      const msg = notify.push(
        d, userId, notify.TYPE.FUND,
        '爱心值即将到期  ' + b.remaining,
        '你有 ' + b.remaining + ' 爱心值将在 ' + util.formatTime(b.expireAt, 'YYYY-MM-DD') +
          ' 到期，记得在「我的爱心」里及时兑换或捐赠。',
        { noticeKey: 'love-expire-soon:' + b.txId }
      );
      if (msg) { out.count += 1; sent += 1; }
      void day;
    });
    if (sent) out.users += 1;
  });
  return out;
}

/** 爱心值保留两位小数，避免佣金拆分后不足 1 个的部分被整数取整吞掉。 */
function roundLove(value) {
  const n = Number(value || 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function loveEquals(a, b) {
  return Math.abs(roundLove(a) - roundLove(b)) < 0.005;
}

/**
 * 按权重把 totalFen 精确拆成若干份整数分（最大余数法）。
 *
 * 为什么不能用「各段各自 Math.round、cash 取残差」：
 *   每段独立四舍五入会各自进位，进位之和可以超过 totalFen，
 *   残差段被 Math.max(0, ...) 钳成 0 后，其余段仍是进位后的值 ——
 *   分段之和 > totalFen，下游用它倒挤 platformFen 就会算出负数。
 *   实测（loveRate=52、捐 7 个 = 暖心值 1 + 公益积分 6）：
 *   amountFen=13，giftFen=2 + welfareFen=12 = 14 → platformFen=-1，平台倒贴。
 *
 * 最大余数法保证：Σ返回 == totalFen，且每份 ≥ 0、按权重比例分配。
 *
 * @param {number} totalFen 待分配的总分（必须是非负整数）
 * @param {number[]} weights 各项权重（爱心值个数，和为 amount；全 0 时按均分）
 * @returns {number[]} 与 weights 等长的整数分数组
 */
function splitFenByWeights(totalFen, weights) {
  const total = Math.max(0, Math.round(Number(totalFen) || 0));
  const n = weights.length;
  if (!n) return [];
  const w = weights.map(function (x) {
    const v = Number(x) || 0;
    return v > 0 ? v : 0;
  });
  let sumW = w.reduce(function (a, b) { return a + b; }, 0);
  // 权重全为 0：总额无法按比例分，直接落到最后一段（通常是 cash）
  if (!(sumW > 0)) {
    const out = w.map(function () { return 0; });
    out[n - 1] = total;
    return out;
  }
  const raw = w.map(function (x) { return total * x / sumW; });
  const floors = raw.map(function (x) { return Math.floor(x); });
  let used = floors.reduce(function (a, b) { return a + b; }, 0);
  let remain = total - used;
  // 余数按小数部分从大到小补，保证 Σ == total
  const order = raw.map(function (x, i) {
    return { i: i, frac: x - Math.floor(x) };
  }).sort(function (a, b) {
    if (b.frac !== a.frac) return b.frac - a.frac;
    return a.i - b.i;
  });
  let k = 0;
  while (remain > 0 && k < order.length * 2) {
    floors[order[k % order.length].i] += 1;
    remain -= 1;
    k += 1;
  }
  void sumW;
  return floors;
}

function txTimeKey(t) {
  return String((t && t.createTime) || '');
}

/**
 * 按流水重放三个桶（可兑 / 签到仅捐赠 / 农户公益）
 *
 * 规则（2026-11-06）：
 *   - 新流水带 `bucket`：gift / cash / welfare，按字段精确落桶；
 *   - 老流水无 bucket：签到进 gift，佣金等进 cash；
 *   - 捐赠：新流水按 bucket 扣；老流水 gift-first 再 cash；
 *   - 兑换/新规时长只动 cash；老数据里旧规则允许扣 gift，仍按旧规兜底；
 *   - welfare 是「别人捐给农户的签到积分」，只能买曝光/公益，不可提现。
 *
 * @returns {{cash:number, gift:number, welfare:number}}
 */
function bucketsFrom(list) {
  const sorted = (list || []).slice().sort(function (a, b) {
    const ta = txTimeKey(a);
    const tb = txTimeKey(b);
    if (ta !== tb) return ta < tb ? -1 : 1;
    return Number(a.id || 0) - Number(b.id || 0);
  });
  let cash = 0;
  let gift = 0;
  let welfare = 0;
  sorted.forEach(function (t) {
    const amount = roundLove(t.amount);
    if (!(amount > 0)) return;
    // Number() 兜底：老数据 direction 可能是字符串 '1'，严格比较会把收入算成支出
    if (Number(t.direction) === DIRECTION.IN) {
      if (t.bucket === 'gift') gift += amount;
      else if (t.bucket === 'welfare') welfare += amount;
      else if (t.bucket === 'cash') cash += amount;
      else if (t.type === TX_TYPE.DAILY_STAY) gift += amount;
      else cash += amount;
      return;
    }
    // 新流水：bucket 写死，按字段扣；余额不足只能出现过老数据/异常，verify 会报
    if (t.bucket === 'gift') { gift -= amount; return; }
    if (t.bucket === 'welfare') { welfare -= amount; return; }
    if (t.bucket === 'cash') { cash -= amount; return; }

    let left = amount;
    if (t.type === TX_TYPE.DONATE) {
      const used = Math.min(gift, left);
      gift -= used;
      left -= used;
      cash -= left;
    } else if (t.type === TX_TYPE.EXCHANGE ||
      (t.type === TX_TYPE.DURATION && String(t.createTime || '') >= DURATION_CASH_ONLY_SINCE)) {
      // 新规时长（2026-11-05 起）：签到积分不能换时长，只动可兑部分；
      // cash 不足时兜底扣 gift 只为总账可平（业务前置校验会拦住这种请求）
      const used = Math.min(Math.max(0, cash), left);
      cash -= used;
      left -= used;
      gift = Math.max(0, gift - left);
    } else if (t.type === TX_TYPE.DURATION) {
      // 历史时长（旧规）：时长也优先消耗签到积分
      const used = Math.min(gift, left);
      gift -= used;
      left -= used;
      cash -= left;
    } else {
      cash -= amount;
    }
  });
  return {
    cash: roundLove(cash),
    gift: roundLove(gift),
    welfare: roundLove(welfare),
  };
}

/**
 * 签到积分余额（不可换零钱的部分）
 *
 * 不落库：按流水重放。规则固定为「签到入账累加，捐赠/时长优先扣签到积分」，
 * 因此任何时刻都能从流水唯一还原，避免 MySQL 加列、历史账户迁移与双写不一致。
 *
 * @returns {number} 不可兑积分余额
 */
function giftBalanceOf(d, userId) {
  const uid = Number(userId || 0);
  if (!uid) return 0;
  return bucketsFrom(txsOf(d).filter(function (t) {
    return Number(t.userId) === uid;
  })).gift;
}

/** 农户公益积分余额（收到的签到积分捐赠，只能买曝光/公益） */
function welfareBalanceOf(d, userId) {
  const uid = Number(userId || 0);
  if (!uid) return 0;
  return bucketsFrom(txsOf(d).filter(function (t) {
    return Number(t.userId) === uid;
  })).welfare;
}

/** 批量：uid → 签到积分余额（运营端账户列表 / 对账用，一次遍历） */
function giftBalanceMap(d) {
  const byUser = {};
  txsOf(d).forEach(function (t) {
    const uid = Number(t.userId);
    if (!uid) return;
    (byUser[uid] = byUser[uid] || []).push(t);
  });
  const out = {};
  Object.keys(byUser).forEach(function (k) { out[k] = bucketsFrom(byUser[k]).gift; });
  return out;
}

/** 批量：uid → 公益积分余额（农户侧） */
function welfareBalanceMap(d) {
  const byUser = {};
  txsOf(d).forEach(function (t) {
    const uid = Number(t.userId);
    if (!uid) return;
    (byUser[uid] = byUser[uid] || []).push(t);
  });
  const out = {};
  Object.keys(byUser).forEach(function (k) { out[k] = bucketsFrom(byUser[k]).welfare; });
  return out;
}

function nowText(ts) {
  return util.formatTime(ts, 'YYYY-MM-DD HH:mm:ss');
}

function accountsOf(d) {
  if (!d.loveAccounts) d.loveAccounts = [];
  return d.loveAccounts;
}

function txsOf(d) {
  if (!d.loveTransactions) d.loveTransactions = [];
  return d.loveTransactions;
}

/** 取账户（不存在则建，余额 0） */
function accountOf(d, userId) {
  const id = Number(userId || 0);
  if (!id) return null;
  const list = accountsOf(d);
  let acc = list.filter(function (a) { return Number(a.userId) === id; })[0];
  if (!acc) {
    const ts = nowText(Date.now());
    acc = { userId: id, balance: 0, totalIn: 0, totalOut: 0, version: 0, createTime: ts, updateTime: ts };
    list.push(acc);
  }
  return acc;
}

/** 只读取账户（查询接口用，不因一次浏览就凭空建行） */
function findAccount(d, userId) {
  const id = Number(userId || 0);
  if (!id) return null;
  return accountsOf(d).filter(function (a) { return Number(a.userId) === id; })[0] || null;
}

/** 幂等：同一单同一来源只入账一次 */
function hasTx(d, userId, type, refNo) {
  return txsOf(d).some(function (t) {
    return Number(t.userId) === Number(userId) &&
      t.type === type &&
      String(t.refNo) === String(refNo);
  });
}

/**
 * 汇率：优先取该单结算快照定格的汇率（成交时点口径），
 * 老单没有快照时退回当前生效配置，再退回默认 10。
 */
function loveRateOf(d, orderNo) {
  const snap = (d.settlementSnapshots || []).filter(function (s) {
    return String(s.orderNo) === String(orderNo);
  })[0];
  if (snap && snap.status !== 0 && snap.loveRate !== null && snap.loveRate !== undefined) {
    return Number(snap.loveRate);
  }
  const eff = settlementConfig.effective(d, {});
  const v = Number(eff.config.loveRate);
  return Number.isFinite(v) && v > 0 ? v : Number(settlementConfig.DEFAULTS.loveRate);
}

/** 分 → 爱心值：1 元 = loveRate 爱心值，故 分 × 汇率 ÷ 100 */
function loveOfFen(baseFen, loveRate) {
  const fen = Number(baseFen || 0);
  const rate = Number(loveRate || 0);
  if (!(fen > 0) || !(rate > 0)) return 0;
  return roundLove(fen * rate / 100);
}

/**
 * 入账（收入方向）
 * amount 直接指定个数（首单奖励 / 每日暖心这类与订单金额无关的固定值）；
 * 未指定时按 baseFen × loveRate 换算（订单类口径，换算快照照旧）。
 * @returns {object|null} 生成的流水；金额为 0 或已入账则返回 null
 */
function credit(d, input) {
  const userId = Number(input.userId || 0);
  if (!userId) return null;
  const type = input.type;
  if (!TX_TYPE_TEXT[type]) return null;
  const loveRate = Number(input.loveRate || 0);
  const baseFen = Math.max(0, Number(input.baseFen || 0));
  const amount = Number(input.amount) > 0
    ? roundLove(input.amount) : loveOfFen(baseFen, loveRate);
  if (amount <= 0) return null;
  if (input.refNo && hasTx(d, userId, type, input.refNo)) return null;

  const acc = accountOf(d, userId);
  const ts = nowText(Date.now());
  acc.balance = roundLove(Number(acc.balance || 0) + amount);
  acc.totalIn = roundLove(Number(acc.totalIn || 0) + amount);
  acc.version = Number(acc.version || 0) + 1;
  acc.updateTime = ts;
  /*
   * 退款回收可能把余额扣成负数并置 overdraft；后续运营补发/奖励入账把余额拉回
   * ≥ 0 后必须解除透支标记，否则该用户会被永久禁止消费/兑换。
   * 仍为负则保留标记，等余额补平。
   */
  if (acc.overdraft && acc.balance >= 0) acc.overdraft = false;

  d.seq.loveTx = (d.seq.loveTx || 0) + 1;
  const tx = {
    id: d.seq.loveTx,
    userId: userId,
    type: type,
    typeText: TX_TYPE_TEXT[type],
    direction: DIRECTION.IN,
    directionText: DIRECTION_TEXT[1],
    amount: amount,
    // 桶：cash / gift / welfare；老流水为空，bucketsFrom 按旧规则重放
    bucket: input.bucket || '',
    balanceAfter: acc.balance,
    // 换算快照：金额基数与当时汇率，事后改汇率不影响已入账
    baseFen: baseFen,
    loveRate: loveRate,
    refNo: input.refNo || '',
    remark: input.remark || '',
    createTime: ts,
    /*
     * 有效期（L8）：入账时按「当时的」全局有效期配置定格到期时间。
     * 配置为 0（默认）= 永久有效，不写 expireAt（保持老流水形状）。
     * 只对可兑桶（cash）生效：签到/公益积分是「只能捐赠」的情感资产，
     * 给它们设过期会让用户的捐赠账莫名缩水，规则应当只约束可变现的那一桶。
     */
    expireAt: expireAtOf(type, input.bucket || '', d, Date.now(), input.expireAt),
  };
  txsOf(d).unshift(tx);

  // 到账提醒：单轨下爱心值是佣金唯一的可见形态。
  // 解冻发生在定时扫描里，用户不会在看某个页面时「顺手发现」，
  // 不推这条消息，推广员永远不知道自己赚到了。
  // 幂等已由上面的 hasTx 保证，同单同来源不会重复提醒。
  // 标题走 C 端文案（不说「佣金」，见 TX_TYPE_TEXT_MP 的注释）。
  // 兑换退回这类「不是订单带来的」入账，用 notifyTitle / notifyBody 自带文案，
  // 否则正文会写成「订单 EX2026...」——兑换单号不是订单号。
  notify.push(
    d, userId, notify.TYPE.FUND,
    input.notifyTitle || (TX_TYPE_TEXT_MP[type] + ' 爱心值 +' + amount),
    input.notifyBody || ('订单 ' + (tx.refNo || '本单') + ' 已按 1 元 = ' + loveRate +
      ' 爱心值折算入账，当前余额 ' + acc.balance +
      ' 爱心值。爱心值可在平台内兑换零钱或捐赠助残项目。'),
    input.scope === 'merchant' ? { scope: 'merchant' } : undefined
  );
  return tx;
}

/**
 * 运营手动发放爱心值（仅超管；测试造数 / 客服补偿）。
 *
 * 只允许调增：人工扣减会让账户出现负余额或与订单回收口径打架，
 * 需要扣减时应走退款回收或账目冲正。发放计入可兑桶（cash），
 * 与佣金同口径，可用于换零钱和捐赠；流水 + 操作日志双重留痕。
 */
function grant(d, input) {
  const q = input || {};
  const userId = Number(q.userId || 0);
  const amount = Math.round(Number(q.amount || 0));
  const reason = String(q.reason || '').trim().slice(0, 100);
  if (!userId) throw bizError(40008, '请填写用户 ID');
  if (!(amount > 0)) throw bizError(40008, '发放数量必须是正整数');
  if (amount > 100000) throw bizError(40008, '单次最多发放 100000 爱心值');
  if (!reason) throw bizError(40008, '请填写发放原因');
  const acc = accountOf(d, userId);
  /*
   * 幂等键由客户端生成并跨重试复用：只靠 Date.now() 时，服务端已入账但响应
   * 超时，管理员再点一次会生成新键并重复发钱。老调用方不传则保持原行为。
   */
  const requestNo = String(q.requestNo || '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
  const refNo = requestNo ? 'ADJ-' + requestNo : 'ADJ-' + Date.now();
  if (requestNo) {
    const existed = txsOf(d).filter(function (t) {
      return Number(t.userId) === userId && t.type === TX_TYPE.ADMIN_GRANT && String(t.refNo) === refNo;
    })[0];
    if (existed) return { tx: existed, balance: acc.balance, duplicated: true };
  }
  const tx = credit(d, {
    userId: userId,
    type: TX_TYPE.ADMIN_GRANT,
    amount: amount,
    bucket: 'cash',
    refNo: refNo,
    remark: reason,
    notifyTitle: '平台赠送 爱心值 +' + amount,
    notifyBody: '平台已向您的账户发放 ' + amount +
      ' 爱心值（' + reason + '），可在「我的爱心」查看明细。',
  });
  if (!tx) throw bizError(40008, '发放失败，请重试');
  return { tx: tx, balance: acc.balance };
}

/**
 * 出账（支出方向）
 * type 可指定来源（换零钱 = exchange，捐赠 = donate）；缺省 exchange 保持兼容。
 * 余额不足直接拒，保证不会出现负余额。
 */
function debit(d, input) {
  const userId = Number(input.userId || 0);
  const amount = roundLove(input.amount);
  if (!userId || !(amount > 0)) return null;
  const type = TX_TYPE_TEXT[input.type] ? input.type : TX_TYPE.EXCHANGE;
  const acc = accountOf(d, userId);
  if (acc.overdraft || acc.balance < 0) {
    throw bizError(40092, '存在退款欠款，暂不可兑换/抵扣');
  }
  if (acc.balance < amount) {
    throw bizError(40072, '爱心值余额不足');
  }
  /*
   * 桶隔离：debit 不能只校验总余额。
   * gift（签到积分）只能捐赠，welfare（公益积分）只能曝光，
   * 否则旧报价/并发下会把不可兑部分当现金花掉。
   */
  if (input.bucket === 'cash') {
    const gift = giftBalanceOf(d, userId);
    const welfare = welfareBalanceOf(d, userId);
    if (roundLove(Math.max(0, Number(acc.balance || 0) - gift - welfare)) < amount) {
      throw bizError(40090, '可兑爱心值不足，签到/公益积分不可用于该操作');
    }
  } else if (input.bucket === 'welfare') {
    if (welfareBalanceOf(d, userId) < amount) throw bizError(40090, '公益积分不足');
  } else if (input.bucket === 'gift') {
    if (giftBalanceOf(d, userId) < amount) throw bizError(40090, '签到积分不足');
  }
  const ts = nowText(Date.now());
  acc.balance = roundLove(Number(acc.balance || 0) - amount);
  acc.totalOut = roundLove(Number(acc.totalOut || 0) + amount);
  acc.version = Number(acc.version || 0) + 1;
  acc.updateTime = ts;

  d.seq.loveTx = (d.seq.loveTx || 0) + 1;
  const tx = {
    id: d.seq.loveTx,
    userId: userId,
    type: type,
    typeText: TX_TYPE_TEXT[type],
    direction: DIRECTION.OUT,
    directionText: DIRECTION_TEXT[-1],
    amount: amount,
    bucket: input.bucket || '',
    balanceAfter: acc.balance,
    // 支出同样定格换算口径：事后改汇率不动已提交的单
    baseFen: Math.max(0, Number(input.baseFen || 0)),
    loveRate: Math.max(0, Number(input.loveRate || 0)),
    refNo: input.refNo || '',
    remark: input.remark || '',
    createTime: ts,
  };
  txsOf(d).unshift(tx);
  return tx;
}

/* ---------------- 换零钱（兑换单） ---------------- */

function exchangesOf(d) {
  if (!d.loveExchanges) d.loveExchanges = [];
  return d.loveExchanges;
}

function findExchange(d, exchangeNo) {
  const no = String(exchangeNo || '');
  if (!no) return null;
  return exchangesOf(d).filter(function (x) { return String(x.exchangeNo) === no; })[0] || null;
}

/** 分 → 元（两位小数字符串），只用于文案 */
function fenText(fen) {
  return (Number(fen || 0) / 100).toFixed(2);
}

/**
 * 收款账号脱敏：只留头尾，供列表展示。
 * 打款弹窗走 exchangeView(x, false, true) 拿全量 —— 运营照着转账时必须是完整账号。
 */
function maskPayeeAccount(type, account) {
  const s = String(account || '');
  if (!s) return '';
  if (s.length <= 2) return '*'.repeat(s.length);
  if (s.length <= 6) return s.slice(0, 1) + '****' + s.slice(-1);
  if (type === PAYEE_TYPE.BANK) return s.slice(0, 4) + ' **** **** ' + s.slice(-4);
  return s.slice(0, 3) + '****' + s.slice(-2);
}

/** 收款手机号脱敏；完整号码只随 C 端本人或打款详情返回 */
function maskPayeePhone(phone) {
  const s = String(phone || '');
  if (!s) return '';
  if (s.length <= 4) return '*'.repeat(s.length);
  if (s.length < 7) return s.slice(0, 1) + '****' + s.slice(-1);
  return s.slice(0, 3) + '****' + s.slice(-4);
}

/**
 * 校验并规范化收款信息（换零钱的打款前提）
 *
 * 为什么必须放在扣减爱心值之前：这一步失败时用户的爱心值还没动，
 * 让他改完账户再提交即可；若放到 debit 之后，就等于「钱扣了、单废了」。
 * 放在金额校验之后、余额校验之前，是为了让用户先把不会变的错改完，
 * 不要「改完金额才发现账户填错、改完账户又说余额不足」来回两趟。
 */
function normalizePayee(src) {
  const q = src || {};
  const type = String(q.payeeType || '').trim();
  if (type !== PAYEE_TYPE.WECHAT && type !== PAYEE_TYPE.BANK) {
    throw bizError(40095, '请选择收款方式（微信 / 银行卡）');
  }
  const name = String(q.payeeName || '').trim();
  if (name.length < 2 || name.length > 20) {
    throw bizError(40096, '请填写收款人真实姓名（2–20 个字）');
  }
  const account = String(q.payeeAccount || '').replace(/\s/g, '');
  if (type === PAYEE_TYPE.BANK) {
    // 银行卡：12–19 位纯数字（借记卡 16/19 位为常见，储蓄卡 12–19 位区间留够）
    if (!/^\d{12,19}$/.test(account)) {
      throw bizError(40097, '请填写 12–19 位银行卡号（不要有空格或横杠）');
    }
  } else if (account.length < 5 || account.length > 30) {
    // 微信：填微信号或绑定微信的手机号，两种都收
    throw bizError(40097, '请填写微信号或绑定微信的手机号');
  }
  const phone = String(q.payeePhone || '').replace(/[\s-]/g, '');
  if (phone && !/^1[3-9]\d{9}$/.test(phone)) {
    throw bizError(40098, '预留手机号格式不正确（11 位手机号）');
  }
  return {
    payeeType: type,
    payeeName: name,
    payeeAccount: account,
    payeePhone: phone,
  };
}

/** 兑换单号：EX + yyyyMMdd + 6 位；撞号重摇（订单号同款规则，人可读优先于全局唯一序列） */
function genExchangeNo(d) {
  const head = 'EX' + util.formatTime(Date.now(), 'YYYYMMDD');
  for (let i = 0; i < 20; i++) {
    const no = head + String(util.randInt(100000, 999999));
    if (!findExchange(d, no)) return no;
  }
  return head + String(Date.now()).slice(-6);
}

/**
 * 分 → 本次兑换要扣的爱心值
 *
 * 与入账复用**同一个公式**（loveOfFen），不写第二份：两处一旦分叉，
 * 就会出现「入账按 10 算、出账按 9.8 算」这种谁也解释不清的偏差。
 * 因为限制「只兑整数元」，amountFen 必是 100 的倍数，结果是精确整数，不存在取整误差。
 */
function loveOfExchange(amountFen, loveRate) {
  return loveOfFen(amountFen, loveRate);
}

/**
 * 兑换参数：展示与校验共用一套口径
 * 起兑额 / 单笔上限都来自分层配置（L1 全局起步，运营端可改）。
 */
function exchangePolicy(d) {
  const cfg = settlementConfig.effective(d, {}).config;
  const rate = Number(cfg.loveRate);
  return {
    enabled: !!cfg.exchangeEnabled,
    loveRate: Number.isFinite(rate) && rate > 0 ? rate : Number(settlementConfig.DEFAULTS.loveRate),
    minFen: Math.max(0, Number(cfg.exchangeMinFen || 0)),
    maxFen: Math.max(0, Number(cfg.exchangeMaxFen || 0)), // 0 = 不限
  };
}

/**
 * 提交兑换申请（换零钱）
 *
 * 校验顺序有意如此，报错才有意义：
 *   开关 → 金额合法（整数元）→ ≥ 起兑额 → ≤ 单笔上限 → 爱心值够不够
 * 先判余额的话，一个填了 3.5 元的用户会先被告知「余额不足」，
 * 改到余额够了才发现「不能有角分」，两次都白填。
 *
 * 扣减走 debit()：余额不足在那里兜底（40072），
 * 兑换单与流水的关联靠 refNo = exchangeNo，一单一流水，不多不少。
 */
function exchangeApply(d, userId, input) {
  const id = Number(userId || 0);
  if (!id) throw bizError(40001, '请先登录');
  const p = exchangePolicy(d);
  if (!p.enabled) throw bizError(40071, '换零钱暂未开放，请稍后再试');

  const src = input || {};
  const amountFen = Math.round(Number(src.amountFen || 0));
  if (!(amountFen > 0)) throw bizError(40073, '请输入兑换金额');
  /*
   * 只允许整数元：余额是「整数个爱心值」，而 1 元 = loveRate 个爱心值。
   * 允许角分就会出现「兑 1.23 元需 12.3 个爱心值」—— 爱心值没有小数，
   * 四舍五入等于平台暗补或暗扣，账永远对不平。余数留在账户里，下次再兑。
   */
  if (amountFen % 100 !== 0) throw bizError(40073, '兑换金额须为整数元');
  if (amountFen < p.minFen) throw bizError(40074, '单笔最低兑换 ' + fenText(p.minFen) + ' 元');
  if (p.maxFen > 0 && amountFen > p.maxFen) {
    throw bizError(40075, '单笔最多兑换 ' + fenText(p.maxFen) + ' 元');
  }

  const loveAmount = loveOfExchange(amountFen, p.loveRate);
  if (!(loveAmount > 0)) throw bizError(40073, '兑换金额过小，无法折算爱心值');

  const acc = findAccount(d, id);
  const balance = acc ? Number(acc.balance) : 0;
  if (acc && (acc.overdraft || balance < 0)) {
    throw bizError(40092, '存在退款欠款，暂不可兑换零钱');
  }
  if (balance < loveAmount) {
    throw bizError(40072, '爱心值余额不足，当前 ' + balance + ' 爱心值，本次需 ' + loveAmount + ' 爱心值');
  }
  /*
   * 签到积分不可换零钱（2026-11-02 拍板）：
   * 余额是「可兑 + 仅可捐赠」两部分之和，兑换只能动可兑部分。
   * 单独报 40090，前端/客服一眼能看出「不是没值，是这部分不能兑」。
   */
  const gift = giftBalanceOf(d, id);
  const welfare = welfareBalanceOf(d, id);
  const exchangeable = Math.max(0, balance - gift - welfare);
  if (exchangeable < loveAmount) {
    throw bizError(40090, '签到积分/公益积分不可换零钱：当前可兑 ' + exchangeable + ' 爱心值，另有 ' +
      gift + ' 签到积分仅可用于捐赠、' + welfare + ' 公益积分仅可用于曝光');
  }
  /*
   * 收款账户校验放在余额之后、扣值之前：
   * - 必须在 debit 之前 —— 否则就是「爱心值扣了、单因为没账户变成死单」；
   * - 放在余额之后 —— 余额不足 / 签到积分不可兑是更根本的堵点，
   *   不该让用户先被要求填账号，填完才发现这笔根本兑不了。
   */
  const payee = normalizePayee(src);

  const ts = nowText(Date.now());
  const rec = {
    exchangeNo: genExchangeNo(d),
    userId: id,
    loveAmount: loveAmount,
    amountFen: amountFen,
    loveRate: p.loveRate,          // 汇率快照：之后调汇率不影响这张单
    channel: 'manual',             // 出金通道：当前人工打款，微信零钱通道接入后另开
    status: EXCHANGE_STATUS.PENDING,
    channelNo: '',
    voucherUrl: '',
    remark: '',
    // 收款账户快照：用户提交时填的，之后改自己资料不影响这张单
    payeeType: payee.payeeType,
    payeeName: payee.payeeName,
    payeeAccount: payee.payeeAccount,
    payeePhone: payee.payeePhone,
    auditAdminId: 0,
    auditAdminName: '',
    auditTime: '',
    createTime: ts,
    updateTime: ts,
  };
  exchangesOf(d).unshift(rec);

  debit(d, {
    userId: id,
    type: TX_TYPE.EXCHANGE,
    bucket: 'cash',
    amount: loveAmount,
    baseFen: amountFen,
    loveRate: p.loveRate,
    refNo: rec.exchangeNo,
    remark: '换零钱 ' + fenText(amountFen) + ' 元',
  });

  notify.push(
    d, id, notify.TYPE.FUND,
    '换零钱申请已提交',
    '已扣减 ' + loveAmount + ' 爱心值，兑换 ' + fenText(amountFen) +
      ' 元（1 元 = ' + p.loveRate + ' 爱心值）。兑换单号 ' + rec.exchangeNo +
      '，将打款至你填写的' + PAYEE_TYPE_TEXT[payee.payeeType] + '账户（尾号 ' +
      payee.payeeAccount.slice(-4) + '），打款完成后会再通知你。当前余额 ' +
      (balance - loveAmount) + ' 爱心值。'
  );
  return exchangeView(rec, true);
}

/**
 * 兑换单视图
 *
 * @param x            兑换单记录
 * @param forMp        true = C 端（看自己的单，账号全量返回，是自己填的）
 * @param fullPayee    运营端是否返回完整收款账号。列表默认脱敏；
 *                     只有打款弹窗（带 fund:love:exchange 权限 + 超管）才要全量，
 *                     因为运营必须照着完整账号转账。
 */
function exchangeView(x, forMp, fullPayee) {
  if (!x) return null;
  const payeeType = x.payeeType || '';
  const account = String(x.payeeAccount || '');
  const v = {
    exchangeNo: x.exchangeNo,
    userId: Number(x.userId),
    loveAmount: x.loveAmount,
    amountFen: x.amountFen,
    amountText: fenText(x.amountFen),
    loveRate: x.loveRate,
    channel: x.channel || 'manual',
    status: x.status,
    statusText: EXCHANGE_STATUS_TEXT[x.status] || '',
    channelNo: x.channelNo || '',
    // 收款账户：户名全量（运营要核对是谁），账号按调用场景决定是否脱敏
    payeeType: payeeType,
    payeeTypeText: PAYEE_TYPE_TEXT[payeeType] || '',
    payeeName: x.payeeName || '',
    payeeAccount: (forMp || fullPayee) ? account : maskPayeeAccount(payeeType, account),
    payeeAccountTail: (forMp || fullPayee || account.length > 6) ? account.slice(-4) : '',
    payeePhone: (forMp || fullPayee) ? (x.payeePhone || '') : maskPayeePhone(x.payeePhone),
    /** 存量单（本次改造前提交）没有收款账户，后台要显式提示补录，不能静默 */
    payeeMissing: !payeeType || !account || !x.payeeName,
    // 打款凭证只在运营端下发；C 端不需要知道平台内部凭证
    voucherUrl: forMp ? undefined : (x.voucherUrl || ''),
    // 拒绝原因写在这里，C 端要能看到「为什么没兑成」
    remark: x.remark || '',
    createTime: x.createTime,
    updateTime: x.updateTime || x.createTime,
  };
  if (!forMp) {
    v.auditAdminId = Number(x.auditAdminId || 0);
    v.auditAdminName = x.auditAdminName || '';
    v.auditTime = x.auditTime || '';
  } else {
    // C 端不下发审核人身份：用户要知道「能不能兑」，不需要知道「谁审的」
    v.auditTime = x.auditTime || '';
  }
  return v;
}

/** 我的兑换记录（C 端，按时间倒序 = 集合本身顺序） */
function myExchanges(d, userId, q) {
  const id = Number(userId || 0);
  let list = exchangesOf(d).filter(function (x) { return Number(x.userId) === id; });
  const st = q && q.status;
  if (st !== undefined && st !== '' && st !== null && st !== 'all') {
    list = list.filter(function (x) { return Number(x.status) === Number(st); });
  }
  list = list.slice().sort(function (a, b) {
    return String(b.createTime).localeCompare(String(a.createTime));
  });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (x) { return exchangeView(x, true); });
  return page;
}

/** 运营端兑换单列表 */
function listExchanges(d, q) {
  let list = exchangesOf(d).slice();
  const st = q && q.status;
  if (st !== undefined && st !== '' && st !== null && st !== 'all') {
    list = list.filter(function (x) { return Number(x.status) === Number(st); });
  }
  const kw = q && q.keyword ? String(q.keyword).trim() : '';
  if (kw) {
    list = list.filter(function (x) {
      // 收款人姓名也纳入搜索：财务拿到一张银行回单，往往是先看到户名
      return String(x.exchangeNo).indexOf(kw) > -1 ||
        String(x.userId).indexOf(kw) > -1 ||
        String(x.payeeName || '').indexOf(kw) > -1 ||
        String(x.payeeAccount || '').indexOf(kw) > -1;
    });
  }
  list.sort(function (a, b) {
    // 待打款的排前面：运营打开页面第一件事是处理积压，不是考古
    const sa = Number(a.status) === EXCHANGE_STATUS.PENDING ? 0 : 1;
    const sb = Number(b.status) === EXCHANGE_STATUS.PENDING ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return String(b.createTime).localeCompare(String(a.createTime));
  });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (x) { return exchangeView(x, false); });
  return page;
}

/**
 * 兑换单打款详情（完整收款账号）
 *
 * 列表脱敏、详情全量：运营核对户名与账号是打款动作的一部分，
 * 但"看得到"比"能搜到"风险高，所以单独一个入口，由路由层收紧权限
 * （fund:love:exchange + 超管），不跟着 fund:love:view 一起放出去。
 */
function exchangeDetail(d, exchangeNo) {
  const rec = findExchange(d, exchangeNo);
  if (!rec) throw bizError(40076, '兑换单不存在');
  return exchangeView(rec, false, true);
}

/**
 * 补录收款账户（存量单专用）
 *
 * 2026-11-13 之前提交的兑换单没有收款账户，这些单现在打不出去。
 * 补录只能改待打款的单：已打款 / 已拒绝的单动它就是改历史账，
 * 而且已经发生的资金流向不会因为事后补一个账号而变成真的。
 */
function backfillPayee(d, exchangeNo, input) {
  const rec = findExchange(d, exchangeNo);
  if (!rec) throw bizError(40076, '兑换单不存在');
  if (Number(rec.status) !== EXCHANGE_STATUS.PENDING) {
    throw bizError(40077, '兑换单已是「' + (EXCHANGE_STATUS_TEXT[rec.status] || '未知状态') +
      '」，不能再改收款账户');
  }
  const payee = normalizePayee(input);
  rec.payeeType = payee.payeeType;
  rec.payeeName = payee.payeeName;
  rec.payeeAccount = payee.payeeAccount;
  rec.payeePhone = payee.payeePhone;
  rec.updateTime = nowText(Date.now());
  return exchangeView(rec, false, true);
}

/**
 * 运营端处理兑换单
 *
 * paid  ：标记已打款（人工转账后回来登记，可填通道单号）
 * reject：拒绝，**原额退回爱心值** —— 退的是这张单扣掉的那份，不是「按今天的汇率重算」
 *
 * 只有 status=0 能被处理，其余一律 40077：打款是资金动作，
 * 重复处理等于重复付款或重复退款，宁可让运营刷新页面也不能让它悄悄成功。
 */
async function handleExchange(d, admin, input) {
  const src = input || {};
  const rec = findExchange(d, src.exchangeNo);
  if (!rec) throw bizError(40076, '兑换单不存在');
  const action = String(src.action || '');
  if (Number(rec.status) !== EXCHANGE_STATUS.PENDING) {
    throw bizError(40077, '兑换单已是「' + (EXCHANGE_STATUS_TEXT[rec.status] || '未知状态') + '」，不能重复处理');
  }
  if (action !== 'paid' && action !== 'reject') {
    throw bizError(40078, '处理动作非法：只能是 paid（已打款）/ reject（拒绝）');
  }
  /*
   * 资金动作用数据库条件更新抢占：两个运营同时处理同一张兑换单时，
   * 只有一个能把 status=0 改到目标态；另一个拿 40077，不会双打款/双退值。
   * JSON 演示驱动没有 SQL 抢占能力，claim 会 no-op，仍靠上面的状态检查兜底。
   */
  /*
   * 打款凭证：与商家结算「登记打款」同口径，先校验再抢占状态。
   * 必须放在 claim 之前 —— claim 已经把 status 改成 1 后再抛错，
   * 数据库里就会留下一张「已打款但没有凭证」的单，无法回退。
   */
  if (action === 'paid' && !String(src.voucherUrl || '').trim()) {
    throw bizError(40079, '确认打款必须上传打款凭证');
  }

  const target = action === 'paid' ? EXCHANGE_STATUS.PAID : EXCHANGE_STATUS.REJECTED;
  await claim({
    table: 'love_exchanges', pk: 'exchange_no', id: rec.exchangeNo,
    expect: 'status = 0', set: { status: target },
    conflictCode: 40077,
    conflictMessage: '兑换单已被其他管理员处理，请刷新',
  });

  /*
   * claim 已在数据库把 status 改成 target，后续业务（台账/凭证/通知）一旦抛错，
   * 请求作用域回滚，但 DB 里 status 仍是 target —— 形成孤儿单：
   * paid 场景会「已打款但没有 love_exchange_out 台账、没有凭证」，且对账不覆盖。
   * 参照 mp.trade.js 退款申请的同场景补偿：按条件把 status 回滚到 0（仅 MySQL）。
   */
  try {
    await completeExchangeAction(d, admin, rec, action, src, target);
  } catch (e) {
    const store = require('./store');
    if (store.driverName === 'mysql' && typeof store.query === 'function') {
      try {
        await store.query(
          'UPDATE `love_exchanges` SET `status` = 0 WHERE `exchange_no` = ? AND `status` = ?',
          [rec.exchangeNo, target]
        );
      } catch (e2) {}
    }
    throw e;
  }
  return exchangeView(rec, false);
}

/** claim 之后的实际处理动作（打款落账 / 拒绝退值），供异常回滚包裹。 */
async function completeExchangeAction(d, admin, rec, action, src, target) {
  const ts = nowText(Date.now());
  if (action === 'paid') {
    rec.status = EXCHANGE_STATUS.PAID;
    rec.channelNo = String(src.channelNo || '').slice(0, 64);
    rec.voucherUrl = String(src.voucherUrl || '').trim().slice(0, 512);
    if (src.remark !== undefined && src.remark !== null && src.remark !== '') {
      rec.remark = String(src.remark).slice(0, 128);
    }
    /*
     * 平台资金台账补一条现金出账。
     *
     * 爱心值在佣金解冻时只是平台侧负债（推广员科目没有写现金行），
     * 真正付出现金是在「确认打款」这一刻。不记这一行，
     * 资金台账的余额会永远停留在「未付的推广员负债」，与银行流水对不上。
     * 幂等：同一兑换单号只写一次；claim 已保证只有一次 paid 处理。
     */
    const engine = require('./settlementEngine');
    const hasOut = (d.platformLedger || []).some(function (r) {
      return r.bizType === 'love_exchange_out' && String(r.orderNo) === String(rec.exchangeNo);
    });
    if (!hasOut) {
      engine.appendLedger(d, {
        bizType: 'love_exchange_out',
        orderNo: rec.exchangeNo,
        userId: rec.userId,
        direction: -1,
        amountFen: rec.amountFen,
        remark: '爱心值换零钱打款 ¥' + fenText(rec.amountFen) +
          '（' + rec.loveAmount + ' 爱心值，' + rec.exchangeNo + '）',
        createTime: ts,
      });
    }
    /*
     * 打款完成必须主动告知用户。
     * 提交时只发过「申请已提交」，如果这里不补一条，用户不知道钱已经到账；
     * 拒绝分支已经通过 credit() 发了「申请未通过」，成功分支不能是唯一的静默路径。
     */
    const payAcc = findAccount(d, rec.userId);
    notify.push(
      d, rec.userId, notify.TYPE.FUND,
      '换零钱已到账',
      '兑换单 ' + rec.exchangeNo + ' 已打款 ¥' + fenText(rec.amountFen) +
        '（扣减 ' + rec.loveAmount + ' 爱心值）' +
        (rec.channelNo ? '，转账单号 ' + rec.channelNo : '') +
        '。当前余额 ' + (payAcc ? Number(payAcc.balance || 0) : 0) + ' 爱心值。',
      { noticeKey: 'exchange-paid:' + rec.exchangeNo }
    );
  } else {
    rec.status = EXCHANGE_STATUS.REJECTED;
    rec.remark = String(src.remark || '不符合兑换条件').slice(0, 128);
    /*
     * 退回：amountFen 与 loveRate 都取兑换单快照，退的就是当初扣的那一份。
     * 若改用今天的汇率重算，汇率上调那天拒绝一张老单就会多退爱心值 ——
     * 平台凭空多出一笔可兑现金的负债，且没有任何人批准过。
     * 幂等：refNo = 兑换单号，同一张单只退一次。
     */
    credit(d, {
      userId: rec.userId,
      type: TX_TYPE.EXCHANGE_REFUND,
      baseFen: rec.amountFen,
      loveRate: rec.loveRate,
      refNo: rec.exchangeNo,
      remark: '兑换 ' + rec.exchangeNo + ' 未通过，退回 ' + rec.loveAmount + ' 爱心值',
      notifyTitle: '换零钱申请未通过',
      notifyBody: '兑换单 ' + rec.exchangeNo + ' 未通过，原因：' + rec.remark +
        '。已退回 ' + rec.loveAmount + ' 爱心值，可稍后重新提交。',
    });
  }

  rec.auditAdminId = admin ? Number(admin.adminId || 0) : 0;
  rec.auditAdminName = admin ? String(admin.name || '') : '';
  rec.auditTime = ts;
  rec.updateTime = ts;
  return exchangeView(rec, false);
}

/* ---------------- 爱心捐赠（F 批次） ----------------
 *
 * 口径（2026-10-23 会议 + 2026-10-28 拍板排期）：
 *   - 10 爱心值 = 1 元（与换零钱同汇率），只捐整数个；
 *   - 折算金额**平台 20% / 商家 80% 自动拆分、独立核算**（台账平台/商家两列）；
 *   - **不可撤回** —— 捐赠即扣减出账，没有「拒绝退回」的状态机（与兑换单的本质区别：
 *     兑换是「先扣钱后给钱」的资金动作，需要可拒；捐赠是即时入慈善账的消耗）。
 *
 * 拆分只落台账（donations 两列 + 流水 remark），不动用户余额口径 —— 用户视角只看到
 * 「捐了多少个」，20/80 是平台与商家的核算口径，不摊回用户。
 *
 * 策略参数当前为代码内常量（拍板值，非待定项）；将来运营要调，再进 settlementConfig
 * 配置层（字段：donateEnabled / donateMinLove / donatePlatformBp）。
 */

const DONATE_POLICY = {
  enabled: true,        // 接口已落地，默认开放（与 exchangeEnabled 默认 1 同理）
  // P0 批次（2026-11-30）：最小捐赠 10 → 1。依据：1 爱心值 = 0.1 元，持有少量爱心值
  // （如签到 2 个/天）的用户也能参与捐赠，消解原「满 10 个才能捐」的硬门槛（总方案图 5 卡点）。
  // 这里是 donatePolicy 的兜底常量，必须与 settlementConfig.DEFAULTS.donateMinLove 保持一致：
  // 两处不一致时，配置未生效的路径会退回旧门槛，C 端下发的 minLove 与实际拦截值对不上。
  minLove: 1,
  platformBp: 2000,     // 平台 20%（万分比），商家 80% = 残差
};

function donationsOf(d) {
  if (!d.donations) d.donations = [];
  return d.donations;
}

/**
 * 运营端台账的「用户」列：只给 ID 运营对不上人（捐赠/时长都是资金出口，
 * 审核与对账都要能认出是谁）。取昵称，取不到再退回空串由前端显示 ID。
 */
function userNameOf(d, userId) {
  const u = (d.users || []).filter(function (x) { return Number(x.userId) === Number(userId); })[0];
  return u ? String(u.nickname || '') : '';
}

/**
 * 捐赠单主键。
 * 必须显式分配：donations 表的 id 不是自增列，而 MySQL 驱动只写「有主键的脏实体」，
 * 缺 id 的记录会被 tracker 静默忽略 —— 表现为「捐赠成功、余额扣了、台账却是空的」。
 */
function nextDonationId(d) {
  let maxId = 0;
  donationsOf(d).forEach(function (x) { maxId = Math.max(maxId, Number(x.id) || 0); });
  if (!d.seq) d.seq = {};
  d.seq.donation = Math.max(Number(d.seq.donation || 0), maxId) + 1;
  return d.seq.donation;
}

function genDonationNo(d) {
  const head = 'DN' + util.formatTime(Date.now(), 'YYYYMMDD');
  for (let i = 0; i < 20; i++) {
    const no = head + String(util.randInt(100000, 999999));
    if (!donationsOf(d).some(function (x) { return x.donationNo === no; })) return no;
  }
  return head + String(Date.now()).slice(-6);
}

/** 捐赠参数：读后台配置（1105 会议），未配置时回退代码常量 */
function donatePolicy(d) {
  const cfg = d ? settlementConfig.effective(d, {}).config : {};
  const enabled = cfg.donateEnabled === null || cfg.donateEnabled === undefined
    ? DONATE_POLICY.enabled : !!Number(cfg.donateEnabled);
  const minLove = Number(cfg.donateMinLove);
  const platformBp = Number(cfg.donatePlatformBp);
  return {
    enabled: enabled,
    minLove: Number.isFinite(minLove) && minLove >= 0 ? minLove : DONATE_POLICY.minLove,
    platformBp: Number.isFinite(platformBp) && platformBp >= 0 ? platformBp : DONATE_POLICY.platformBp,
  };
}

/* ------------------------------------------------------------------
 * 商家自捐拦截（P0 批次 2026-11-30）
 *
 * 为什么必须拦：商家账号（店主直绑 / 店铺挂靠 / 家人代管）给自己经营的店铺
 * 定向捐赠，等于把平台补贴的爱心值在自己账户里「左手倒右手」—— 农户 80% 份额
 * 会以可提现/可兑资产的形式回流到自家账户，这是总方案第四章点名的资损向量。
 *
 * 归属判定只复用 merchantIdentity.resolve（三条归属链的唯一入口），
 * 本文件不重复实现任何身份推断；project 维度留空实现（见函数注释）。
 * ------------------------------------------------------------------ */

/**
 * 与某用户存在经营归属关系的 farmerId 集合（安全网函数，不是业务校验）。
 *
 * 覆盖三条归属链（全部由 merchantIdentity.resolve 给出）：
 *   ① farmers.user_id 店主直绑；② farmerSelf 历史单例（老演示账号）；
 *   ③ merchantMembers 代管链（代管人共享店主的 farmerId）。
 *
 * 为什么「绝不抛错」：它被 donateApply 与农户列表下发两处调用。
 * donateApply 里身份判定出意外时，宁可不拦（放行一次捐赠）也不能把整个
 * 捐赠/列表接口打成 500 —— 拦截是增量防线，不能变成新的故障点；
 * 真正的兜底是 state=none（没登录/不是任何店的归属人）时返回空集。
 */
function relatedFarmerIdsOf(d, userId) {
  const out = new Set();
  const id = Number(userId || 0);
  try {
    /*
     * 2026-12-04 修：只用 merchantIdentity.resolve 会漏掉「店铺挂靠」这条归属链。
     *
     * merchantIdentity.resolve 只认 farmers.user_id / farmerSelf / merchantMembers
     * 三条链，**不读 shops.owner_user_id**；而 shops.owner_user_id 恰好是
     * 「平台已开店、农户还没在小程序认领」的入驻过渡期最常见的归属方式。
     * 实测：用户 778 通过 shops.owner_user_id 挂靠农户 9002，
     *   merchantOwnership.identityOf(778).farmerIds = [9002]  ← 认得出
     *   merchantIdentity.resolve(778).state          = none    ← 认不出
     * 结果他给自家店捐赠不被 40312 拦截 —— 正是 P0 要堵的「商家自捐」核心场景。
     *
     * 所以这里取两个模块的并集：merchantOwnership 覆盖完整归属面（含
     * shops.owner_user_id / adminUsers.shopId / 代管人），merchantIdentity 保留
     * 原有判定（含 cert 未过的中间态）。宁可多拦一次由运营复核，
     * 也不能漏拦一次让自捐洗转得逞。
     */
    const ownership = require('./merchantOwnership');
    const own = ownership.identityOf(d, id);
    (own.farmerIds || []).forEach(function (fid) {
      if (Number(fid)) out.add(Number(fid));
    });

    const who = merchantIdentity.resolve(d, id);
    if (who && who.state !== merchantIdentity.STATE.NONE &&
      who.farmer && Number(who.farmer.farmerId || 0)) {
      // state 非 none 时 resolve 一定带回 farmer（cert 未过/店铺未开也不影响归属判定：
      // 认证状态挡的是商家版操作，不是「这家店是不是他的」）
      out.add(Number(who.farmer.farmerId));
    }

    /*
     * P2 L5 关联身份聚合（2026-12-04 接入）。
     *
     * 同一收款账户 / 同一手机号的账号会被归为关联用户组，
     * 组内任一方的经营归属农户都并入拦截面 ——
     * 覆盖「用两个账号、两张不同收款卡但同一手机号，互相给对方的店捐」这种变体。
     * 只并入、不做放行判定（见 riskBoard.linkedFarmerIdsOf 注释）。
     */
    const riskBoard = require('./riskBoard');
    riskBoard.linkedFarmerIdsOf(d, id).forEach(function (fid) {
      if (Number(fid)) out.add(Number(fid));
    });
  } catch (e) {
    // 归属判定失败按「无归属」放行：拦截失败只是少拦一次，抛错会把资金链路打成 500
    return out;
  }
  return out;
}

/**
 * 公益项目受益农户集合（L4，2026-12-15 接通）。
 *
 * 项目可以登记「这笔钱帮到哪些农户」（charityProjects.beneficiaryFarmerIds）。
 * 自捐拦截必须把这些农户并进「不能捐给自己」的判定：
 * 否则店主开一个项目、把自家店登记成受益方，就能把自己发的爱心值转回自己店里 ——
 * 那正是 P0 要堵的洗转路径，只是换了个入口。
 *
 * 容错：字段缺失 / 未设置 / 非法值时返回 []（不因为一条脏数据把捐赠打成 500）。
 */
function projectBeneficiaryFarmerIds(d, projectId) {
  const pid = Number(projectId || 0);
  if (!pid) return [];
  const project = (d.charityProjects || []).filter(function (p) {
    return Number(p.projectId || 1) === pid;
  })[0];
  if (!project) return [];
  const raw = project.beneficiaryFarmerIds;
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  const out = [];
  list.forEach(function (x) {
    const id = Number(String(x).trim());
    if (id > 0 && out.indexOf(id) === -1) out.push(id);
  });
  return out;
}

/**
 * 自捐拦截断言：命中归属集合即落风控事件并抛 40312。
 *
 * 规则命名口径（只在已有判定结果上挑名字，不为命名引入新推断）：
 *   - resolve.delegatedFrom 非空 → SELF_DONATION_DELEGATE（家人代管链）；
 *   - 否则 merchantIdentity.ownerFarmer 命中同一 farmerId → SELF_DONATION_DIRECT（店主直绑/历史单例）；
 *   - 其余（区分不出来的店铺挂靠类路径）→ SELF_DONATION_SHOP_OWNER。
 *
 * @throws bizError(40312) 文案与运营端错误码表登记的触发场景逐字一致
 */
function assertNotSelfDonation(d, userId, targetFarmerId, targetProjectId) {
  const id = Number(userId || 0);
  const related = relatedFarmerIdsOf(d, id);
  const targetId = Number(targetFarmerId || 0);
  if (!targetId || !related.has(targetId)) {
    // L4 项目维度：目标项目存在受益农户字段后，这里按集合求交；当前恒为空
    const beneficiaries = projectBeneficiaryFarmerIds(d, Number(targetProjectId || 0));
    for (let i = 0; i < beneficiaries.length; i++) {
      if (related.has(Number(beneficiaries[i]))) {
        riskEvents.record(d, {
          type: 'self_donation',
          rule: 'SELF_DONATION_DIRECT', // 项目受益人路径区分不出直绑/代管，统一 DIRECT
          userId: id,
          targetFarmerId: 0,
          targetProjectId: Number(targetProjectId || 0),
        });
        throw bizError(40312, '捐赠未成功：平台禁止向本人经营的店铺或相关项目捐赠（如需反馈请联系在线客服）');
      }
    }
    return;
  }

  // 命中农户维度：按 resolve 结果挑规则名（见函数头注释），不要在这里重新推断归属
  let rule = 'SELF_DONATION_SHOP_OWNER';
  let who = null;
  try {
    who = merchantIdentity.resolve(d, id);
  } catch (e) {
    who = null;
  }
  if (who && who.farmer && Number(who.farmer.farmerId || 0) === targetId) {
    if (who.delegatedFrom) {
      rule = 'SELF_DONATION_DELEGATE';
    } else {
      let owner = null;
      try {
        owner = merchantIdentity.ownerFarmer(d, id);
      } catch (e2) {
        owner = null;
      }
      rule = owner && Number(owner.farmerId || 0) === targetId
        ? 'SELF_DONATION_DIRECT' : 'SELF_DONATION_SHOP_OWNER';
    }
  }
  riskEvents.record(d, {
    type: 'self_donation',
    rule: rule,
    userId: id,
    targetFarmerId: targetId,
    targetProjectId: 0,
  });
  throw bizError(40312, '捐赠未成功：平台禁止向本人经营的店铺或相关项目捐赠（如需反馈请联系在线客服）');
}

/**
 * 提交捐赠。校验顺序与兑换同思路：登录 → 开关 → 整数个 → 最小额 → 余额。
 * amount 是「爱心值个数」，不是钱 —— 用户资产以个计，先选个数再折算展示。
 */
function donateApply(d, userId, input) {
  const id = Number(userId || 0);
  if (!id) throw bizError(40001, '请先登录');
  const policy = donatePolicy(d);
  if (!policy.enabled) throw bizError(40083, '爱心捐赠暂未开放，请稍后再试');

  const src = input || {};
  const targetFarmerId = Number(src.targetFarmerId || 0);
  const targetProjectId = Number(src.targetProjectId || 0);
  if (targetFarmerId && targetProjectId) {
    throw bizError(40084, '每笔捐赠只能选择农户或公益项目中的一个目标');
  }
  let targetFarmer = null;
  if (targetFarmerId) {
    // 定向捐赠只能指向已认证农户（防止把签到积分“捐”给未审核账号）
    targetFarmer = (d.farmers || []).filter(function (f) {
      return Number(f.farmerId) === targetFarmerId;
    })[0] || null;
    if (!targetFarmer || Number(targetFarmer.certStatus) !== 1) {
      throw bizError(40084, '捐赠对象不存在或尚未认证');
    }
  }
  // 爱心值是「个」，必须整数：以前 Math.round 会把 10.5 静默收成 11 再扣款，
  // 用户看到的数字和实际扣减对不上（金额类入参一律不做隐式取整）。
  let targetProject = null;
  if (targetProjectId) {
    const charity = require('./charityProject');
    targetProject = charity.detailOf(d, targetProjectId);
    /*
     * P1 项目审核守卫（2026-11-30，与 B 端 charityProject.js 的字段契约）：
     * auditStatus 0 待审 / 1 通过 / 2 驳回，仅 auditStatus===1 可捐。
     * 必须容忍 undefined —— auditStatus 由并行工程师在 charityProject.js 下发，
     * 该字段未落地（或老快照/老库没这一列）时恒为 undefined，此时不能误杀存量捐赠；
     * 字段一旦下发（含 mysqlStore 映射出的存量行默认 1），这里立即生效。
     */
    if (!targetProject || !targetProject.active ||
      (targetProject.auditStatus !== undefined && Number(targetProject.auditStatus) !== 1)) {
      throw bizError(40084, '公益项目不存在或已结束');
    }
  }
  /*
   * 自捐拦截（P0 2026-11-30）：插入点在目标合法性校验之后、金额校验之前 ——
   * 前者保证命中时农户/项目都是真实存在且可捐的对象（风控事件才有复核价值）；
   * 后者保证商家没有余额也照样被拦（风控优先于资金校验，且不会顺带泄露余额状态）。
   * 拦截发生在幂等键写入之前，被拦的请求不落任何单据，重试走完整校验（plan T1.3）。
   */
  assertNotSelfDonation(d, id, targetFarmerId, targetProjectId);
  const raw = Number(src.amount);
  if (!Number.isFinite(raw) || raw <= 0) throw bizError(40084, '请输入捐赠的爱心值个数');
  if (!Number.isInteger(raw)) throw bizError(40084, '爱心值个数必须为整数');
  const amount = raw;
  if (amount < policy.minLove) {
    throw bizError(40084, '每次至少捐赠 ' + policy.minLove + ' 爱心值');
  }
  // 祝福语（可选）：只随捐赠留档，不在公开支持墙展示，避免用户内容未经审核就公示
  const blessing = String(src.blessing == null ? '' : src.blessing).trim().slice(0, 100);

  const eff = settlementConfig.effective(d, {}).config;
  const loveRate = Number(eff.loveRate);
  if (!(loveRate > 0)) throw bizError(40084, '爱心值汇率未配置，暂无法捐赠');
  const amountFen = Math.round(amount * 100 / loveRate);

  const acc = findAccount(d, id);
  const balance = acc ? Number(acc.balance) : 0;
  if (acc && (acc.overdraft || balance < 0)) {
    throw bizError(40092, '存在退款欠款，暂不可捐赠');
  }

  /*
   * 1105 会议 + P1（2026-11-30 R2）：捐赠按来源自动拆桶，用户只看到总个数。
   * 三桶余额口径与 summaryOf 的展示口径完全一致（clamp ≥0 且 gift/welfare 不超过
   * 总余额）—— 捐赠页「可用爱心资产 N 个」的下发值必须和这里能扣的上限相等，
   * 否则用户看着够、提交却报不足（或反过来），三端口径就分叉了。
   * 按总余额封顶而不是三桶各算各的：保证 X = 三桶合计 ≡ balance，文案与实际可扣额不脱节。
   */
  const giftBal = roundLove(Math.min(Math.max(0, giftBalanceOf(d, id)), balance));
  const welfareBal = roundLove(Math.min(Math.max(0, welfareBalanceOf(d, id)), Math.max(0, balance - giftBal)));
  const cashBal = roundLove(Math.max(0, balance - giftBal - welfareBal));
  const totalBal = roundLove(giftBal + welfareBal + cashBal);

  /*
   * R2 扣桶顺序：定向农户 暖心值→公益积分→公益余额（延续「签到积分优先消耗」的既有口径）；
   * 公益项目 公益积分→暖心值→公益余额（1105 会议：公共池捐赠优先消耗"只能公益"的桶）。
   * 旧限制「签到积分只能捐给具体农户」删除：暖心值现在同样可捐公益项目（全额入公益池），
   * 服务端按序贪心填 amount，前端不感知桶。
   */
  const bucketBal = { gift: giftBal, welfare: welfareBal, cash: cashBal };
  const order = targetProject ? ['welfare', 'gift', 'cash'] : ['gift', 'welfare', 'cash'];
  const bucketUse = { gift: 0, welfare: 0, cash: 0 };
  let left = amount;
  for (let i = 0; i < order.length; i++) {
    const take = Math.min(left, bucketBal[order[i]]);
    bucketUse[order[i]] = take;
    left = roundLove(left - take);
    if (left <= 0) { left = 0; break; }
  }
  if (left > 0) {
    throw bizError(40072, '可用爱心资产不足：当前共 ' + totalBal + ' 个（暖心值 ' + giftBal +
      ' / 公益积分 ' + welfareBal + ' / 公益余额 ' + cashBal + '），本次需 ' + amount +
      ' 个，还差 ' + roundLove(amount - totalBal) + ' 个');
  }
  const giftUse = bucketUse.gift;
  const welfareUse = bucketUse.welfare;
  const cashUse = bucketUse.cash;

  /*
   * 按来源把 amountFen 精确拆成三段（2026-12-04 修金额守恒漏洞）。
   *
   * 旧写法各段独立 Math.round、cash 取 max(0, 残差)，各段进位之和可超过
   * amountFen（实测 loveRate=52 时 gift 1 + welfare 6 → 2+12=14 > amountFen 13），
   * 于是倒挤出的 platformFen 变负，平台倒贴。现改最大余数法：
   * 保证 giftFen + welfareFen + cashFen === amountFen 且各段 ≥ 0。
   */
  const fenParts = splitFenByWeights(amountFen, [giftUse, welfareUse, cashUse]);
  const giftFen = fenParts[0];
  const welfareFen = fenParts[1];
  const cashFen = fenParts[2];

  /*
   * R3 拆分矩阵（2026-11-30 P1）：商家份额按「目标 × 来源」决定 ——
   *   定向农户：暖心值 20/80（现状）、公益余额 20/80（现状）；
   *             公益积分是农户收到的同性质资产（1:1），全额划给农户（platform 0）；
   *   公益项目：暖心值/公益积分全额入公益池（商家份额 0），公益余额维持 20/80。
   * platformFen 用残差倒挤（amountFen − merchantFen），恒等式：
   * amountFen = platformFen + merchantFen = 三段折算之和。
   */
  const merchantWelfareFen = targetFarmer ? welfareFen : 0;
  const platformGiftFen = targetProject ? giftFen : Math.round(giftFen * policy.platformBp / 10000);
  const merchantGiftFen = giftFen - platformGiftFen;
  const platformCashFen = Math.round(cashFen * policy.platformBp / 10000);
  const merchantCashFen = cashFen - platformCashFen;
  const merchantFen = merchantGiftFen + merchantWelfareFen + merchantCashFen;
  const platformFen = amountFen - merchantFen;

  /*
   * 兜底断言（2026-12-04）：恒等式与「平台份额不得为负」是资金红线。
   * 拆分改成最大余数法后理论上不会触发；留断言是为了让未来任何改动
   * 在写成脏数据之前就失败，而不是让平台静默倒贴几分钱。
   */
  if (platformFen < 0 || merchantFen < 0 ||
      platformFen + merchantFen !== amountFen ||
      giftFen + welfareFen + cashFen !== amountFen) {
    throw bizError(50000, '捐赠金额拆分异常：平台 ' + platformFen + ' / 商家 ' + merchantFen +
      ' / 实付 ' + amountFen + '（爱心值 ' + amount + ' 个，汇率 ' + loveRate + '）');
  }

  /*
   * 捐赠协议签署（L4，2026-12-15）：资金出口前的最后一道前置条件。
   *
   * 为什么放在这里（金额/余额/自捐/拆分全部校验之后）：
   *   - 前面的校验都是「这笔捐赠本身不合法」，应当先报，用户改完再谈同意；
   *   - 放在真正落库之前，保证「未签署 → 一笔都没捐出去」，也不会留下半条台账。
   *
   * 两种通过方式：
   *   ① 此前已签署（isSigned）—— 一次同意长期有效，不重复打扰；
   *   ② 本次请求带 agreementAccepted=true —— C 端勾选后随单提交，当场留档。
   * 都没满足则 40313（区别于 40312 自捐：那是风控拦截，这是流程前置）。
   */
  const agreement = require('./donationAgreement');
  const acceptedFlag = src.agreementAccepted === true || src.agreementAccepted === 1 ||
    String(src.agreementAccepted || '') === '1' || String(src.agreementAccepted || '') === 'true';
  if (!agreement.isSigned(d, id)) {
    if (!acceptedFlag) {
      throw bizError(40313, '请先阅读并同意《爱心捐赠协议》：捐赠即时生效、不可撤回');
    }
    agreement.sign(d, { userId: id, scene: 'donate', ip: src.ip, ua: src.ua });
  }

  const ts = nowText(Date.now());
  const rec = {
    id: nextDonationId(d),
    donationNo: genDonationNo(d),
    userId: id,
    loveAmount: amount,
    giftLove: giftUse,
    welfareLove: welfareUse,
    cashLove: cashUse,
    amountFen: amountFen,
    platformFen: platformFen,
    merchantFen: merchantFen,
    merchantGiftFen: merchantGiftFen,
    merchantWelfareFen: merchantWelfareFen,
    merchantCashFen: merchantCashFen,
    loveRate: loveRate,
    targetFarmerId: Number(src.targetFarmerId || 0) || 0,
    targetProjectId: targetProject ? Number(targetProject.projectId) : 0,
    blessing: blessing,
    createTime: ts,
  };
  donationsOf(d).unshift(rec);

  if (giftUse > 0) {
    debit(d, {
      userId: id,
      type: TX_TYPE.DONATE,
      bucket: 'gift',
      amount: giftUse,
      baseFen: giftFen,
      loveRate: loveRate,
      refNo: rec.donationNo,
      // R3 文案：捐项目 = 全额公益池（商家份额 0）；定向农户维持 20/80 —— 随目标区分
      remark: (targetProject ? '爱心捐赠（暖心值，全额公益池）' : '爱心捐赠（暖心值）') +
        '，折合 ' + fenText(giftFen) + ' 元',
    });
  }
  if (welfareUse > 0) {
    // R2 新增公益积分扣桶：用户可见「公益积分」口径；定向农户时 1:1 全额划转
    debit(d, {
      userId: id,
      type: TX_TYPE.DONATE,
      bucket: 'welfare',
      amount: welfareUse,
      baseFen: welfareFen,
      loveRate: loveRate,
      refNo: rec.donationNo,
      remark: (targetProject ? '爱心捐赠（公益积分，全额公益池）' : '爱心捐赠（公益积分）') +
        '，折合 ' + fenText(welfareFen) + ' 元',
    });
  }
  if (cashUse > 0) {
    debit(d, {
      userId: id,
      type: TX_TYPE.DONATE,
      bucket: 'cash',
      amount: cashUse,
      baseFen: cashFen,
      loveRate: loveRate,
      refNo: rec.donationNo,
      remark: '爱心捐赠（公益余额），折合 ' + fenText(cashFen) + ' 元',
    });
  }

  /*
   * 农户入账：80% 商家份额按来源进农户账户。
   * 农户必须先绑定 userId（自助入驻/认领后才会有）；未认领的农户只记捐赠台账，
   * 不凭空造一个收款账号。
   */
  if (targetFarmer && Number(targetFarmer.userId || 0)) {
    const farmerUserId = Number(targetFarmer.userId);
    if (merchantCashFen > 0) {
      credit(d, {
        userId: farmerUserId,
        type: TX_TYPE.DONATION_INCOME_CASH,
        bucket: 'cash',
        amount: loveOfFen(merchantCashFen, loveRate),
        baseFen: merchantCashFen,
        loveRate: loveRate,
        refNo: rec.donationNo + ':cash',
        remark: '收到爱心捐赠（可兑）',
        scope: 'merchant',
      });
    }
    if (merchantGiftFen > 0) {
      credit(d, {
        userId: farmerUserId,
        type: TX_TYPE.DONATION_INCOME_GIFT,
        bucket: 'welfare',
        amount: loveOfFen(merchantGiftFen, loveRate),
        baseFen: merchantGiftFen,
        loveRate: loveRate,
        refNo: rec.donationNo + ':gift',
        remark: '收到爱心捐赠（公益积分）',
        scope: 'merchant',
      });
    }
    /*
     * R3（2026-11-30 P1）：公益积分来源的定向捐赠 1:1 全额划给农户（merchantWelfareFen =
     * welfareFen，platform 0）。受赠侧与「签到积分捐赠」同一出口（DONATION_INCOME_GIFT +
     * welfare 桶），refNo 用 ':welfare' 与 ':gift' 区分同单内两段来源，幂等键互不覆盖。
     */
    if (merchantWelfareFen > 0) {
      credit(d, {
        userId: farmerUserId,
        type: TX_TYPE.DONATION_INCOME_GIFT,
        bucket: 'welfare',
        amount: loveOfFen(merchantWelfareFen, loveRate),
        baseFen: merchantWelfareFen,
        loveRate: loveRate,
        refNo: rec.donationNo + ':welfare',
        remark: '收到爱心捐赠（公益积分）',
        scope: 'merchant',
      });
    }
  }

  notify.push(
    d, id, notify.TYPE.FUND,
    '爱心捐赠成功',
    '已捐出 ' + amount + ' 爱心值（折合 ' + fenText(amountFen) + ' 元），捐赠编号 ' + rec.donationNo +
      '。捐赠不可撤回，感谢你支持助残农户。当前余额 ' + (balance - amount) + ' 爱心值。',
    { noticeKey: 'donation:' + rec.donationNo }
  );
  /*
   * 运营端也需要一条实时消息：捐赠台账是只读的，运营不会主动刷新；
   * 尤其定向捐赠给未绑定小程序账号的农户时，需要人工认领户主，否则受赠方永远收不到通知。
   */
  const adminRules = require('./adminRules');
  const targetText = targetFarmer
    ? '定向农户「' + targetFarmer.name + '」'
    : (targetProject ? '公益项目「' + targetProject.title + '」' : '助残公益池');
  adminRules.pushAdminMessage(
    d, 'fund', '收到爱心捐赠',
    '用户 #' + id + ' 捐出 ' + amount + ' 爱心值（折合 ¥' + fenText(amountFen) + '）→ ' + targetText +
      '，捐赠编号 ' + rec.donationNo,
    '/fund/donation',
    'donation-admin:' + rec.donationNo
  );
  if (targetFarmer && !Number(targetFarmer.userId || 0)) {
    adminRules.pushAdminMessage(
      d, 'fund', '捐赠受益农户未绑定账号',
      '农户「' + targetFarmer.name + '」收到爱心捐赠，但尚未绑定小程序账号，受赠通知无法送达，请协助认领。',
      '/farmer',
      'donation-unbound:' + rec.donationNo
    );
  }
  // 结果卡直接带去向：定向捐赠显示农户名，公共池显示「助残公益池」——不用前端再猜
  const out = donationView(rec, true);
  out.targetFarmerId = rec.targetFarmerId;
  if (rec.targetFarmerId) {
    const tf = (d.farmers || []).filter(function (f) {
      return Number(f.farmerId) === Number(rec.targetFarmerId);
    })[0];
    out.targetName = (tf && tf.name) || '';
  }

  /*
   * P2 回捐闭环检测（2026-12-04 接入）。
   *
   * A→B农户、且同时存在 B→A农户 的双向捐赠，是对敲刷单的典型形态
   * （双方给彼此的店充量、互相把公示数据做高）。
   * 监控语义：命中只落 riskEvents + 推运营消息，**不阻断**本次捐赠 ——
   * 捐赠已扣款入账，事后撤销要走退款流程，故不在资金链路里硬拦。
   *
   * 包在 try 里：风控是增量能力，任何异常都不能把已成功的捐赠打成 500。
   */
  if (rec.targetFarmerId) {
    try {
      const riskBoard = require('./riskBoard');
      const hit = riskBoard.detectDonationLoop(d, rec);
      if (hit) {
        riskEvents.record(d, {
          type: 'donation_loop',
          rule: 'DONATE_LOOP',
          userId: Number(hit.userA || 0),
          targetFarmerId: Number(hit.farmerId || 0),
          targetProjectId: 0,
          amount: Number(rec.loveAmount || 0),
          // 回捐闭环只预警、不拦截：捐赠已入账，撤销要走退款流程
          blocked: false,
        });
      }
    } catch (e) {
      // 风控失败不影响捐赠结果
    }
  }
  return out;
}

function donationView(x, forMp) {
  if (!x) return null;
  const v = {
    donationNo: x.donationNo,
    userId: Number(x.userId),
    loveAmount: x.loveAmount,
    giftLove: Number(x.giftLove || 0),
    welfareLove: Number(x.welfareLove || 0),
    cashLove: Number(x.cashLove || 0),
    amountFen: x.amountFen,
    amountText: fenText(x.amountFen),
    loveRate: x.loveRate,
    targetProjectId: Number(x.targetProjectId || 0),
    targetType: Number(x.targetProjectId || 0) ? 'project'
      : (Number(x.targetFarmerId || 0) ? 'farmer' : 'legacy'),
    blessing: x.blessing || '',
    createTime: x.createTime,
  };
  if (!forMp) {
    // 台账口径：拆分两列 + 归因农户
    v.platformFen = Number(x.platformFen || 0);
    v.merchantFen = Number(x.merchantFen || 0);
    v.merchantGiftFen = Number(x.merchantGiftFen || 0);
    v.merchantWelfareFen = Number(x.merchantWelfareFen || 0);
    v.merchantCashFen = Number(x.merchantCashFen || 0);
    v.targetFarmerId = Number(x.targetFarmerId || 0);
  }
  return v;
}

/** 我的捐赠记录（C 端） */
function myDonations(d, userId, q) {
  const id = Number(userId || 0);
  // 定向去向要落到农户名：公示口径「这笔捐给了谁」，用户才能核对自己的每一笔
  const farmersById = {};
  (d.farmers || []).forEach(function (f) { farmersById[Number(f.farmerId)] = f.name || ''; });
  const charity = require('./charityProject');
  const projectsById = {};
  charity.allOf(d).forEach(function (p) { projectsById[Number(p.projectId || 1)] = p.title || ''; });
  const list = donationsOf(d).filter(function (x) { return Number(x.userId) === id; });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (x) {
    const v = donationView(x, true);
    v.targetFarmerId = Number(x.targetFarmerId || 0) || 0;
    v.targetProjectId = Number(x.targetProjectId || 0) || (v.targetFarmerId ? 0 : 1);
    v.targetName = v.targetFarmerId
      ? (farmersById[v.targetFarmerId] || '')
      : (projectsById[v.targetProjectId] || '助残帮扶计划');
    return v;
  });
  return page;
}

/** 运营端捐赠台账（20/80 拆分独立核算） */
function listDonations(d, q) {
  let list = donationsOf(d).slice();
  const kw = q && q.keyword ? String(q.keyword).trim() : '';
  if (kw) {
    // 三本台账（爱心值 / 公益时长 / 捐赠）搜索口径统一：昵称与用户 ID 都能搜到
    list = list.filter(function (x) {
      return String(x.donationNo).indexOf(kw) > -1 ||
        String(x.userId).indexOf(kw) > -1 ||
        userNameOf(d, x.userId).indexOf(kw) > -1;
    });
  }
  list.sort(function (a, b) { return String(b.createTime).localeCompare(String(a.createTime)); });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (x) {
    const v = donationView(x, false);
    v.userName = userNameOf(d, x.userId);
    const projectId = Number(x.targetProjectId || 0) ||
      (Number(x.targetFarmerId || 0) ? 0 : 1);
    const project = projectId ? require('./charityProject').detailOf(d, projectId) : null;
    v.targetProjectId = projectId;
    v.targetProjectName = project ? project.title : '';
    return v;
  });
  return page;
}


/* ---------------- 公益时长 ----------------
 *
 * 口径（2026-11-12 客户拍板，取代 2026-10-28 的爱心值兑换口径）：
 *   - **购物自动获得**：订单确认收货（DONE）时，商品实付每满 ¥10 得 1 小时，
 *     不足 ¥10 的部分不计；金额取 `payAmount - freightAmount`（运费不参与赠送）；
 *   - **运营端可发放**：超级管理员/运营专员凭 `fund:duration:grant` 直接发放，
 *     必须填写原因，写操作日志并给用户发站内信；
 *   - **爱心值兑换出口下线**：不再接受新的兑换申请（durationApply 返回 40085），
 *     历史待审核单仍可由运营端审核，历史已发放记录保留只读；
 *   - 退款回收：订单退款时追加一条 `order_refund` 支出记录，冲回该单已发放的时长；
 *   - 余额 = 已发放记录的方向 × 小时数之和；未来「公益时长兑换服务」只需新增
 *     direction = -1 的 `service` 记录，不改账本结构。
 *
 * 同一订单的发放/回收都以 `source + refNo` 幂等，重复确认收货或重复退款不会重复记账。
 * 文案红线：「志愿时长」对外一律叫**「公益时长」**（禁「志愿北京」等关联词）。
 */

const DURATION_STATUS = { PENDING: 0, ISSUED: 1, REJECTED: 2 };
const DURATION_STATUS_TEXT = ['待审核', '已发放', '已拒绝'];

/** 公益时长账本来源 */
const DURATION_SOURCE = {
  ORDER: 'order',                 // 购物获得（确认收货时自动入账）
  ORDER_REFUND: 'order_refund',   // 订单退款收回
  ADMIN_GRANT: 'admin_grant',     // 运营端发放
  LOVE_EXCHANGE: 'love_exchange', // 历史爱心值兑换（不再新增）
  SERVICE: 'service',             // 未来：公益时长兑换服务（direction = -1）
};

const DURATION_SOURCE_TEXT = {
  order: '购物获得',
  order_refund: '退款收回',
  admin_grant: '平台发放',
  love_exchange: '爱心值兑换',
  service: '服务兑换',
};

const DURATION_DIRECTION = { IN: 1, OUT: -1 };
const DURATION_DIRECTION_TEXT = { 1: '入账', '-1': '出账' };

/** 购物赠送比例：实付每 1000 分（¥10）得 1 小时 */
const DURATION_EARN_FEN_PER_HOUR = 1000;
/** 运营单次发放上限（防止误输入把账本写爆） */
const DURATION_MAX_GRANT_HOURS = 10000;

/**
 * 历史爱心值兑换档位。2026-11-12 起兑换出口下线：`enabled=false` 时新申请
 * 一律 40085；历史待审核单的 reviewDuration 不受此开关影响，仍可审核。
 */
const DURATION_POLICY = {
  enabled: false,
  // 档位：爱心值个数 → 公益时长小时数（仅用于历史单展示/兜底校验）
  tiers: [
    { love: 100, hours: 2 },
    { love: 500, hours: 10 },
    { love: 1000, hours: 20 },
  ],
};

function durationOrdersOf(d) {
  if (!d.durationOrders) d.durationOrders = [];
  return d.durationOrders;
}

function findDurationOrder(d, id) {
  const n = Number(id || 0);
  if (!n) return null;
  return durationOrdersOf(d).filter(function (x) { return Number(x.id) === n; })[0] || null;
}

function nextDurationId(d) {
  let maxId = 0;
  durationOrdersOf(d).forEach(function (x) { maxId = Math.max(maxId, Number(x.id) || 0); });
  if (!d.seq) d.seq = {};
  d.seq.durationOrder = Math.max(Number(d.seq.durationOrder || 0), maxId) + 1;
  return d.seq.durationOrder;
}

/** 发放编号：GD + yyyyMMdd + 6 位（与 EX / DN 同规则），审核通过时才生成 */
function genDurationCode(d) {
  const head = 'GD' + util.formatTime(Date.now(), 'YYYYMMDD');
  for (let i = 0; i < 20; i++) {
    const no = head + String(util.randInt(100000, 999999));
    if (!durationOrdersOf(d).some(function (x) { return x.code === no; })) return no;
  }
  return head + String(Date.now()).slice(-6);
}

function durationPolicy() {
  return { enabled: DURATION_POLICY.enabled, tiers: DURATION_POLICY.tiers.slice() };
}

/** 个数命中档位则返回档位（hours），否则 null */
function durationTierOf(love) {
  const n = Number(love || 0);
  for (let i = 0; i < DURATION_POLICY.tiers.length; i++) {
    if (Number(DURATION_POLICY.tiers[i].love) === n) return DURATION_POLICY.tiers[i];
  }
  return null;
}

/** 老数据没有 source/direction：一律视为「爱心值兑换」的入账记录 */
function durationSourceOf(x) {
  return (x && x.source) || DURATION_SOURCE.LOVE_EXCHANGE;
}

function durationDirectionOf(x) {
  return Number(x && x.direction) === DURATION_DIRECTION.OUT ? DURATION_DIRECTION.OUT : DURATION_DIRECTION.IN;
}

/** 公益时长余额：只计已发放记录，按 direction × hours 汇总 */
function durationBalanceOf(d, userId) {
  const id = Number(userId || 0);
  if (!id) return 0;
  return durationOrdersOf(d).reduce(function (sum, x) {
    if (Number(x.userId) !== id) return sum;
    if (Number(x.status) !== DURATION_STATUS.ISSUED) return sum;
    return sum + durationDirectionOf(x) * Number(x.hours || 0);
  }, 0);
}

/** 同一来源 + 关联单号只允许一条记录（幂等键） */
function durationRowByRef(d, source, refNo) {
  const no = String(refNo || '');
  if (!no) return null;
  return durationOrdersOf(d).filter(function (x) {
    return durationSourceOf(x) === source && String(x.refNo || '') === no;
  })[0] || null;
}

/**
 * 订单可获得的公益时长：按商品实付（不含运费）每 ¥10 计 1 小时，向下取整。
 * 爱心值抵扣后的实付同样计入 —— 用户真正付出去的钱才算数。
 */
function durationEarnHoursOfOrder(order) {
  if (!order) return 0;
  const pay = Number(order.payAmount || 0);
  const freight = Number(order.freightAmount || 0);
  const goodsPaidFen = Math.max(0, pay - freight);
  return Math.floor(goodsPaidFen / DURATION_EARN_FEN_PER_HOUR);
}

/**
 * 订单确认收货 → 自动发放公益时长（幂等：同一订单号只发一次）。
 * 由 orderState.transition 在进入 DONE 时调用；订单未到 DONE 直接返回 null。
 */
function earnDurationForOrder(d, order) {
  if (!order) return null;
  if (Number(order.status) !== 3) return null; // 3 = DONE
  const orderNo = String(order.orderNo || '');
  const userId = Number(order.userId || 0);
  if (!orderNo || !userId) return null;
  if (durationRowByRef(d, DURATION_SOURCE.ORDER, orderNo)) return null;

  const hours = durationEarnHoursOfOrder(order);
  if (hours <= 0) return null;

  const goodsPaidFen = Math.max(0, Number(order.payAmount || 0) - Number(order.freightAmount || 0));
  const rec = {
    id: nextDurationId(d),
    userId: userId,
    amount: 0,
    hours: hours,
    status: DURATION_STATUS.ISSUED,
    source: DURATION_SOURCE.ORDER,
    direction: DURATION_DIRECTION.IN,
    refNo: orderNo,
    remark: '购物实付 ¥' + fenText(goodsPaidFen) + '，得 ' + hours + ' 小时',
    code: genDurationCode(d),
    reviewNote: '',
    reviewTime: '',
    reviewAdminId: 0,
    reviewAdminName: '系统',
    createTime: nowText(Date.now()),
  };
  durationOrdersOf(d).unshift(rec);
  notify.push(
    d, userId, notify.TYPE.FUND, '公益时长到账 +' + hours + ' 小时',
    '订单 ' + orderNo + ' 已确认收货，实付商品金额满 ¥10 赠 1 小时，本次得 ' + hours +
      ' 小时公益时长。当前共 ' + durationBalanceOf(d, userId) + ' 小时，可在「我的爱心 → 公益时长」查看。',
    { noticeKey: 'duration-order-earn:' + orderNo }
  );
  return rec;
}

/**
 * 订单退款 → 收回该单已发放的公益时长（幂等：同一订单号只冲回一次）。
 * 未发放过（没到 DONE 就退款）的订单直接跳过，不会产生负数记录。
 */
function reverseDurationForOrder(d, order) {
  if (!order) return null;
  const orderNo = String(order.orderNo || '');
  const userId = Number(order.userId || 0);
  if (!orderNo || !userId) return null;
  const earned = durationRowByRef(d, DURATION_SOURCE.ORDER, orderNo);
  if (!earned) return null;
  if (durationRowByRef(d, DURATION_SOURCE.ORDER_REFUND, orderNo)) return null;
  const hours = Number(earned.hours || 0);
  if (hours <= 0) return null;

  const rec = {
    id: nextDurationId(d),
    userId: userId,
    amount: 0,
    hours: hours,
    status: DURATION_STATUS.ISSUED,
    source: DURATION_SOURCE.ORDER_REFUND,
    direction: DURATION_DIRECTION.OUT,
    refNo: orderNo,
    remark: '订单退款，收回购物获得的 ' + hours + ' 小时',
    code: genDurationCode(d),
    reviewNote: '',
    reviewTime: '',
    reviewAdminId: 0,
    reviewAdminName: '系统',
    createTime: nowText(Date.now()),
  };
  durationOrdersOf(d).unshift(rec);
  notify.push(
    d, userId, notify.TYPE.FUND, '公益时长收回 -' + hours + ' 小时',
    '订单 ' + orderNo + ' 已退款，该订单赠送的 ' + hours + ' 小时公益时长已收回。当前共 ' +
      durationBalanceOf(d, userId) + ' 小时。',
    { noticeKey: 'duration-order-refund:' + orderNo }
  );
  return rec;
}

/**
 * 运营端发放公益时长。
 * 只增不减：扣减应走退款回收或未来的服务兑换，不在这里允许负数。
 * 必须填写原因（会写进账本与操作日志，用户端可见）。
 */
function grantDuration(d, admin, input) {
  const src = input || {};
  const userId = Number(src.userId || 0);
  if (!userId) throw bizError(40001, '请选择用户');
  const rawHours = Number(src.hours);
  if (!Number.isInteger(rawHours) || rawHours <= 0) {
    throw bizError(40093, '发放小时数必须是正整数');
  }
  if (rawHours > DURATION_MAX_GRANT_HOURS) {
    throw bizError(40093, '单次最多发放 ' + DURATION_MAX_GRANT_HOURS + ' 小时公益时长');
  }
  const reason = String(src.reason || '').trim();
  if (!reason) throw bizError(40094, '请填写发放原因');

  // 与爱心值发放同口径：客户端幂等键跨重试复用，避免响应超时后重复发放。
  const requestNo = String(src.requestNo || '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
  const reqRef = requestNo ? 'REQ-' + requestNo : '';
  if (reqRef) {
    const existed = durationOrdersOf(d).filter(function (x) {
      return Number(x.userId) === userId &&
        durationSourceOf(x) === DURATION_SOURCE.ADMIN_GRANT &&
        String(x.refNo || '') === reqRef;
    })[0];
    if (existed) {
      return Object.assign(durationView(existed, false), {
        balance: durationBalanceOf(d, userId),
        duplicated: true,
      });
    }
  }

  const ts = nowText(Date.now());
  const rec = {
    id: nextDurationId(d),
    userId: userId,
    amount: 0,
    hours: rawHours,
    status: DURATION_STATUS.ISSUED,
    source: DURATION_SOURCE.ADMIN_GRANT,
    direction: DURATION_DIRECTION.IN,
    refNo: '',
    remark: reason.slice(0, 255),
    code: genDurationCode(d),
    reviewNote: '',
    reviewTime: ts,
    reviewAdminId: admin ? Number(admin.adminId || 0) : 0,
    reviewAdminName: admin ? String(admin.name || '') : '',
    createTime: ts,
  };
  rec.refNo = reqRef || rec.code;
  durationOrdersOf(d).unshift(rec);
  const balance = durationBalanceOf(d, userId);
  notify.push(
    d, userId, notify.TYPE.FUND, '公益时长发放 +' + rawHours + ' 小时',
    '平台向你发放了 ' + rawHours + ' 小时公益时长（原因：' + rec.remark +
      '），发放编号 ' + rec.code + '。当前共 ' + balance + ' 小时。',
    { noticeKey: 'duration-grant:' + rec.id }
  );
  return Object.assign(durationView(rec, false), { balance: balance });
}

/**
 * 申请单视图。C 端带审核时间与原因（用户要知道为什么没过），
 * 不带审核人身份（同兑换单口径：知道「能不能」即可，不需要知道「谁审的」）。
 */
function durationView(x, forMp) {
  if (!x) return null;
  const source = durationSourceOf(x);
  const direction = durationDirectionOf(x);
  const hours = Number(x.hours || 0);
  const v = {
    id: Number(x.id),
    userId: Number(x.userId),
    amount: Number(x.amount || 0),
    hours: hours,
    signedHours: direction * hours,
    source: source,
    sourceText: DURATION_SOURCE_TEXT[source] || source,
    direction: direction,
    directionText: DURATION_DIRECTION_TEXT[direction] || '',
    status: x.status,
    statusText: DURATION_STATUS_TEXT[x.status] || '',
    code: x.code || '',
    refNo: x.refNo || '',
    remark: x.remark || '',
    reviewNote: x.reviewNote || '',
    reviewTime: x.reviewTime || '',
    createTime: x.createTime,
  };
  if (!forMp) {
    v.reviewAdminName = x.reviewAdminName || '';
  }
  return v;
}

/**
 * 提交公益时长申请。校验顺序：登录 → 开关 → 档位 → 余额预检。
 * 只挂单不扣钱 —— 真正的扣减在审核通过时（reviewDuration），届时还会再验一次余额。
 */
function durationApply(d, userId, input) {
  const id = Number(userId || 0);
  if (!id) throw bizError(40001, '请先登录');
  if (!DURATION_POLICY.enabled) {
    throw bizError(40085, '公益时长已改为购物自动发放，不再支持爱心值兑换');
  }

  const src = input || {};
  // 档位是固定整数：99.6 曾被 Math.round 收成 100 命中档位，等于多扣用户爱心值
  const raw = Number(src.amount);
  const amount = Number.isFinite(raw) ? Math.round(raw) : 0;
  const tier = Number.isInteger(raw) ? durationTierOf(amount) : null;
  if (!tier) {
    throw bizError(40086, '请选择可兑换的爱心值档位（' +
      DURATION_POLICY.tiers.map(function (t) { return t.love + ' 个'; }).join(' / ') + '）');
  }

  const acc = findAccount(d, id);
  const balance = acc ? Number(acc.balance) : 0;
  if (balance < amount) {
    throw bizError(40072, '爱心值余额不足，当前 ' + balance + ' 爱心值，本次需 ' + amount + ' 爱心值');
  }
  // 2026-11-05 拍板：签到积分只能捐赠，不能换公益时长（与换零钱同规则）。
  // 单独报 40091，前端/客服一眼能看出「不是没值，是这部分不能换时长」。
  const giftForDuration = giftBalanceOf(d, id);
  const welfareForDuration = welfareBalanceOf(d, id);
  const exchangeableForDuration = Math.max(0, balance - giftForDuration - welfareForDuration);
  if (exchangeableForDuration < amount) {
    throw bizError(40091, '每日暖心（签到）/公益积分不能兑换公益时长：' +
      '当前可兑换 ' + exchangeableForDuration + ' 爱心值（来自佣金等奖励），本次需 ' + amount + ' 爱心值');
  }

  const rec = {
    id: nextDurationId(d),
    userId: id,
    amount: amount,
    hours: tier.hours,
    status: DURATION_STATUS.PENDING,
    source: DURATION_SOURCE.LOVE_EXCHANGE,
    direction: DURATION_DIRECTION.IN,
    refNo: '',
    remark: '爱心值兑换 ' + tier.hours + ' 小时（待审核）',
    code: '',
    reviewNote: '',
    reviewTime: '',
    reviewAdminId: 0,
    reviewAdminName: '',
    createTime: nowText(Date.now()),
  };
  durationOrdersOf(d).unshift(rec);
  notify.push(
    d, id, notify.TYPE.FUND, '公益时长申请已提交',
    '申请用 ' + amount + ' 爱心值兑换 ' + tier.hours + ' 小时公益时长，已提交运营审核，审核通过后才扣减爱心值。',
    { noticeKey: 'duration-apply:' + rec.id }
  );
  require('./adminRules').pushAdminMessage(
    d, 'fund', '公益时长待审核',
    '用户 #' + id + ' 申请 ' + amount + ' 爱心值兑换 ' + tier.hours + ' 小时公益时长，请审核。',
    '/fund/duration',
    'duration-apply-admin:' + rec.id
  );
  return durationView(rec, true);
}

/** 我的公益时长申请（C 端） */
function myDurations(d, userId, q) {
  const id = Number(userId || 0);
  let list = durationOrdersOf(d).filter(function (x) { return Number(x.userId) === id; });
  const st = q && q.status;
  if (st !== undefined && st !== '' && st !== null && st !== 'all') {
    list = list.filter(function (x) { return Number(x.status) === Number(st); });
  }
  list = list.slice().sort(function (a, b) {
    return String(b.createTime).localeCompare(String(a.createTime));
  });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (x) { return durationView(x, true); });
  // 余额随页下发：C 端下拉刷新一次就能同时更新余额与记录
  page.balance = durationBalanceOf(d, id);
  page.fenPerHour = DURATION_EARN_FEN_PER_HOUR;
  return page;
}

/** 运营端公益时长申请列表：待审核排前面（同兑换单口径） */
function listDurations(d, q) {
  let list = durationOrdersOf(d).slice();
  const st = q && q.status;
  if (st !== undefined && st !== '' && st !== null && st !== 'all') {
    list = list.filter(function (x) { return Number(x.status) === Number(st); });
  }
  const src = q && q.source;
  if (src !== undefined && src !== '' && src !== null && src !== 'all') {
    list = list.filter(function (x) { return durationSourceOf(x) === String(src); });
  }
  const kw = q && q.keyword ? String(q.keyword).trim() : '';
  if (kw) {
    // 与爱心值台账同口径：运营手上有昵称、不一定有用户 ID，两种都要能搜到
    list = list.filter(function (x) {
      if (String(x.code || '').indexOf(kw) > -1 ||
        String(x.refNo || '').indexOf(kw) > -1 ||
        String(x.remark || '').indexOf(kw) > -1 ||
        String(x.userId).indexOf(kw) > -1) return true;
      return userNameOf(d, x.userId).indexOf(kw) > -1;
    });
  }
  list.sort(function (a, b) {
    const sa = Number(a.status) === DURATION_STATUS.PENDING ? 0 : 1;
    const sb = Number(b.status) === DURATION_STATUS.PENDING ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return String(b.createTime).localeCompare(String(a.createTime));
  });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (x) {
    const v = durationView(x, false);
    v.userName = userNameOf(d, x.userId);
    return v;
  });
  return page;
}

/**
 * 运营端审核公益时长申请
 *
 * pass  ：**此时才扣爱心值**（TX_TYPE.DURATION，refNo = 发放编号）+ 发编号；
 *         扣之前再验一次余额 —— 申请到审核之间余额可能被兑换/捐赠花掉，
 *         不足就 40072 让运营改判拒绝，绝不能把单挂成「已发放」却没扣到钱。
 * reject：不扣钱，记录原因。
 * 只有 status=0 能被处理，其余一律 40088（资金动作不能重放）。
 */
async function reviewDuration(d, admin, input) {
  const src = input || {};
  const rec = findDurationOrder(d, src.id);
  if (!rec) throw bizError(40087, '公益时长申请单不存在');
  if (Number(rec.status) !== DURATION_STATUS.PENDING) {
    throw bizError(40088, '申请单已是「' + (DURATION_STATUS_TEXT[rec.status] || '未知状态') + '」，不能重复处理');
  }
  const action = String(src.action || '');
  if (action !== 'pass' && action !== 'reject') {
    throw bizError(40088, '处理动作非法：只能是 pass（通过发放）/ reject（拒绝）');
  }

  const ts = nowText(Date.now());
  if (action === 'pass') {
    const acc = findAccount(d, rec.userId);
    const balance = acc ? Number(acc.balance) : 0;
    if (balance < rec.amount) {
      throw bizError(40072, '用户当前爱心值余额不足（' + balance + ' 个，需 ' + rec.amount +
        ' 个），无法发放；可改判拒绝');
    }
    // 2026-11-05 拍板：审核通过时的二次校验同样只认可兑部分（签到积分不能换时长）
    const giftAtReview = giftBalanceOf(d, rec.userId);
    const welfareAtReview = welfareBalanceOf(d, rec.userId);
    const exchangeableAtReview = Math.max(0, balance - giftAtReview - welfareAtReview);
    if (exchangeableAtReview < rec.amount) {
      throw bizError(40091, '该用户可兑换爱心值不足（可兑 ' + exchangeableAtReview +
        ' 个，需 ' + rec.amount + ' 个；签到积分/公益积分不可兑换），无法发放；可改判拒绝');
    }
    await claim({
      table: 'duration_orders', pk: 'id', id: rec.id,
      expect: 'status = 0', set: { status: DURATION_STATUS.ISSUED },
      conflictCode: 40088,
      conflictMessage: '该公益时长申请已被其他管理员处理，请刷新',
    });
    rec.code = genDurationCode(d);
    rec.status = DURATION_STATUS.ISSUED;
    rec.source = DURATION_SOURCE.LOVE_EXCHANGE;
    rec.direction = DURATION_DIRECTION.IN;
    rec.refNo = rec.code;
    rec.remark = '爱心值兑换 ' + rec.hours + ' 小时';
    debit(d, {
      userId: rec.userId,
      type: TX_TYPE.DURATION,
      bucket: 'cash',
      amount: rec.amount,
      refNo: rec.code,
      remark: '兑换公益时长 ' + rec.hours + ' 小时',
    });
    notify.push(
      d, rec.userId, notify.TYPE.FUND,
      '公益时长发放成功',
      rec.amount + ' 爱心值已兑换 ' + rec.hours + ' 小时公益时长，发放编号 ' + rec.code +
        '。当前余额 ' + (balance - rec.amount) + ' 爱心值。'
    );
  } else {
    await claim({
      table: 'duration_orders', pk: 'id', id: rec.id,
      expect: 'status = 0', set: { status: DURATION_STATUS.REJECTED },
      conflictCode: 40088,
      conflictMessage: '该公益时长申请已被其他管理员处理，请刷新',
    });
    rec.status = DURATION_STATUS.REJECTED;
    rec.reviewNote = String(src.reviewNote || '不符合兑换条件').slice(0, 128);
    notify.push(
      d, rec.userId, notify.TYPE.FUND,
      '公益时长申请未通过',
      '用 ' + rec.amount + ' 爱心值兑换 ' + rec.hours + ' 小时公益时长的申请未通过，原因：' +
        rec.reviewNote + '。爱心值未扣减。公益时长现已改为购物自动发放，也可等待平台发放。'
    );
  }

  rec.reviewAdminId = admin ? Number(admin.adminId || 0) : 0;
  rec.reviewAdminName = admin ? String(admin.name || '') : '';
  rec.reviewTime = ts;
  return durationView(rec, false);
}


/**
 * 跑一遍到点计入（幂等，可重复执行）
 *
 * 由定时扫描器调用；也供补账与自测直接调用。
 * @returns {object} 各来源本次入账条数
 */
/**
 * 佣金是否允许解冻/折算爱心值。
 *
 * 只认「订单已完成且快照未回冲」：售后中（5）、已退款（6）、已取消（4）、
 * 待发货/待收货都不得入账。否则用户可以在冻结期满前后发起退款，
 * 佣金先折成爱心值，退款审核完成后再扣回 —— 中间存在花掉再负余额的套利窗口。
 */
function orderEligibleForCommission(d, orderNo) {
  const no = String(orderNo || '');
  if (!no) return false;
  const order = (d.orders || []).filter(function (o) {
    return String(o.orderNo) === no;
  })[0];
  if (!order || Number(order.status) !== BIZ.enums.orderStatus.DONE) return false;
  const snap = (d.settlementSnapshots || []).filter(function (s) {
    return String(s.orderNo) === no;
  })[0];
  if (snap && Number(snap.status) === 3) return false;
  return true;
}

function runDue(d, now) {
  const t = now || Date.now();
  const out = { commission: 0, referral: 0, selfDeduct: 0, buyBonus: 0 };

  // ① 佣金解冻：失效（status=3）直接跳过 —— 退款佣金永不产生爱心值
  (d.commissionRecords || []).forEach(function (c) {
    if (Number(c.status) === BIZ.enums.commissionStatus.INVALID) return;
    if (!c.freezeUntil || Number(c.freezeUntil) > t) return;
    // 只处理一级分销佣金；历史代理佣金（type=2）不得折爱心值
    if (Number(c.commissionType) !== BIZ.enums.commissionType.DIST) return;
    if (!orderEligibleForCommission(d, c.orderNo)) return;
    if (!(Number(c.amountFen) > 0)) return;
    const type = c.shareRole === 'upline' ? TX_TYPE.REFERRAL : TX_TYPE.COMMISSION;
    const tx = credit(d, {
      userId: c.toUserId,
      type: type,
      baseFen: c.amountFen,
      loveRate: loveRateOf(d, c.orderNo),
      refNo: c.orderNo,
      remark: '订单 ' + c.orderNo + (type === TX_TYPE.REFERRAL ? ' 推荐奖励解冻' : ' 回馈解冻'),
    });
    if (tx) out[type === TX_TYPE.REFERRAL ? 'referral' : 'commission'] += 1;
  });

  /*
   * ② 自购抵扣：不再计入爱心值（2026-10-27 拍板）。
   *
   * 抵扣额 = 佣金池全额，已经在「实付 = 原价 − 抵扣」里以现金形式给过买家；
   * 这里再按同汇率记一遍，等于同一份钱发两次（付 80 又拿回 20，实打 4 折）。
   * 自购抵扣与买货赠送都已下线（2026-10-27 / 2026-11-02），
   * 自购不再有任何额外积分途径。
   * 历史流水里已有的 self_deduct 记录保持原样，只读不撤、不再新增。
   */

  /*
   * ③ 买货赠送：2026-11-02 产品决定删除。
   *
   * 「实付 × 100% 全额返爱心值」在 10:1 汇率下就是 100% 返现，
   * 且每笔订单（含首单、含自购）都发，形成「买→返→换零钱→再买」闭环。
   * 该途径已整条下线：不再计算系数、不再产生新流水；
   * 历史 buy_bonus 流水保留只读，退款回收仍按原金额冲正（见 revokeByOrder）。
   */
  return out;
}

/**
 * 退款回收：把该单已入账的爱心值收回来
 *
 * 口径来源：客户 2026-10-26 拍板「退款要回收爱心值」，取代此前「已发放不回冲」。
 * PPT 与旧规格写的是不回冲 —— 按客户口径执行，PPT 这一条不再作为依据。
 *
 * 三条实现约束：
 *   ① 不改历史流水，只**追加**一条 `refund_reverse` 支出流水 —— 入账与回收各自留痕，
 *      运营对账能看到「先给后收」的完整链路，而不是把入账记录抹掉。
 *   ② 幂等键带来源类型（refNo = 单号:来源类型）：同一单的佣金、推荐奖励、自购抵扣
 *      各自可以被回收一次，重复调用不会重复扣。
 *   ③ 只回收已入账的（解冻后的）；未解冻就退款的单根本没有流水，佣金置失效即永不产生。
 *
 * @returns {{count:number, amount:number, overdraft:number[]}}
 */
function revokeByOrder(d, orderNo) {
  const no = String(orderNo || '');
  const result = { count: 0, amount: 0, overdraft: [] };
  if (!no) return result;

  const origins = txsOf(d).filter(function (t) {
    return String(t.refNo) === no &&
      Number(t.direction) === DIRECTION.IN &&
      REVOKABLE_TYPES.indexOf(t.type) > -1;
  });

  const ts = nowText(Date.now());
  origins.forEach(function (origin) {
    const userId = Number(origin.userId || 0);
    if (!userId) return;
    // 幂等：同一单同一来源类型只回收一次
    const refNo = no + ':' + origin.type;
    if (hasTx(d, userId, TX_TYPE.REFUND_REVERSE, refNo)) return;

    const amount = roundLove(origin.amount);
    if (!(amount > 0)) return;

    const acc = accountOf(d, userId);
    // 全额扣回，不截断：账要真。本期爱心值没有消耗出口（兑换属批次 3），
    // 余额被扣成负数只可能是数据异常，verify() 会把负余额当异常报出来。
    acc.balance = roundLove(Number(acc.balance || 0) - amount);
    acc.totalOut = roundLove(Number(acc.totalOut || 0) + amount);
    acc.version = Number(acc.version || 0) + 1;
    acc.updateTime = ts;
    if (acc.balance < 0) {
      acc.overdraft = true;
      if (result.overdraft.indexOf(userId) === -1) result.overdraft.push(userId);
    }

    d.seq.loveTx = (d.seq.loveTx || 0) + 1;
    const tx = {
      id: d.seq.loveTx,
      userId: userId,
      type: TX_TYPE.REFUND_REVERSE,
      typeText: TX_TYPE_TEXT[TX_TYPE.REFUND_REVERSE],
      direction: DIRECTION.OUT,
      directionText: DIRECTION_TEXT[-1],
      amount: amount,
      balanceAfter: acc.balance,
      // 沿用原流水的基数与汇率：回收多少由当时怎么算的说了算，不看今天的配置
      baseFen: Number(origin.baseFen || 0),
      loveRate: Number(origin.loveRate || 0),
      refNo: refNo,
      remark: '订单 ' + no + ' 退款，收回' +
        (TX_TYPE_TEXT[origin.type] || origin.type) + ' ' + amount + ' 爱心值',
      createTime: ts,
    };
    txsOf(d).unshift(tx);

    result.count += 1;
    result.amount += amount;

    notify.push(
      d, userId, notify.TYPE.FUND,
      '退款回收 爱心值 -' + amount,
      '订单 ' + no + ' 已退款，此前按 1 元 = ' + (tx.loveRate || 0) +
        ' 爱心值折算的 ' + amount + ' 爱心值已收回，当前余额 ' + acc.balance + ' 爱心值。'
    );
  });

  return result;
}

/** 账户视图（C 端与服务端共用口径）；纯查询，不建账户 */
function summaryOf(d, userId) {
  const acc = findAccount(d, userId);
  const monthKey = util.formatTime(Date.now(), 'YYYY-MM');
  const mine = txsOf(d).filter(function (t) { return Number(t.userId) === Number(userId); });
  const monthIn = roundLove(mine.filter(function (t) {
    return Number(t.direction) === DIRECTION.IN && String(t.createTime).slice(0, 7) === monthKey;
  }).reduce(function (s, t) { return s + roundLove(t.amount); }, 0));

  const p = exchangePolicy(d);
  const dp = donatePolicy(d);
  const cfg = settlementConfig.effective(d, {}).config;
  const balance = acc ? roundLove(acc.balance) : 0;
  // 展示口径：gift/welfare 各自不超过总余额，可兑部分为剩余
  const gift = roundLove(Math.min(giftBalanceOf(d, userId), balance));
  const welfare = roundLove(Math.min(welfareBalanceOf(d, userId), Math.max(0, balance - gift)));
  const cashBalance = roundLove(Math.max(0, balance - gift - welfare));
  const exp = expiringOf(d, userId);
  return {
    userId: Number(userId),
    balance: balance,
    // 分桶展示：可兑零钱 / 仅可捐赠（签到积分）/ 公益积分（农户收到的签到捐赠）
    giftBalance: gift,
    welfareBalance: welfare,
    cashBalance: cashBalance,
    exchangeableBalance: cashBalance,
    // L8：快到期提醒。expiringLove=近 N 天将到期数量（0=没有）；nextExpireAt 为最近一笔到期时间。
    // 老服务端不下发这两字段时前端不渲染提示（向后兼容）。
    expiringLove: exp.expiring,
    nextExpireAt: exp.nextExpireAt,
    loveExpireDays: exp.expireDays,
    loveExpireRemindDays: exp.remindDays,
    totalIn: acc ? roundLove(acc.totalIn) : 0,
    totalOut: acc ? roundLove(acc.totalOut) : 0,
    monthIn: monthIn,
    // 展示参数：汇率、兑换开关、起兑额与单笔上限（C 端兑换页直接用，不在前端另存一份默认值）
    loveRate: p.loveRate,
    exchangeEnabled: p.enabled,
    exchangeMinFen: p.minFen,
    exchangeMinText: fenText(p.minFen),
    exchangeMaxFen: p.maxFen,
    exchangeMaxText: p.maxFen > 0 ? fenText(p.maxFen) : '',
    // 捐赠出口（F 批次）：C 端入口置灰用
    donateEnabled: dp.enabled,
    donateMinLove: dp.minLove,
    dailyStayLove: Number(cfg.dailyStayLove) || 0,
    stayStreak7Love: Number(cfg.stayStreak7Love) || 0,
    afterSaleDays: require('./settlementConfig').daysOf(cfg.afterSaleDays, 7),
    // 公益时长（2026-11-12 新口径）：购物自动发放 + 运营发放，余额与规则随 summary 下发
    // 旧字段 durationEnabled 的历史语义是「爱心值兑换入口开放」，必须保持兼容；
    // 新客户端用 durationVisible 判断是否展示公益时长卡片。
    durationEnabled: DURATION_POLICY.enabled,
    durationVisible: true,
    durationBalance: durationBalanceOf(d, userId),
    durationFenPerHour: DURATION_EARN_FEN_PER_HOUR,
    // 历史爱心值兑换出口已下线；前台不再展示档位选择
    durationExchangeEnabled: DURATION_POLICY.enabled,
    durationTiers: DURATION_POLICY.tiers.map(function (t) {
      return { love: t.love, hours: t.hours };
    }),
    withdrawEnabled: false,
    records: mine.length,
    // P1（2026-11-30）：待入账爱心值随 summary 下发（C 端三账户卡片「待入账」小字）。
    // 复用 pendingOf —— 它的判定与 runDue 严格同源，「该入的账没有对应流水」就是待入账；
    // 这里只增不改既有字段，老客户端多拿到一个未知字段不受影响。
    pendingLove: pendingOf(d, userId).total,
  };
}

function txView(t) {
  /*
   * 正负号口径（问题8：后台记 +2 收入、用户端却显示 -2）：
   *
   * 符号**只由 direction 决定**，绝不允许前端/展示层用「类型名」之类的启发式去猜 ——
   * 「每日暖心」是固定值入账（credit → direction=1），按类型猜符号就会把它算成支出。
   * 顺手下发 sign / amountText，让所有端不再自己拼符号。
   *
   * 这里用 Number() 而不是 === 1：老数据的 direction 可能存成字符串 '1'，
   * 严格等于恒为 false，收入就会被显示成减号。
   */
  const isIn = Number(t.direction) === 1;
  const sign = isIn ? '+' : '-';
  return {
    id: t.id,
    type: t.type,
    typeText: t.typeText || TX_TYPE_TEXT[t.type] || '',
    direction: t.direction,
    directionText: t.directionText || DIRECTION_TEXT[t.direction] || '',
    bucket: t.bucket || '',
    sign: sign,
    amount: roundLove(t.amount),
    amountText: sign + roundLove(t.amount),
    balanceAfter: roundLove(t.balanceAfter),
    baseFen: t.baseFen,
    baseText: (Number(t.baseFen || 0) / 100).toFixed(2),
    loveRate: t.loveRate,
    refNo: t.refNo,
    remark: t.remark,
    createTime: t.createTime,
    // L8：有效期随流水下发（0/缺省 = 永久有效）。C 端流水页据此显示「有效期至 …」
    expireAt: Number(t.expireAt || 0),
  };
}

/**
 * C 端流水视图：正文与备注一律换成爱心值口径
 *
 * 老流水的 typeText / remark 是入账当时写死的（带「佣金」二字），这里在视图层
 * 归一到 C 端口径，不回改历史数据 —— 与「退款回收不改历史流水」同一个原则。
 */
function txViewMp(t) {
  const v = txView(t);
  v.typeText = TX_TYPE_TEXT_MP[t.type] || v.typeText;
  v.remark = String(v.remark || '')
    .replace(/佣金/g, '回馈')
    .replace(/提现/g, '换零钱');
  return v;
}

/** 我的流水（分页 + 按来源筛选） */
function myRecords(d, userId, q) {
  let list = txsOf(d).filter(function (t) { return Number(t.userId) === Number(userId); });
  const type = q && q.type;
  if (type && type !== 'all') {
    // 支出是一类方向而不是某个 type：捐赠 / 公益时长 / 换零钱 / 退款回收都算
    if (type === 'expense') list = list.filter(function (t) { return Number(t.direction) === -1; });
    else list = list.filter(function (t) { return t.type === type; });
  }
  // 最新的在最上面：MySQL 快照按主键升序回填，不能依赖数组顺序。
  // 客户 2026-11-13 反馈「我的爱心是时间从远到近」，根因就是这里没排序。
  list.sort(function (a, b) {
    const diff = Number(b.id || 0) - Number(a.id || 0);
    if (diff !== 0) return diff;
    return String(b.createTime || '').localeCompare(String(a.createTime || ''));
  });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(txViewMp);
  return page;
}

/**
 * 待入账爱心值：已经赚到、但还没写进余额的那部分
 *
 * 判定与 runDue 严格同源 —— 「该入的账没有对应流水」就是待入账。
 * 不按 status / freezeUntil 推断，因为跑批有节拍差：刚过解冻点、还没轮到扫描的
 * 那几分钟里，按状态判断会同时看到「冻结中 0」和「余额没涨」，凭空少一笔。
 */
function pendingOf(d, userId) {
  const id = Number(userId || 0);
  const out = { total: 0, commission: 0, referral: 0, selfDeduct: 0, buyBonus: 0, count: 0, nextFreezeAt: 0 };
  if (!id) return out;

  const done = {};
  txsOf(d).forEach(function (t) {
    if (t.direction !== DIRECTION.IN) return;
    done[Number(t.userId) + '|' + t.type + '|' + t.refNo] = true;
  });

  const bump = function (key, amount, freezeUntil) {
    out[key] += amount;
    out.total += amount;
    out.count += 1;
    const at = Number(freezeUntil || 0);
    if (at && (!out.nextFreezeAt || at < out.nextFreezeAt)) out.nextFreezeAt = at;
  };

  (d.commissionRecords || []).forEach(function (c) {
    if (Number(c.toUserId) !== id) return;
    if (Number(c.status) === BIZ.enums.commissionStatus.INVALID) return;
    if (Number(c.commissionType) !== BIZ.enums.commissionType.DIST) return;
    if (!orderEligibleForCommission(d, c.orderNo)) return;
    const type = c.shareRole === 'upline' ? TX_TYPE.REFERRAL : TX_TYPE.COMMISSION;
    if (done[id + '|' + type + '|' + c.orderNo]) return;
    bump(type === TX_TYPE.REFERRAL ? 'referral' : 'commission',
      loveOfFen(c.amountFen, loveRateOf(d, c.orderNo)), c.freezeUntil);
  });

  // 买货赠送已下线（2026-11-02）：不再产生 buyBonus 待入账；
  // 历史 buy_bonus 流水仍可在流水页查看，buyBonus 字段保留给前端兼容（恒为 0）。

  return out;
}

/** 用户昵称/头像（运营端展示与检索用；不下发 openid 等身份凭据） */
function userBriefOf(d, userId) {
  const id = Number(userId || 0);
  const u = (d.users || []).filter(function (x) { return Number(x.userId) === id; })[0];
  return {
    userId: id,
    nickname: (u && u.nickname) || ('爱心用户 ' + id),
    avatar: (u && u.avatar) || '',
  };
}

/** 一次构建 userId → 昵称/头像，避免列表里对每条流水都全表扫用户 */
function userBriefMap(d) {
  const map = {};
  (d.users || []).forEach(function (u) {
    const id = Number(u.userId || 0);
    if (!id) return;
    map[String(id)] = {
      userId: id,
      nickname: u.nickname || ('爱心用户 ' + id),
      avatar: u.avatar || '',
    };
  });
  return map;
}

/** 运营端账户列表 */
function listAccounts(d, q) {
  const gifts = giftBalanceMap(d);
  const welfares = welfareBalanceMap(d);
  const users = userBriefMap(d);
  let list = accountsOf(d).slice();
  const kw = q && q.keyword ? String(q.keyword).trim() : '';
  if (kw) {
    // 运营手上有昵称、不一定有数字 ID：两种都要能搜到，否则发爱心值只能靠猜
    list = list.filter(function (a) {
      if (String(a.userId).indexOf(kw) > -1) return true;
      return (users[String(a.userId)] || {}).nickname &&
        String(users[String(a.userId)].nickname).indexOf(kw) > -1;
    });
  }
  list.sort(function (a, b) { return b.balance - a.balance; });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (a) {
    const gift = gifts[String(a.userId)] || 0;
    const welfare = welfares[String(a.userId)] || 0;
    const user = users[String(a.userId)] || userBriefOf(d, a.userId);
    return {
      userId: a.userId,
      nickname: user.nickname,
      avatar: user.avatar,
      balance: roundLove(a.balance),
      // 分桶：gift 只能捐赠；welfare 只能买曝光/公益；exchangeable 可换零钱
      giftBalance: gift,
      welfareBalance: welfare,
      exchangeableBalance: roundLove(Math.max(0, Number(a.balance) - gift - welfare)),
      totalIn: roundLove(a.totalIn),
      totalOut: roundLove(a.totalOut),
      // 账户自身恒等式：不平即数据异常
      balanced: loveEquals(a.balance, Number(a.totalIn) - Number(a.totalOut)),
      createTime: a.createTime,
      updateTime: a.updateTime,
    };
  });
  return page;
}

/** 运营端全量流水 */
function listTransactions(d, q) {
  const users = userBriefMap(d);
  let list = txsOf(d).slice();
  if (q && q.userId) {
    const kw = String(q.userId).trim();
    list = list.filter(function (t) {
      if (String(t.userId) === kw || String(t.userId).indexOf(kw) > -1) return true;
      const u = users[String(t.userId)] || userBriefOf(d, t.userId);
      return u.nickname.indexOf(kw) > -1;
    });
  }
  if (q && q.type && q.type !== 'all') {
    list = list.filter(function (t) { return t.type === q.type; });
  }
  // 运营对账看最新变动：倒序，不依赖 MySQL 快照的物理顺序
  list.sort(function (a, b) {
    const diff = Number(b.id || 0) - Number(a.id || 0);
    if (diff !== 0) return diff;
    return String(b.createTime || '').localeCompare(String(a.createTime || ''));
  });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (t) {
    const v = txView(t);
    const user = users[String(t.userId)] || userBriefOf(d, t.userId);
    v.userId = t.userId;
    v.nickname = user.nickname;
    v.avatar = user.avatar;
    return v;
  });
  return page;
}

/**
 * 运营端用户检索（发放爱心值时选人用）。
 *
 * 为什么单独开一个接口：发放弹窗此前只有一个裸的「用户 ID」输入框，
 * 运营手上通常只有昵称/订单里的昵称，无法反查 ID，等于发不了。
 * 这里只回昵称、头像、ID，不下发 openid / 手机号等身份凭据。
 */
function adminUserList(d, q) {
  const kw = q && q.keyword ? String(q.keyword).trim() : '';
  const briefs = userBriefMap(d);
  let list = (d.users || []).slice();
  if (kw) {
    list = list.filter(function (u) {
      return String(u.userId).indexOf(kw) > -1 ||
        String(u.nickname || '').indexOf(kw) > -1;
    });
  }
  list.sort(function (a, b) { return Number(b.userId) - Number(a.userId); });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (u) {
    const brief = briefs[String(u.userId)] || userBriefOf(d, u.userId);
    return {
      userId: brief.userId,
      nickname: brief.nickname,
      avatar: brief.avatar,
      roleTag: u.roleTag || '',
      createTime: u.createTime || '',
    };
  });
  return page;
}

/**
 * 余额校验（US36）：账户余额 = 累计发放 − 累计消耗，且 = 流水累计
 * 不平的账户逐条列出，供运营对账告警。
 */
function verify(d) {
  const mismatch = [];
  const gifts = giftBalanceMap(d);
  const welfares = welfareBalanceMap(d);
  let totalBalance = 0;
  let totalIn = 0;
  let totalOut = 0;
  accountsOf(d).forEach(function (a) {
    const uid = Number(a.userId);
    const mine = txsOf(d).filter(function (t) { return Number(t.userId) === uid; });
    const flowIn = mine.filter(function (t) { return Number(t.direction) === DIRECTION.IN; })
      .reduce(function (s, t) { return s + roundLove(t.amount); }, 0);
    const flowOut = mine.filter(function (t) { return Number(t.direction) === DIRECTION.OUT; })
      .reduce(function (s, t) { return s + roundLove(t.amount); }, 0);
    totalBalance = roundLove(totalBalance + Number(a.balance));
    totalIn = roundLove(totalIn + Number(a.totalIn));
    totalOut = roundLove(totalOut + Number(a.totalOut));
    const okSelf = loveEquals(a.balance, Number(a.totalIn) - Number(a.totalOut));
    const okFlow = loveEquals(a.balance, flowIn - flowOut) &&
      loveEquals(a.totalIn, flowIn) && loveEquals(a.totalOut, flowOut);
    // 负余额：退款回收是「全额扣回」，理论上一单一人只回收自己入账的那份，
    // 扣成负数只可能是流水异常或有人先花后撤 —— 必须当异常报出来，不能默默放过
    const okNonNegative = Number(a.balance) >= 0;
    // 分桶恒等式：0 ≤ 签到积分 ≤ 总余额；超出说明流水顺序/回收把可兑部分透支了
    const gift = Number(gifts[String(uid)] || 0);
    const welfare = Number(welfares[String(uid)] || 0);
    const okGift = gift >= 0 && welfare >= 0 &&
      roundLove(gift + welfare) <= roundLove(a.balance);
    if (!okSelf || !okFlow || !okNonNegative || !okGift) {
      mismatch.push({
        userId: uid,
        balance: a.balance,
        giftBalance: gift,
        welfareBalance: welfare,
        totalIn: a.totalIn,
        totalOut: a.totalOut,
        flowIn: flowIn,
        flowOut: flowOut,
        reason: !okSelf
          ? '余额 ≠ 累计发放 − 累计消耗'
          : (!okFlow ? '账户累计与流水累计不一致'
            : (!okNonNegative ? '余额为负（回收后透支）' : '签到/公益积分超过总余额（可兑部分被透支）')),
      });
    }
  });
  return {
    accounts: accountsOf(d).length,
    transactions: txsOf(d).length,
    totalBalance: totalBalance,
    totalIn: totalIn,
    totalOut: totalOut,
    balanced: mismatch.length === 0 && loveEquals(totalBalance, totalIn - totalOut),
    mismatch: mismatch,
  };
}

module.exports = {
  TX_TYPE: TX_TYPE,
  TX_TYPE_TEXT: TX_TYPE_TEXT,
  TX_TYPE_TEXT_MP: TX_TYPE_TEXT_MP,
  DIRECTION: DIRECTION,
  DIRECTION_TEXT: DIRECTION_TEXT,
  EXCHANGE_STATUS: EXCHANGE_STATUS,
  EXCHANGE_STATUS_TEXT: EXCHANGE_STATUS_TEXT,
  loveOfFen: loveOfFen,
  roundLove: roundLove,
  loveRateOf: loveRateOf,
  accountOf: accountOf,
  findAccount: findAccount,
  credit: credit,
  grant: grant,
  debit: debit,
  giftBalanceOf: giftBalanceOf,
  welfareBalanceOf: welfareBalanceOf,
  revokeByOrder: revokeByOrder,
  runDue: runDue,
  pendingOf: pendingOf,
  REVOKABLE_TYPES: REVOKABLE_TYPES,
  summaryOf: summaryOf,
  // ---- 积分分桶：签到积分不可兑零钱（2026-11-02） ----
  giftBalanceOf: giftBalanceOf,
  giftBalanceMap: giftBalanceMap,
  txView: txView,
  txViewMp: txViewMp,
  myRecords: myRecords,
  listAccounts: listAccounts,
  listTransactions: listTransactions,
  adminUserList: adminUserList,
  // ---- 换零钱（批次 3） ----
  exchangePolicy: exchangePolicy,
  loveOfExchange: loveOfExchange,
  exchangeApply: exchangeApply,
  myExchanges: myExchanges,
  listExchanges: listExchanges,
  exchangeDetail: exchangeDetail,
  backfillPayee: backfillPayee,
  handleExchange: handleExchange,
  findExchange: findExchange,
  exchangeView: exchangeView,
  // ---- 爱心值有效期（L8） ----
  EXPIRE_TYPES: EXPIRING_TYPES,
  expireAtOf: expireAtOf,
  cashBatchesOf: cashBatchesOf,
  expireDue: expireDue,
  expiringOf: expiringOf,
  remindExpiring: remindExpiring,
  // ---- 爱心捐赠（F 批次） ----
  donatePolicy: donatePolicy,
  donateApply: donateApply,
  myDonations: myDonations,
  listDonations: listDonations,
  donationView: donationView,
  // ---- 商家自捐拦截（P0 2026-11-30）：路由与测试复用 ----
  relatedFarmerIdsOf: relatedFarmerIdsOf,
  assertNotSelfDonation: assertNotSelfDonation,
  projectBeneficiaryFarmerIds: projectBeneficiaryFarmerIds,
  // ---- 公益时长（2026-11-12：购物自动获得 + 运营发放） ----
  DURATION_STATUS: DURATION_STATUS,
  DURATION_SOURCE: DURATION_SOURCE,
  DURATION_SOURCE_TEXT: DURATION_SOURCE_TEXT,
  DURATION_EARN_FEN_PER_HOUR: DURATION_EARN_FEN_PER_HOUR,
  durationPolicy: durationPolicy,
  durationApply: durationApply,
  myDurations: myDurations,
  listDurations: listDurations,
  reviewDuration: reviewDuration,
  durationView: durationView,
  durationBalanceOf: durationBalanceOf,
  durationEarnHoursOfOrder: durationEarnHoursOfOrder,
  earnDurationForOrder: earnDurationForOrder,
  reverseDurationForOrder: reverseDurationForOrder,
  grantDuration: grantDuration,
  verify: verify,
};
