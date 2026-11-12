/**
 * C 端站内消息（订单 / 资金 / 认证）
 *
 * 从 sweep.js 抽出来的原因：佣金解冻折算爱心值发生在 loveValue 里，
 * 而不是订单流程里。如果通知仍写在 sweep 内部，爱心值到账就永远发不出消息
 * —— 单轨下爱心值是佣金唯一的可见形态，不主动告知，用户等于不知道钱到了。
 *
 * 结构沿用 d.messages（seed.js 的 MESSAGES 同构）：
 *   { msgId, userId, type, title, content, time, read }
 */

const util = require('./util');

const TYPE = {
  ORDER: 'order',
  FUND: 'fund',
  CERT: 'cert',
  // 商品审核/下架/视频转码等商家商品类消息；C 端消息中心已有「商品」Tab
  GOODS: 'goods',
};

/**
 * 消息归属：同一个微信用户可能既是买家又是商家。
 * 买家侧（下单/退款/爱心值）进 user 消息中心，商家经营侧（新订单/结算/商品审核/认证）
 * 进商家工作台消息，两边各看各的未读数，互不串台。
 * 历史数据没有 scope，按 user 兼容。
 */
function scopeOf(m) {
  return m && m.scope === 'merchant' ? 'merchant' : 'user';
}

/**
 * 给某个用户推一条消息
 * @param {object} d       数据快照
 * @param {number} userId  收件人（0/空则不推，避免产生孤儿消息）
 * @param {string} type    order / fund / cert
 * @param {string} title   标题（列表首行，控制在 20 字内）
 * @param {string} content 正文
 * @returns {object|null}
 */
function push(d, userId, type, title, content, opts) {
  const uid = Number(userId || 0);
  if (!d || !uid) return null;
  if (!Array.isArray(d.messages)) d.messages = [];
  if (!d.seq) d.seq = {};
  const o = opts || {};
  const noticeKey = String(o.noticeKey || '');
  /*
   * 业务幂等键：同一用户同一业务事件只推一条。
   * 例：重复点“催付”、重复保存商品、同一结算单重复推进状态时，
   * 业务状态本身可能被拦截，但通知不能因为重试而叠加。
   */
  if (noticeKey && d.messages.some(function (m) {
    return Number(m.userId) === uid && String(m.noticeKey || '') === noticeKey;
  })) {
    return null;
  }

  d.seq.message = Number(d.seq.message || 0) + 1;
  const msg = {
    msgId: d.seq.message,
    userId: uid,
    type: type,
    scope: o.scope === 'merchant' ? 'merchant' : 'user',
    title: title,
    content: content,
    time: util.formatTime(Date.now()),
    read: false,
  };
  if (noticeKey) msg.noticeKey = noticeKey;
  if (o.goodsId) msg.goodsId = Number(o.goodsId);
  // 新的在前：列表接口直接按数组顺序返回，不再排序
  d.messages.unshift(msg);
  return msg;
}

// pushToCurrent 已随多用户改造（A3，2026-10-28）删除：没有「当前用户」这种全局上下文，
// 调用方必须显式给 userId（见 sweep.pushMessage 与各路由 notify.push(d, ctx.user.userId, ...)）

module.exports = { TYPE, push, scopeOf };
