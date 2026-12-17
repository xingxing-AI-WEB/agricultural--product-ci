/**
 * Mock · 爱心值账户与流水
 *
 * 口径与后端 server/src/loveValue.js 一致：
 *   - 爱心值 = round(金额分 × 汇率 ÷ 100)；汇率读结算配置（默认 1 元 = 10 爱心值）
 *   - 幂等键 = (userId, type, refNo)，扫描可重复执行
 *   - 账户余额 = 累计发放 − 累计消耗，且逐笔流水的 balanceAfter 与之衔接
 *   - 佣金「解冻」时按到账金额折算计入（status 0 → 1 之后）；已失效的佣金永不产生爱心值
 *   - 退款回收：订单退款时把已发放的收回（客户 2026-10-26 拍板，取代旧「已发放不回冲」）；
 *     追加一条 refund_reverse 支出流水，不改历史入账记录
 *
 * 单轨：爱心值是推广员唯一可变现资产，出口只有「换零钱」（批次 3 已接真实接口）。
 *   - 只兑整数元：角分会让爱心值出现小数，平台暗补或暗扣，账永远对不平
 *   - 兑换单 loveExchanges 是主表，流水 type=exchange 只是账务投影（refNo = 兑换单号）
 *   - 拒绝退回用**单内汇率快照**，事后改汇率不动老单
 */

const config = require('../config/index');
const util = require('../utils/util');
const SET = require('./settlement');

const LOVE = config.LOVE;
const DIRECTION = LOVE.DIRECTION;

/** 可被退款回收的来源类型（兑换消耗是支出，不在其列） */
const REVOKABLE = ['commission', 'referral', 'self_deduct', 'buy_bonus'];

function accountsOf(d) {
  if (!d.loveAccounts) d.loveAccounts = [];
  return d.loveAccounts;
}

function txsOf(d) {
  if (!d.loveTransactions) d.loveTransactions = [];
  return d.loveTransactions;
}

function findAccount(d, userId) {
  const id = Number(userId || 0);
  return accountsOf(d).filter(function (a) { return Number(a.userId) === id; })[0] || null;
}

function ensureAccount(d, userId) {
  const id = Number(userId || 0);
  let acc = findAccount(d, id);
  if (acc) return acc;
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  acc = { userId: id, balance: 0, totalIn: 0, totalOut: 0, createTime: now, updateTime: now };
  accountsOf(d).push(acc);
  return acc;
}

function nextTxId(d) {
  if (!d.seq) d.seq = {};
  let maxId = 0;
  txsOf(d).forEach(function (t) { maxId = Math.max(maxId, Number(t.id) || 0); });
  d.seq.loveTx = Math.max(Number(d.seq.loveTx || 0), maxId) + 1;
  return d.seq.loveTx;
}

function hasTx(d, userId, type, refNo) {
  return txsOf(d).some(function (t) {
    return Number(t.userId) === Number(userId) && t.type === type && String(t.refNo) === String(refNo);
  });
}

/**
 * 入账（幂等）
 * @returns {object|null} 新建的流水；重复或金额为 0 返回 null
 */
/**
 * 到账提醒（与后端 notify.push 同口径）
 *
 * 解冻由扫描触发，用户不会在看某个页面时"顺手发现"，
 * 不推这条消息，推广员永远不知道自己赚到了。
 * Mock 是单用户环境，消息不带 userId（与 mock 消息中心结构一致）。
 */
function pushFundMessage(d, typeText, amount, refNo, loveRate, balance, opts) {
  const o = opts || {};
  const sign = o.sign || '+';
  if (!Array.isArray(d.messages)) d.messages = [];
  if (!d.seq) d.seq = {};
  if (d.seq.message === undefined) d.seq.message = d.messages.length;
  d.seq.message += 1;
  d.messages.unshift({
    msgId: d.seq.message,
    type: 'fund',
    title: typeText + ' 爱心值 ' + sign + amount,
    content: o.content || ('订单 ' + (refNo || '本单') + ' 已按 1 元 = ' + loveRate +
      ' 爱心值折算入账，当前余额 ' + balance + ' 爱心值。爱心值可在平台内兑换零钱或捐赠助残项目。'),
    time: util.formatTime(Date.now()),
    read: false,
  });
}

function roundLove(value) {
  const n = Number(value || 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function credit(d, input) {
  const userId = Number(input.userId || 0);
  const type = input.type;
  const refNo = String(input.refNo || '');
  if (!userId || !type || !refNo) return null;
  if (hasTx(d, userId, type, refNo)) return null;

  const loveRate = input.loveRate === undefined || input.loveRate === null ? SET.loveRate() : Number(input.loveRate);
  const baseFen = Number(input.baseFen || 0);
  const amount = input.amount !== undefined
    ? roundLove(input.amount) : roundLove(baseFen * loveRate / 100);
  if (!(amount > 0)) return null;

  const acc = ensureAccount(d, userId);
  const meta = LOVE.TYPES[type] || { text: type };
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  acc.balance = roundLove(Number(acc.balance || 0) + amount);
  acc.totalIn = roundLove(Number(acc.totalIn || 0) + amount);
  acc.updateTime = now;

  const tx = {
    id: nextTxId(d),
    userId: userId,
    type: type,
    typeText: meta.text,
    direction: DIRECTION.IN,
    directionText: LOVE.DIRECTION_TEXT[1],
    amount: amount,
    balanceAfter: acc.balance,
    // 换算快照：事后改汇率不影响已入账
    baseFen: baseFen,
    baseText: (baseFen / 100).toFixed(2),
    loveRate: loveRate,
    refNo: refNo,
    orderNo: input.orderNo || '',
    remark: input.remark || meta.desc || '',
    createTime: input.createTime || now,
  };
  txsOf(d).unshift(tx);
  // 铺底数据不推提醒：3 条种子会把消息中心刷成同名的「爱心值 +N」，反而盖住真实业务
  if (!input.silent) {
    pushFundMessage(d, meta.text, amount, refNo, loveRate, acc.balance);
  }
  return tx;
}

/**
 * 消耗（本批次无兑换接口，保留给批次 3 与种子数据构造）
 * @returns {object|null} 余额不足返回 null
 */
function debit(d, input) {
  const userId = Number(input.userId || 0);
  const amount = roundLove(input.amount);
  const acc = ensureAccount(d, userId);
  if (!(amount > 0) || Number(acc.balance || 0) < amount) return null;
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  acc.balance = roundLove(Number(acc.balance || 0) - amount);
  acc.totalOut = roundLove(Number(acc.totalOut || 0) + amount);
  acc.updateTime = now;
  const tx = {
    id: nextTxId(d),
    userId: userId,
    type: input.type || 'exchange',
    typeText: (LOVE.TYPES[input.type || 'exchange'] || {}).text || '兑换',
    direction: DIRECTION.OUT,
    directionText: LOVE.DIRECTION_TEXT[-1],
    amount: amount,
    bucket: input.bucket || '',
    balanceAfter: acc.balance,
    baseFen: Number(input.baseFen || 0),
    baseText: (Number(input.baseFen || 0) / 100).toFixed(2),
    loveRate: Number(input.loveRate || SET.loveRate()),
    refNo: String(input.refNo || ''),
    orderNo: '',
    remark: input.remark || '',
    createTime: now,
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

/** 兑换单号：EX + yyyyMMdd + 6 位（与后端 genExchangeNo 同规则） */
function genExchangeNo(d) {
  const head = 'EX' + util.formatTime(Date.now(), 'YYYYMMDD');
  for (let i = 0; i < 20; i++) {
    const no = head + String(util.randInt(100000, 999999));
    if (!findExchange(d, no)) return no;
  }
  return head + String(Date.now()).slice(-6);
}

/** 分 → 兑换所需爱心值：与入账复用 loveOfFen，不写第二份公式 */
function loveOfExchange(amountFen, loveRate) {
  return loveOfFen(amountFen, loveRate);
}

function exchangeView(x) {
  return {
    exchangeNo: x.exchangeNo,
    loveAmount: x.loveAmount,
    amountFen: x.amountFen,
    amountText: (Number(x.amountFen || 0) / 100).toFixed(2),
    loveRate: x.loveRate,
    status: x.status,
    statusText: ['待打款', '已打款', '已拒绝'][x.status] || '',
    remark: x.remark || '',
    createTime: x.createTime,
    updateTime: x.updateTime || x.createTime,
  };
}

/**
 * 提交兑换申请
 *
 * 失败不抛异常，返回 { ok:false, code, message }：
 * Mock 的 handle() 把异常统一包成 50000「Mock 内部错误」，
 * 那样 40073 / 40072 这些**用户看得懂**的提示就全被吞成「内部错误」了。
 * 错误码与后端 loveValue.exchangeApply 一一对应。
 */
/**
 * 签到积分余额（不可换零钱）：与后端 loveValue.giftBalanceOf 同口径 ——
 * 按流水重放，签到入账累加，捐赠/公益时长优先扣这一部分。
 */
function giftBalanceOf(d, userId) {
  const uid = Number(userId || 0);
  if (!uid) return 0;
  const list = txsOf(d).filter(function (t) { return Number(t.userId) === uid; })
    .slice()
    .sort(function (a, b) {
      const ta = String(a.createTime || '');
      const tb = String(b.createTime || '');
      if (ta !== tb) return ta < tb ? -1 : 1;
      return Number(a.id || 0) - Number(b.id || 0);
    });
  let gift = 0;
  list.forEach(function (t) {
    const amount = Number(t.amount || 0);
    if (!(amount > 0)) return;
    if (t.direction === DIRECTION.IN && t.type === 'daily_stay') gift += amount;
    else if (t.direction === DIRECTION.OUT && (t.type === 'donate' || t.type === 'duration')) {
      gift = Math.max(0, gift - amount);
    }
  });
  return gift;
}

function exchangeApply(d, userId, input) {
  const id = Number(userId || 0);
  const p = SET.exchangePolicy();
  if (!id) return { ok: false, code: 40001, message: '请先登录' };
  if (!p.enabled) return { ok: false, code: 40071, message: '换零钱暂未开放，请稍后再试' };

  const amountFen = Math.round(Number((input || {}).amountFen || 0));
  if (!(amountFen > 0)) return { ok: false, code: 40073, message: '请输入兑换金额' };
  if (amountFen % 100 !== 0) return { ok: false, code: 40073, message: '兑换金额须为整数元' };
  if (amountFen < p.minFen) {
    return { ok: false, code: 40074, message: '单笔最低兑换 ' + (p.minFen / 100).toFixed(2) + ' 元' };
  }
  if (p.maxFen > 0 && amountFen > p.maxFen) {
    return { ok: false, code: 40075, message: '单笔最多兑换 ' + (p.maxFen / 100).toFixed(2) + ' 元' };
  }
  const loveAmount = loveOfExchange(amountFen, p.loveRate);
  if (!(loveAmount > 0)) return { ok: false, code: 40073, message: '兑换金额过小，无法折算爱心值' };

  const acc = findAccount(d, id);
  const balance = acc ? Number(acc.balance) : 0;
  if (balance < loveAmount) {
    return {
      ok: false, code: 40072,
      message: '爱心值余额不足，当前 ' + balance + ' 爱心值，本次需 ' + loveAmount + ' 爱心值',
    };
  }
  // 每日暖心的部分不可换零钱（2026-11-02）
  const gift = giftBalanceOf(d, id);
  const exchangeable = Math.max(0, balance - gift);
  if (exchangeable < loveAmount) {
    return {
      ok: false, code: 40090,
      message: '每日暖心的爱心值不可换零钱：当前可兑 ' + exchangeable + ' 爱心值，另有 ' +
        gift + ' 可捐赠或公益时长',
    };
  }

  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  const rec = {
    exchangeNo: genExchangeNo(d),
    userId: id,
    loveAmount: loveAmount,
    amountFen: amountFen,
    loveRate: p.loveRate,
    channel: 'manual',
    status: 0,
    channelNo: '',
    remark: '',
    createTime: now,
    updateTime: now,
  };
  exchangesOf(d).unshift(rec);

  // 扣减：走 debit()，流水 refNo = 兑换单号
  const tx = debit(d, {
    userId: id,
    amount: loveAmount,
    refNo: rec.exchangeNo,
    remark: '换零钱 ' + (amountFen / 100).toFixed(2) + ' 元',
  });
  if (!tx) {
    // 理论上走不到（上面已判余额），兜底回滚单据，别留一张没扣钱的单
    const i = exchangesOf(d).indexOf(rec);
    if (i > -1) exchangesOf(d).splice(i, 1);
    return { ok: false, code: 40072, message: '爱心值余额不足' };
  }
  tx.baseFen = amountFen;
  tx.baseText = (amountFen / 100).toFixed(2);
  tx.loveRate = p.loveRate;

  pushFundMessage(d, '换零钱', loveAmount, rec.exchangeNo, p.loveRate, balance - loveAmount, {
    sign: '-',
    content: '已扣减 ' + loveAmount + ' 爱心值，兑换 ' + (amountFen / 100).toFixed(2) +
      ' 元（1 元 = ' + p.loveRate + ' 爱心值）。兑换单号 ' + rec.exchangeNo +
      '，打款完成后会再通知你。当前余额 ' + (balance - loveAmount) + ' 爱心值。',
  });
  return { ok: true, data: exchangeView(rec) };
}

/** 我的兑换记录 */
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
  const pn = Math.max(1, parseInt(q && q.pageNum, 10) || 1);
  const ps = Math.min(50, Math.max(1, parseInt(q && q.pageSize, 10) || LOVE.PAGE_SIZE));
  const start = (pn - 1) * ps;
  return {
    list: list.slice(start, start + ps).map(exchangeView),
    total: list.length,
    pageNum: pn,
    pageSize: ps,
    hasMore: start + ps < list.length,
  };
}

/* ---------------- 爱心捐赠（F 批次） ----------------
 *
 * 与后端 loveValue.donateApply 同口径：
 *   - 只捐整数个，折算金额平台 20% / 商家 80% 拆分（拆分只落台账，C 端不下发）；
 *   - 不可撤回：没有状态机没有审核，捐赠即扣减出账；
 *   - 策略常量与后端 DONATE_POLICY 一致（enabled / minLove=10 / platformBp=2000）。
 * 失败返回 { ok:false, code, message }（40083/40084/40072），原因同 exchangeApply。
 */

const DONATE_POLICY = {
  enabled: true,        // 与后端同默认开放
  minLove: 10,          // 最小捐赠爱心值（= 1 元）
  platformBp: 2000,     // 平台 20%（万分比），商家 80% = 残差
};

function donationsOf(d) {
  if (!d.donations) d.donations = [];
  return d.donations;
}

/** 捐赠编号：DN + yyyyMMdd + 6 位（与后端 genDonationNo 同规则） */
function genDonationNo(d) {
  const head = 'DN' + util.formatTime(Date.now(), 'YYYYMMDD');
  for (let i = 0; i < 20; i++) {
    const no = head + String(util.randInt(100000, 999999));
    if (!donationsOf(d).some(function (x) { return x.donationNo === no; })) return no;
  }
  return head + String(Date.now()).slice(-6);
}

/**
 * 捐赠视图。forMp=true 只给 C 端字段（不带 20/80 拆分与归因农户）；
 * 台账口径（forMp=false）才带 platformFen / merchantFen / targetFarmerId。
 */
function donationView(x, forMp) {
  if (!x) return null;
  const v = {
    donationNo: x.donationNo,
    userId: Number(x.userId),
    loveAmount: x.loveAmount,
    amountFen: x.amountFen,
    amountText: (Number(x.amountFen || 0) / 100).toFixed(2),
    loveRate: x.loveRate,
    createTime: x.createTime,
  };
  if (!forMp) {
    v.platformFen = Number(x.platformFen || 0);
    v.merchantFen = Number(x.merchantFen || 0);
    v.targetFarmerId = Number(x.targetFarmerId || 0);
  }
  return v;
}

function donateApply(d, userId, input) {
  const id = Number(userId || 0);
  if (!id) return { ok: false, code: 40001, message: '请先登录' };
  if (!DONATE_POLICY.enabled) return { ok: false, code: 40083, message: '爱心捐赠暂未开放，请稍后再试' };

  const src = input || {};
  const targetProjectId = Number(src.targetProjectId || 0);
  if (targetProjectId && Number(src.targetFarmerId || 0)) {
    return { ok: false, code: 40084, message: '每笔捐赠只能选择农户或公益项目中的一个目标' };
  }
  const amount = Math.round(Number(src.amount || 0));
  if (!(amount > 0)) return { ok: false, code: 40084, message: '请输入捐赠的爱心值个数' };
  if (amount < DONATE_POLICY.minLove) {
    return { ok: false, code: 40084, message: '每次至少捐赠 ' + DONATE_POLICY.minLove + ' 爱心值' };
  }

  const loveRate = SET.loveRate();
  if (!(loveRate > 0)) return { ok: false, code: 40084, message: '爱心值汇率未配置，暂无法捐赠' };
  const amountFen = Math.round(amount * 100 / loveRate);
  const platformFen = Math.round(amountFen * DONATE_POLICY.platformBp / 10000);
  const merchantFen = amountFen - platformFen; // 残差归商家，platform + merchant ≡ amountFen

  const acc = findAccount(d, id);
  const balance = acc ? Number(acc.balance || 0) : 0;
  if (balance < amount) {
    return {
      ok: false, code: 40072,
      message: '爱心值余额不足，当前 ' + balance + ' 爱心值，本次需 ' + amount + ' 爱心值',
    };
  }

  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  const rec = {
    donationNo: genDonationNo(d),
    userId: id,
    loveAmount: amount,
    amountFen: amountFen,
    platformFen: platformFen,
    merchantFen: merchantFen,
    loveRate: loveRate,
    targetFarmerId: Number(src.targetFarmerId || 0) || 0,
    targetProjectId: targetProjectId,
    // 祝福语随捐赠留档（与 server/src/loveValue.js 同口径，不公开展示）
    blessing: String(src.blessing == null ? '' : src.blessing).trim().slice(0, 100),
    createTime: now,
  };
  donationsOf(d).unshift(rec);

  // 扣减：走 debit()，流水 refNo = 捐赠编号
  const tx = debit(d, {
    userId: id,
    type: 'donate',
    amount: amount,
    refNo: rec.donationNo,
    remark: '爱心捐赠，折合 ' + (amountFen / 100).toFixed(2) + ' 元',
  });
  if (!tx) {
    // 理论上走不到（上面已判余额），兜底回滚单据
    const i = donationsOf(d).indexOf(rec);
    if (i > -1) donationsOf(d).splice(i, 1);
    return { ok: false, code: 40072, message: '爱心值余额不足' };
  }
  tx.baseFen = amountFen;
  tx.baseText = (amountFen / 100).toFixed(2);
  tx.loveRate = loveRate;

  pushFundMessage(d, '爱心捐赠', amount, rec.donationNo, loveRate, balance - amount, {
    sign: '-',
    content: '已捐出 ' + amount + ' 爱心值（折合 ' + (amountFen / 100).toFixed(2) +
      ' 元），捐赠编号 ' + rec.donationNo + '。捐赠不可撤回，感谢你支持助残农户。当前余额 ' +
      (balance - amount) + ' 爱心值。',
  });
  const cert = issueForDonate(d, id, rec.donationNo, (amountFen / 100).toFixed(2));
  // 证书整份随结果下发：发放动效要当场渲染证书本体（照片/文案/编号），
  // 只给 certNo 就得让页面再回查一次列表，动效会被网络往返打断
  return { ok: true, data: Object.assign({}, attachTarget(d, donationView(rec, true), rec.targetFarmerId, rec.targetProjectId),
    cert ? { certNo: cert.certNo, cert: certView(d, cert, true) } : {}) };
}

/**
 * 定向捐赠的去向字段（与 server/src/loveValue.js 同口径）：
 * 结果卡和记录行都按 targetName 决定「定向支持「TA」」还是「助残公益池」，
 * 少发这个字段，页面就永远只印那句公共池文案。
 */
function attachTarget(d, v, farmerId, projectId) {
  if (!v) return v;
  const fid = Number(farmerId || 0) || 0;
  v.targetFarmerId = fid;
  v.targetName = fid ? (farmerNameOf(d, fid) || '') : '';
  v.targetProjectId = Number(projectId || 0);
  if (projectId) v.targetName = '公益项目';
  return v;
}

/* ---------------- 捐赠证书（2026-11-02 收口：只保留捐赠证书） ----------------
 *
 * 与后端 src/certificate.js 同口径：编号 CERT-YYYY-XXXX 全局唯一不复用，
 * 幂等键 type+refNo（同一笔捐赠只发一张）；样式对齐抖音公益：
 * 照片 + 「你是第 N 位爱心伙伴」+ 乡善集落款，C 端排版导出。
 */

/** 与 server CERT_BRAND 同口径 */
var CERT_BRAND = {
  name: '乡善集',
  logo: '/assets/images/launch-logo.png',
  slogan: '助残公益 · 乡村振兴',
};

var CERT_PHOTO_FALLBACK = '/assets/images/charity-1.jpg';

function issueForDonate(d, userId, donationNo, amountText) {
  if (!d.certificates) d.certificates = [];
  const exist = d.certificates.some(function (x) { return x.type === 1 && x.refNo === donationNo; });
  if (exist) return null;
  let maxId = 0;
  d.certificates.forEach(function (x) { maxId = Math.max(maxId, Number(x.id) || 0); });
  if (!d.seq) d.seq = {};
  d.seq.cert = Math.max(Number(d.seq.cert || 0), maxId) + 1;
  d.seq.certNo = Number(d.seq.certNo || 0) + 1;
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  const rec = {
    id: d.seq.cert,
    certNo: 'CERT-' + util.formatTime(Date.now(), 'YYYY') + '-' + String(d.seq.certNo).padStart(4, '0'),
    userId: Number(userId || 0),
    holderName: (d.user && d.user.nickname) || ('爱心用户 ' + userId),
    type: 1,
    refNo: donationNo,
    title: '爱心捐赠 ' + amountText + ' 元 · 捐赠证书',
    issueTime: now,
    status: 1,
    revokeNote: '',
    revokeAdminName: '',
    createTime: now,
  };
  d.certificates.unshift(rec);
  return rec;
}

/** 捐赠证书「第 N 位爱心伙伴」（全平台口径，与后端 certificate.partnerSeqOf 同口径） */
function partnerSeqOf(d, donationNo) {
  const no = String(donationNo || '');
  if (!no) return null;
  const list = (d.donations || []).slice().sort(function (a, b) {
    const ta = String(a.createTime || '');
    const tb = String(b.createTime || '');
    if (ta !== tb) return ta < tb ? -1 : 1;
    return String(a.donationNo).localeCompare(String(b.donationNo));
  });
  for (let i = 0; i < list.length; i++) {
    if (String(list[i].donationNo) === no) return i + 1;
  }
  return null;
}

function donationOf(d, refNo) {
  const no = String(refNo || '');
  if (!no) return null;
  return (d.donations || []).filter(function (x) { return String(x.donationNo) === no; })[0] || null;
}

function farmerNameOf(d, farmerId) {
  const n = Number(farmerId || 0);
  if (!n) return '';
  const f = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === n; })[0] ||
    (d.farmerSelf && Number(d.farmerSelf.farmerId) === n ? d.farmerSelf : null);
  return f ? (f.name || '') : '';
}

/**
 * 证书底板：和故事流「同一个农户同一张脸」保持同一口径。
 * 顺序 = 视频封面 → 在售首件商品主图（即故事卡的 coverImage）→ 任意商品主图 → 兜底图。
 */
function photoOf(d, farmerId) {
  const fid = Number(farmerId || 0);
  if (!fid) return CERT_PHOTO_FALLBACK;
  const f = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === fid; })[0];
  if (f && f.videoPoster) return f.videoPoster;
  const mine = (d.goods || []).filter(function (x) {
    return Number(x.farmerId) === fid && x.mainImage;
  });
  const onSale = mine.filter(function (x) { return x.status === 1; })[0];
  return (onSale || mine[0] || {}).mainImage || CERT_PHOTO_FALLBACK;
}

function avatarOf(d, userId) {
  const id = Number(userId || 0);
  if (!id) return '';
  const u = (d.users || []).filter(function (x) { return Number(x.userId) === id; })[0];
  if (u) return u.avatar || '';
  return d.user && Number(d.user.userId) === id ? (d.user.avatar || '') : '';
}

function copyOf(partnerSeq, targetName, amountText) {
  const name = targetName || '助残公益项目';
  if (partnerSeq && amountText) {
    return '你是第 ' + partnerSeq + ' 位爱心伙伴，感谢你与乡善集携手，为「' + name + '」捐赠 ' + amountText + ' 元';
  }
  if (amountText) {
    return '感谢你与乡善集携手，为「' + name + '」捐赠 ' + amountText + ' 元';
  }
  return '感谢你与乡善集携手，为「' + name + '」捐出一份爱心';
}

function certView(d, x, forMp) {
  if (!x) return null;
  const donation = donationOf(d, x.refNo);
  const targetFarmerId = donation ? Number(donation.targetFarmerId || 0) : 0;
  const targetName = farmerNameOf(d, targetFarmerId);
  const amountText = donation && donation.amountFen !== undefined
    ? (Number(donation.amountFen) / 100).toFixed(2)
    : '';
  const seq = donation ? partnerSeqOf(d, donation.donationNo) : null;
  const issueDate = String(x.issueTime || '').slice(0, 10);
  const v = {
    id: Number(x.id),
    certNo: x.certNo,
    userId: Number(x.userId || 0),
    holderName: x.holderName || '',
    type: x.type,
    typeText: Number(x.type) === 1 ? '捐赠证书' : '',
    refNo: x.refNo || '',
    title: x.title || '',
    issueTime: x.issueTime,
    issueDate: issueDate,
    status: x.status,
    statusText: x.status === 1 ? '有效' : '已作废',
    donationNo: donation ? donation.donationNo : '',
    loveAmount: donation ? Number(donation.loveAmount || 0) : 0,
    amountText: amountText,
    partnerSeq: seq,
    targetFarmerId: targetFarmerId,
    targetName: targetName,
    photo: photoOf(d, targetFarmerId),
    avatar: avatarOf(d, x.userId),
    copy: copyOf(seq, targetName, amountText),
    brand: { name: CERT_BRAND.name, logo: CERT_BRAND.logo, slogan: CERT_BRAND.slogan },
    template: {
      header: CERT_BRAND.name + ' · 捐赠证书',
      footer: CERT_BRAND.name + '  颁发',
      issuer: '乡善集公益',
      bgImage: '',
    },
  };
  if (!forMp) v.revokeNote = x.revokeNote || '';
  return v;
}

/** 昵称脱敏（与 server rules.maskNickname 同口径：按码点切，emoji 昵称不会切半） */
function maskNickname(nick) {
  const n = String(nick || '').trim() || '爱心用户';
  const chars = Array.from(n);
  if (chars.length <= 2) return chars[0] + '**';
  return chars[0] + '**' + chars[chars.length - 1];
}

/**
 * 店铺公示「谁支持了我」（二期 · 定向捐赠公示，与 rules.farmerSupportersOf 同口径）：
 * donations 是 unshift 插入（新在前），昵称脱敏、绝不带可回溯字段。
 */
function farmerSupportersOf(d, farmerId, limit) {
  const list = (d.donations || [])
    .filter(function (x) { return Number(x.targetFarmerId) === Number(farmerId); });
  const totalLove = list.reduce(function (m, x) { return m + (Number(x.loveAmount) || 0); }, 0);
  return {
    total: list.length,
    totalLove: totalLove,
    list: list.slice(0, Number(limit || 10)).map(function (x) {
      const u = (d.users || []).filter(function (v) { return Number(v.userId) === Number(x.userId); })[0];
      return {
        nickname: maskNickname(u && u.nickname),
        loveAmount: Number(x.loveAmount) || 0,
        time: x.createTime ? String(x.createTime).slice(0, 10) : '',
      };
    }),
  };
}

/** 我的捐赠证书（C 端）：只含捐赠证书；作废的也展示但带状态；不下发作废备注 */
function myCertificates(d, userId, q) {
  const id = Number(userId || 0);
  let list = (d.certificates || []).filter(function (x) {
    return Number(x.userId) === id && Number(x.type) === 1;
  });
  list = list.slice().sort(function (a, b) {
    return String(b.issueTime).localeCompare(String(a.issueTime));
  });
  const pn = Math.max(1, parseInt(q && q.pageNum, 10) || 1);
  const ps = Math.min(50, Math.max(1, parseInt(q && q.pageSize, 10) || LOVE.PAGE_SIZE));
  const start = (pn - 1) * ps;
  return {
    list: list.slice(start, start + ps).map(function (x) { return certView(d, x, true); }),
    total: list.length,
    pageNum: pn,
    pageSize: ps,
    hasMore: start + ps < list.length,
  };
}

/** 我的捐赠记录（C 端，无拆分字段） */
function myDonations(d, userId, q) {
  const id = Number(userId || 0);
  let list = donationsOf(d).filter(function (x) { return Number(x.userId) === id; });
  list = list.slice().sort(function (a, b) {
    return String(b.createTime).localeCompare(String(a.createTime));
  });
  const pn = Math.max(1, parseInt(q && q.pageNum, 10) || 1);
  const ps = Math.min(50, Math.max(1, parseInt(q && q.pageSize, 10) || LOVE.PAGE_SIZE));
  const start = (pn - 1) * ps;
  return {
    list: list.slice(start, start + ps).map(function (x) {
      return attachTarget(d, donationView(x, true), x.targetFarmerId);
    }),
    total: list.length,
    pageNum: pn,
    pageSize: ps,
    hasMore: start + ps < list.length,
  };
}

/* ---------------- 公益时长（2026-11-12 新口径） ----------------
 *
 * 与后端 loveValue 同口径：
 *   - 确认收货时按商品实付每 ¥10 自动发放 1 小时（运费不计）；
 *   - 运营端可发放（admin mock 入口），用户端只读；
 *   - 退款收回该单已发放的时长；
 *   - 爱心值兑换出口已下线（durationApply 返回 40085），历史单保留展示；
 *   - 文案红线：对外叫「公益时长」，禁「志愿」字样。
 */

const DURATION_POLICY = {
  enabled: false,       // 爱心值兑换出口已下线（2026-11-12）
  tiers: [
    { love: 100, hours: 2 },
    { love: 500, hours: 10 },
    { love: 1000, hours: 20 },
  ],
};

const DURATION_SOURCE = {
  ORDER: 'order',
  ORDER_REFUND: 'order_refund',
  ADMIN_GRANT: 'admin_grant',
  LOVE_EXCHANGE: 'love_exchange',
  SERVICE: 'service',
};
const DURATION_SOURCE_TEXT = {
  order: '购物获得',
  order_refund: '退款收回',
  admin_grant: '平台发放',
  love_exchange: '爱心值兑换',
  service: '服务兑换',
};
const DURATION_EARN_FEN_PER_HOUR = 1000;

function durationOrdersOf(d) {
  if (!d.durationOrders) d.durationOrders = [];
  return d.durationOrders;
}

function durationTierOf(love) {
  const n = Number(love || 0);
  for (let i = 0; i < DURATION_POLICY.tiers.length; i++) {
    if (Number(DURATION_POLICY.tiers[i].love) === n) return DURATION_POLICY.tiers[i];
  }
  return null;
}

function durationView(x, forMp) {
  if (!x) return null;
  const source = x.source || DURATION_SOURCE.LOVE_EXCHANGE;
  const direction = Number(x.direction) === -1 ? -1 : 1;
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
    directionText: direction === 1 ? '入账' : '出账',
    status: x.status,
    statusText: ['待审核', '已发放', '已拒绝'][x.status] || '',
    code: x.code || '',
    refNo: x.refNo || '',
    remark: x.remark || '',
    reviewNote: x.reviewNote || '',
    reviewTime: x.reviewTime || '',
    createTime: x.createTime,
  };
  if (!forMp) v.reviewAdminName = x.reviewAdminName || '';
  return v;
}

/** 公益时长余额：只计已发放，按方向 × 小时汇总 */
function durationBalanceOf(d, userId) {
  const id = Number(userId || 0);
  if (!id) return 0;
  return durationOrdersOf(d).reduce(function (sum, x) {
    if (Number(x.userId) !== id || Number(x.status) !== 1) return sum;
    return sum + (Number(x.direction) === -1 ? -1 : 1) * Number(x.hours || 0);
  }, 0);
}

function durationEarnHoursOfOrder(order) {
  if (!order) return 0;
  const goodsPaid = Math.max(0, Number(order.payAmount || 0) - Number(order.freightAmount || 0));
  return Math.floor(goodsPaid / DURATION_EARN_FEN_PER_HOUR);
}

function durationRowByRef(d, source, refNo) {
  const no = String(refNo || '');
  if (!no) return null;
  return durationOrdersOf(d).filter(function (x) {
    return (x.source || DURATION_SOURCE.LOVE_EXCHANGE) === source &&
      String(x.refNo || '') === no;
  })[0] || null;
}

/** 确认收货 → 自动发放（幂等：同一订单号只发一次） */
function earnDurationForOrder(d, order) {
  if (!order || Number(order.status) !== 3) return null;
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
    status: 1,
    source: DURATION_SOURCE.ORDER,
    direction: 1,
    refNo: orderNo,
    remark: '购物实付 ¥' + (goodsPaidFen / 100).toFixed(2) + '，得 ' + hours + ' 小时',
    code: genDurationCode(d),
    reviewNote: '',
    reviewTime: '',
    reviewAdminId: 0,
    reviewAdminName: '系统',
    createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  };
  durationOrdersOf(d).unshift(rec);
  return rec;
}

/** 退款 → 收回购物获得的时长（幂等：同一订单号只冲回一次） */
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
    status: 1,
    source: DURATION_SOURCE.ORDER_REFUND,
    direction: -1,
    refNo: orderNo,
    remark: '订单退款，收回购物获得的 ' + hours + ' 小时',
    code: genDurationCode(d),
    reviewNote: '',
    reviewTime: '',
    reviewAdminId: 0,
    reviewAdminName: '系统',
    createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  };
  durationOrdersOf(d).unshift(rec);
  return rec;
}

/** 下一个自增 ID（申请与自动发放共用） */
function nextDurationId(d) {
  let maxId = 0;
  durationOrdersOf(d).forEach(function (x) { maxId = Math.max(maxId, Number(x.id) || 0); });
  if (!d.seq) d.seq = {};
  d.seq.durationOrder = Math.max(Number(d.seq.durationOrder || 0), maxId) + 1;
  return d.seq.durationOrder;
}

/** 发放编号：GD + yyyyMMdd + 6 位 */
function genDurationCode(d) {
  const head = 'GD' + util.formatTime(Date.now(), 'YYYYMMDD');
  for (let i = 0; i < 20; i++) {
    const no = head + String(Math.floor(100000 + Math.random() * 900000));
    if (!durationOrdersOf(d).some(function (x) { return x.code === no; })) return no;
  }
  return head + String(Date.now()).slice(-6);
}

/** 申请兑换公益时长：只挂单不扣钱（真正的扣减在运营审核通过时） */
function durationApply(d, userId, input) {
  const id = Number(userId || 0);
  if (!id) return { ok: false, code: 40001, message: '请先登录' };
  if (!DURATION_POLICY.enabled) {
    return { ok: false, code: 40085, message: '公益时长已改为购物自动发放，不再支持爱心值兑换' };
  }

  const amount = Math.round(Number((input || {}).amount || 0));
  const tier = durationTierOf(amount);
  if (!tier) {
    return {
      ok: false, code: 40086,
      message: '请选择可兑换的爱心值档位（' +
        DURATION_POLICY.tiers.map(function (t) { return t.love + ' 个'; }).join(' / ') + '）',
    };
  }

  const acc = findAccount(d, id);
  const balance = acc ? Number(acc.balance || 0) : 0;
  if (balance < amount) {
    return {
      ok: false, code: 40072,
      message: '爱心值余额不足，当前 ' + balance + ' 爱心值，本次需 ' + amount + ' 爱心值',
    };
  }

  let maxId = 0;
  durationOrdersOf(d).forEach(function (x) { maxId = Math.max(maxId, Number(x.id) || 0); });
  if (!d.seq) d.seq = {};
  d.seq.durationOrder = Math.max(Number(d.seq.durationOrder || 0), maxId) + 1;

  const rec = {
    id: d.seq.durationOrder,
    userId: id,
    amount: amount,
    hours: tier.hours,
    status: 0,
    source: DURATION_SOURCE.LOVE_EXCHANGE,
    direction: 1,
    refNo: '',
    remark: '爱心值兑换 ' + tier.hours + ' 小时（待审核）',
    code: '',
    reviewNote: '',
    reviewTime: '',
    reviewAdminId: 0,
    reviewAdminName: '',
    createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  };
  durationOrdersOf(d).unshift(rec);
  return { ok: true, data: durationView(rec, true) };
}

/** 我的公益时长申请（C 端，无审核人身份） */
function myDurations(d, userId, q) {
  const id = Number(userId || 0);
  let list = durationOrdersOf(d).filter(function (x) { return Number(x.userId) === id; });
  list = list.slice().sort(function (a, b) {
    return String(b.createTime).localeCompare(String(a.createTime));
  });
  const pn = Math.max(1, parseInt(q && q.pageNum, 10) || 1);
  const ps = Math.min(50, Math.max(1, parseInt(q && q.pageSize, 10) || LOVE.PAGE_SIZE));
  const start = (pn - 1) * ps;
  return {
    list: list.slice(start, start + ps).map(function (x) { return durationView(x, true); }),
    total: list.length,
    pageNum: pn,
    pageSize: ps,
    hasMore: start + ps < list.length,
    balance: durationBalanceOf(d, id),
    fenPerHour: DURATION_EARN_FEN_PER_HOUR,
  };
}

/**
 * 到期计入：佣金解冻（status 0→1 由 DIST.sweepFreeze 完成）后折算爱心值
 * 已失效（status 3）的佣金永不产生爱心值；幂等键带 shareRole，本人与上级各算各的。
 * @returns {number} 本次新增流水数
 */
function runDue(d, now) {
  let n = 0;
  (d.commissionRecords || []).forEach(function (c) {
    if (c.status !== 1 && c.status !== 2) return; // 只认已解冻/已结算
    if (Number(c.toUserId) !== Number((d.user || {}).userId)) return; // Mock 单用户模型
    const tx = credit(d, {
      userId: c.toUserId,
      type: c.shareRole === 'upline' ? 'referral' : 'commission',
      refNo: c.orderNo + ':' + (c.shareRole || 'self'),
      orderNo: c.orderNo,
      baseFen: c.amountFen,
      loveRate: c.loveRate || SET.loveRate(),
      createTime: util.formatTime(c.freezeUntil || Date.now(), 'YYYY-MM-DD HH:mm:ss'),
    });
    if (tx) n += 1;
  });
  return n;
}

/**
 * 退款回收：把该单已入账的爱心值收回（客户 2026-10-26 拍板）
 *
 * 与后端 loveValue.revokeByOrder 同口径：
 *   - 只追加 refund_reverse 支出流水，不抹掉原入账记录
 *   - 幂等键 (userId, type, refNo) 含来源类型，一单多来源各回收一次
 *   - 只回收已入账的（解冻后）；未解冻就退款没有流水可回收
 * @returns {{count:number, amount:number}}
 */
function revokeByOrder(d, orderNo) {
  const no = String(orderNo || '');
  const result = { count: 0, amount: 0 };
  if (!no) return result;

  const origins = txsOf(d).filter(function (t) {
    return t.direction === DIRECTION.IN &&
      orderNoOf(t.refNo) === no &&
      REVOKABLE.indexOf(t.type) > -1;
  });

  origins.forEach(function (origin) {
    const userId = origin.userId;
    const refNo = no + ':' + origin.type;
    if (hasTx(d, userId, 'refund_reverse', refNo)) return;
    const amount = roundLove(origin.amount);
    if (!(amount > 0)) return;

    const acc = ensureAccount(d, userId);
    const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
    acc.balance = roundLove(Number(acc.balance || 0) - amount);
    acc.totalOut = roundLove(Number(acc.totalOut || 0) + amount);
    acc.updateTime = now;

    const id = nextTxId(d);
    txsOf(d).unshift({
      id: id,
      userId: userId,
      type: 'refund_reverse',
      typeText: (LOVE.TYPES.refund_reverse || {}).text || '退款回收',
      direction: DIRECTION.OUT,
      directionText: LOVE.DIRECTION_TEXT[-1],
      amount: amount,
      balanceAfter: acc.balance,
      baseFen: Number(origin.baseFen || 0),
      baseText: (Number(origin.baseFen || 0) / 100).toFixed(2),
      loveRate: Number(origin.loveRate || 0),
      refNo: refNo,
      orderNo: no,
      remark: '订单 ' + no + ' 退款，收回' + (origin.typeText || '') + ' ' + amount + ' 爱心值',
      createTime: now,
    });

    result.count += 1;
    result.amount += amount;

    pushFundMessage(d, '退款回收', amount, no, origin.loveRate || SET.loveRate(), acc.balance, {
      sign: '-',
      content: '订单 ' + no + ' 已退款，此前折算的 ' + amount + ' 爱心值已收回，当前余额 ' +
        acc.balance + ' 爱心值。',
    });
  });

  return result;
}

/** 从幂等键还原订单号：'20261020154403:self' → '20261020154403'（后端不下发 orderNo） */
function orderNoOf(refNo) {
  const s = String(refNo || '');
  const i = s.indexOf(':');
  return i > -1 ? s.slice(0, i) : s;
}

/** 汇总（字段与后端 loveValue.summaryOf 一致） */
function summaryOf(d, userId) {
  const acc = findAccount(d, userId);
  const monthKey = util.formatTime(Date.now(), 'YYYY-MM');
  const mine = txsOf(d).filter(function (t) { return Number(t.userId) === Number(userId); });
  const monthIn = mine.filter(function (t) {
    return t.direction === DIRECTION.IN && String(t.createTime).slice(0, 7) === monthKey;
  }).reduce(function (s, t) { return s + t.amount; }, 0);
  const p = SET.exchangePolicy();
  const balance = acc ? Number(acc.balance) : 0;
  const gift = giftBalanceOf(d, userId);

  return {
    userId: Number(userId),
    balance: balance,
    // 分桶：签到积分只能捐赠/公益时长，可兑部分才能换零钱
    giftBalance: gift,
    welfareBalance: 0,
    exchangeableBalance: Math.max(0, balance - gift),
    cashBalance: Math.max(0, balance - gift),
    totalIn: acc ? Number(acc.totalIn) : 0,
    totalOut: acc ? Number(acc.totalOut) : 0,
    monthIn: monthIn,
    loveRate: p.loveRate,
    exchangeEnabled: p.enabled,
    exchangeMinFen: p.minFen,
    exchangeMinText: (p.minFen / 100).toFixed(2),
    exchangeMaxFen: p.maxFen,
    exchangeMaxText: p.maxFen > 0 ? (p.maxFen / 100).toFixed(2) : '',
    // 单轨：佣金不发现金，爱心值的出口只有换零钱
    withdrawEnabled: false,
    // 捐赠开关与最小额（与 server summaryOf 同字段，C 端入口置灰用）
    donateEnabled: DONATE_POLICY.enabled,
    donateMinLove: DONATE_POLICY.minLove,
    dailyStayLove: 2,
    stayStreak7Love: 10,
    afterSaleDays: 7,
    // 公益时长（2026-11-12 新口径）：购物自动发放 + 运营发放
    // durationEnabled 保留旧语义（兑换入口）；卡片展示看 durationVisible
    durationEnabled: DURATION_POLICY.enabled,
    durationVisible: true,
    durationBalance: durationBalanceOf(d, userId),
    durationFenPerHour: DURATION_EARN_FEN_PER_HOUR,
    durationExchangeEnabled: DURATION_POLICY.enabled,
    durationTiers: DURATION_POLICY.tiers.map(function (t) {
      return { love: t.love, hours: t.hours };
    }),
    records: mine.length,
    // L8 爱心值有效期：mock 默认不设有效期（0=永久），字段与后端 summaryOf 保持一致
    expiringLove: 0,
    nextExpireAt: 0,
    loveExpireDays: 0,
    loveExpireRemindDays: 0,
  };
}

/** 流水视图（字段与后端 txView 一致） */
function txView(t) {
  return {
    id: t.id,
    type: t.type,
    typeText: t.typeText || (LOVE.TYPES[t.type] || {}).text || '',
    direction: t.direction,
    directionText: t.directionText || LOVE.DIRECTION_TEXT[t.direction] || '',
    amount: t.amount,
    balanceAfter: t.balanceAfter,
    baseFen: t.baseFen,
    baseText: (Number(t.baseFen || 0) / 100).toFixed(2),
    loveRate: t.loveRate,
    refNo: t.refNo,
    remark: t.remark,
    createTime: t.createTime,
    // L8：有效期（0/缺省 = 永久有效）
    expireAt: Number(t.expireAt || 0),
  };
}

/** 我的流水（分页 + 按来源筛选） */
function myRecords(d, userId, q) {
  let list = txsOf(d).filter(function (t) { return Number(t.userId) === Number(userId); });
  const type = q && q.type;
  if (type && type !== 'all') {
    list = list.filter(function (t) { return t.type === type; });
  }
  list.sort(function (a, b) { return Number(b.id) - Number(a.id); });
  const pn = Math.max(1, parseInt(q && q.pageNum, 10) || 1);
  const ps = Math.min(50, Math.max(1, parseInt(q && q.pageSize, 10) || LOVE.PAGE_SIZE));
  const start = (pn - 1) * ps;
  return {
    list: list.slice(start, start + ps).map(txView),
    total: list.length,
    pageNum: pn,
    pageSize: ps,
    hasMore: start + ps < list.length,
  };
}

/**
 * C 端流水视图：备注里残留的内部口径换成 C 端说法
 * 与后端 txViewMp 同口径 —— 老流水写死的字不回改，只在视图层归一。
 */
function txViewMp(t) {
  const v = txView(t);
  v.remark = String(v.remark || '')
    .replace(/佣金/g, '回馈')
    .replace(/提现/g, '换零钱')
    .replace(/直属下级|下线/g, '你推荐的人');
  return v;
}

/** 分 → 爱心值（与后端 loveOfFen 同口径：1 元 = loveRate 爱心值） */
function loveOfFen(baseFen, loveRate) {
  const fen = Number(baseFen || 0);
  const rate = Number(loveRate || 0);
  if (!(fen > 0) || !(rate > 0)) return 0;
  return roundLove(fen * rate / 100);
}

/** 汇率读成交时的快照，没有快照才退回当前配置（事后改汇率不影响老订单） */
function loveRateOf(d, orderNo) {
  const snap = (d.settlementSnapshots || []).filter(function (s) {
    return String(s.orderNo) === String(orderNo);
  })[0];
  if (snap && snap.loveRate !== null && snap.loveRate !== undefined) return Number(snap.loveRate);
  return SET.loveRate();
}

/**
 * 待入账爱心值：已赚到、还没写进余额的部分
 * 判定与 runDue 同源（该入的账没有对应流水），与后端 pendingOf 一致。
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
    if (Number(c.status) === 3) return; // 已失效（退款）永不产生爱心值
    const type = c.shareRole === 'upline' ? 'referral' : 'commission';
    if (done[id + '|' + type + '|' + c.orderNo]) return;
    bump(type === 'referral' ? 'referral' : 'commission', loveOfFen(c.amountFen, loveRateOf(d, c.orderNo)), c.freezeUntil);
  });

  /*
   * 自购抵扣不再折算爱心值（2026-10-27 拍板，与 server/src/loveValue.js 同口径）：
   * 抵扣已用「少付现金」的形式给过买家，再折算一遍等于同一份钱发两次。
   * 所以这里只排佣金与推荐奖励，不再排 self_deduct 待入账。
   */

  return out;
}

/**
 * 种子：给演示用户造 3 条历史流水（含三类来源），让页面空态之外也有内容可看
 * 真实环境这些流水由分账引擎与佣金解冻产生，Mock 没有历史分账，故一次性铺底。
 *
 * 判定条件用「是否已有 SEED- 前缀流水」而不是「账户余额是否为 0」：
 * 否则先发生真实入账（如跑一遍下单）就再也铺不上了，演示页会空得像坏了。
 * 种子与真实流水互不干扰，两者可以叠加。
 */
function seed(d, userId) {
  const acc = ensureAccount(d, userId);
  const hasSeed = txsOf(d).some(function (t) {
    return Number(t.userId) === Number(userId) && String(t.refNo).indexOf('SEED-') === 0;
  });
  if (hasSeed) return acc;
  // 铺底三条：silent 不推消息（真实入账才会提醒）；备注按 C 端口径写，不出现「佣金 / 下级」
  credit(d, {
    userId: userId, type: 'commission', refNo: 'SEED-1', orderNo: '20261020154403',
    baseFen: 5850, loveRate: 10, remark: '订单 20261020154403 回馈解冻折算',
    createTime: '2026-10-21 09:12:00', silent: true,
  });
  credit(d, {
    userId: userId, type: 'referral', refNo: 'SEED-2', orderNo: '20261019100833',
    baseFen: 1200, loveRate: 10, remark: '你推荐的人成交，推荐奖励折算',
    createTime: '2026-10-20 20:05:00', silent: true,
  });
  credit(d, {
    userId: userId, type: 'buy_bonus', refNo: 'SEED-3', orderNo: '20261018153921',
    baseFen: 512, loveRate: 10, remark: '活动期间买货赠送折算',
    createTime: '2026-10-19 11:30:00', silent: true,
  });
  return acc;
}

module.exports = {
  DIRECTION: DIRECTION,
  findAccount: findAccount,
  ensureAccount: ensureAccount,
  credit: credit,
  debit: debit,
  runDue: runDue,
  revokeByOrder: revokeByOrder,
  summaryOf: summaryOf,
  txView: txView,
  txViewMp: txViewMp,
  pendingOf: pendingOf,
  loveOfFen: loveOfFen,
  roundLove: roundLove,
  loveRateOf: loveRateOf,
  orderNoOf: orderNoOf,
  myRecords: myRecords,
  // ---- 换零钱（批次 3） ----
  findExchange: findExchange,
  loveOfExchange: loveOfExchange,
  exchangeApply: exchangeApply,
  myExchanges: myExchanges,
  exchangeView: exchangeView,
  // ---- 爱心捐赠（F 批次） ----
  donateApply: donateApply,
  myDonations: myDonations,
  donationView: donationView,
  maskNickname: maskNickname,
  farmerSupportersOf: farmerSupportersOf,
  // ---- 公益时长（2026-11-12：购物自动发放 + 运营发放） ----
  durationApply: durationApply,
  myDurations: myDurations,
  durationView: durationView,
  durationBalanceOf: durationBalanceOf,
  durationEarnHoursOfOrder: durationEarnHoursOfOrder,
  earnDurationForOrder: earnDurationForOrder,
  reverseDurationForOrder: reverseDurationForOrder,
  // ---- 捐赠证书（2026-11-02 收口：只保留捐赠证书） ----
  issueForDonate: issueForDonate,
  myCertificates: myCertificates,
  seed: seed,
};
