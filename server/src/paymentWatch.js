/**
 * 主动查单补偿任务（第一层 · 防漏单）
 *
 * 场景：用户支付成功，但微信回调因网络抖动/服务重启丢失，本地只有支付流水、
 * 订单仍停在「待付款」；也可能订单已超时取消后才收到扣款。
 *
 * 补偿策略（每 5 分钟）：
 *   1. 扫描 wx 支付流水为 pending/closed、且订单仍「待付款」或「已取消未退款」的单；
 *   2. 只处理创建超过 10 分钟、24 小时以内的尝试，避免查历史死单；
 *   3. 调微信查单：
 *        SUCCESS  → 复用 payment.completePayment：推进订单 + 补写 order_in + 补分账；
 *                   若订单已取消，completePayment 会自动登记原路退款；
 *        其它状态 → 只记录本次查询结果，不改本地状态；
 *   4. 单进程 30 分钟内不重复查同一笔（微信查单有频控），每轮最多 20 笔。
 *
 * 该任务只补「支付侧」；退款侧仍有运营主动查询 + 退款通知补偿。
 */

const config = require('./config');
const store = require('./store');
const payment = require('./payment');
const wechatPay = require('./wechatPay');
const fundLock = require('./fundLock');

const INTERVAL_MS = 5 * 60 * 1000;
const MIN_AGE_MS = 10 * 60 * 1000;
const LOOKBACK_MS = 24 * 3600 * 1000;
const RETRY_AFTER_MS = 30 * 60 * 1000;
const MAX_BATCH = 20;

/** outTradeNo → 上次查询时间（仅本进程；多实例靠数据库锁串行，重复查询无副作用） */
const lastQueried = {};

function orderOf(d, orderNo) {
  return (d.orders || []).filter(function (o) {
    return String(o.orderNo) === String(orderNo);
  })[0] || null;
}

function shopOf(d, order) {
  return (d.shops || []).filter(function (s) {
    return Number(s.shopId) === Number(order && order.shopId);
  })[0] || {};
}

/** 待查单队列：先 canceled-late-pay 与最老的待付款，最多 20 笔 */
function candidates(d, now) {
  const list = [];
  (d.paymentTransactions || []).forEach(function (tx) {
    if (tx.provider !== 'wechat') return;
    if ([payment.PAYMENT_STATUS.PENDING, payment.PAYMENT_STATUS.CLOSED].indexOf(tx.status) === -1) return;
    const order = orderOf(d, tx.orderNo);
    if (!order) return;
    const age = now - Number(tx.createTime || 0);
    if (age < MIN_AGE_MS || age > LOOKBACK_MS) return;

    const waitPay = Number(order.status) === 0;
    const cancelledRecently = Number(order.status) === 4 &&
      now - Number(order.cancelTime || tx.createTime || 0) <= LOOKBACK_MS;
    if (!waitPay && !cancelledRecently) return;

    const last = Number(lastQueried[tx.outTradeNo] || 0);
    if (last && now - last < RETRY_AFTER_MS) return;

    list.push({ tx: tx, order: order, cancelled: !waitPay });
  });
  list.sort(function (a, b) {
    if (a.cancelled !== b.cancelled) return a.cancelled ? -1 : 1;
    return Number(a.tx.createTime) - Number(b.tx.createTime);
  });
  return list.slice(0, MAX_BATCH);
}

function ctxFor(d) {
  // 已在 store.runInScope 内，提交由作用域负责；save 只是兼容旧调用点
  return { d: d, save: function () {} };
}

async function queryOne(d, item, out) {
  const tx = item.tx;
  const order = item.order;
  lastQueried[tx.outTradeNo] = Date.now();
  let result;
  try {
    result = await wechatPay.queryPayment(tx, { shop: shopOf(d, order) });
  } catch (e) {
    out.errors.push({ outTradeNo: tx.outTradeNo, message: String((e && e.message) || e).slice(0, 200) });
    return;
  }
  const state = String(result && result.trade_state || '');
  out.checked += 1;
  if (state !== 'SUCCESS') {
    out.states[state || 'UNKNOWN'] = (out.states[state || 'UNKNOWN'] || 0) + 1;
    return;
  }
  const amountFen = Number(result.amount && result.amount.total);
  if (Number.isFinite(amountFen) && amountFen !== Number(tx.amountFen)) {
    out.errors.push({
      outTradeNo: tx.outTradeNo,
      message: '微信查单金额 ' + amountFen + ' 分与本地流水 ' + tx.amountFen + ' 分不一致，未自动入账',
    });
    return;
  }
  try {
    const r = await payment.completePayment(ctxFor(d), {
      orderNo: order.orderNo,
      outTradeNo: tx.outTradeNo,
      transactionId: result.transaction_id,
      amountFen: amountFen,
      successTime: result.success_time ? Date.parse(result.success_time) : Date.now(),
      // 与回调同幂等域：同一微信交易号只处理一次
      eventId: 'QUERY-' + result.transaction_id + '-SUCCESS',
      provider: 'wechat',
      payload: result,
    });
    if (r && r.idempotent) return;
    out.paid += 1;
    if (r && r.latePayment) out.latePaid += 1;
  } catch (e) {
    out.errors.push({
      outTradeNo: tx.outTradeNo,
      message: '查单成功但本地补偿失败：' + String((e && e.message) || e).slice(0, 180),
    });
  }
}

async function queryPendingOnce(now) {
  const ts = now || Date.now();
  const out = {
    checkedAt: ts,
    checkedAtText: require('./util').formatTime(ts, 'YYYY-MM-DD HH:mm:ss'),
    checked: 0,
    paid: 0,
    latePaid: 0,
    errors: [],
    states: {},
    candidates: 0,
  };
  const d = store.load();
  const list = candidates(d, ts);
  out.candidates = list.length;
  for (let i = 0; i < list.length; i++) {
    await queryOne(d, list[i], out);
  }
  // 清理 24 小时前的查询标记，避免长期运行内存增长
  Object.keys(lastQueried).forEach(function (key) {
    if (ts - Number(lastQueried[key] || 0) > LOOKBACK_MS) delete lastQueried[key];
  });
  return out;
}

/**
 * 单轮执行：与资金写请求共用 fundLock，避免查单补偿和用户退款/定时分账交错。
 * @returns {Promise<object>} 本轮统计；未启用真实微信支付时返回 {skipped:true}
 */
async function runOnce() {
  if (payment.paymentMode() !== 'wechat') {
    return { skipped: true, reason: 'mock_payment_mode' };
  }
  if (!wechatPay.credentialsReady(config.payment.wechat)) {
    return { skipped: true, reason: 'wechat_credentials_missing' };
  }
  const releaseFund = await fundLock.acquire(fundLock.LOCK_NAME, 10);
  try {
    return await store.runInScope(function () {
      return queryPendingOnce(Date.now());
    });
  } finally {
    await releaseFund();
  }
}

function start() {
  if (process.env.XZ_PAYMENT_WATCH === 'false') {
    console.log('[payment-watch] 已通过 XZ_PAYMENT_WATCH=false 关闭主动查单');
    return null;
  }
  if (payment.paymentMode() !== 'wechat') {
    console.log('[payment-watch] 当前为演示支付模式，不启动微信主动查单');
    return null;
  }
  if (!wechatPay.credentialsReady(config.payment.wechat)) {
    console.warn('[payment-watch] 微信支付参数不完整，主动查单未启动');
    return null;
  }
  // 启动 60 秒后先补一轮（服务重启后快速捞回漏单），之后每 5 分钟
  const first = setTimeout(function () {
    runOnce().then(function (r) {
      if (r && (r.paid || r.errors.length)) {
        console.log('[payment-watch] 首轮查单：补偿 ' + r.paid + ' 笔，异常 ' + r.errors.length + ' 笔');
      }
    }).catch(function (e) {
      console.error('[payment-watch] 首轮执行失败：', e.message);
    });
  }, 60 * 1000);
  first.unref && first.unref();

  const timer = setInterval(function () {
    runOnce().then(function (r) {
      if (r && (r.paid || r.errors.length)) {
        console.log('[payment-watch] 查单：补偿 ' + r.paid + ' 笔，异常 ' + r.errors.length + ' 笔');
      }
    }).catch(function (e) {
      console.error('[payment-watch] 执行失败：', e.message);
    });
  }, INTERVAL_MS);
  timer.unref && timer.unref();
  return timer;
}

module.exports = {
  INTERVAL_MS,
  MIN_AGE_MS,
  candidates,
  queryPendingOnce,
  runOnce,
  start,
};
