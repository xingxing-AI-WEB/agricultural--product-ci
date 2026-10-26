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
};

/**
 * 给某个用户推一条消息
 * @param {object} d       数据快照
 * @param {number} userId  收件人（0/空则不推，避免产生孤儿消息）
 * @param {string} type    order / fund / cert
 * @param {string} title   标题（列表首行，控制在 20 字内）
 * @param {string} content 正文
 * @returns {object|null}
 */
function push(d, userId, type, title, content) {
  const uid = Number(userId || 0);
  if (!d || !uid) return null;
  if (!Array.isArray(d.messages)) d.messages = [];
  if (!d.seq) d.seq = {};

  d.seq.message = Number(d.seq.message || 0) + 1;
  const msg = {
    msgId: d.seq.message,
    userId: uid,
    type: type,
    title: title,
    content: content,
    time: util.formatTime(Date.now()),
    read: false,
  };
  // 新的在前：列表接口直接按数组顺序返回，不再排序
  d.messages.unshift(msg);
  return msg;
}

/** 推给当前登录用户（订单/认证这类由请求上下文驱动的场景） */
function pushToCurrent(d, type, title, content) {
  const uid = d && d.user ? d.user.userId : 0;
  return push(d, uid, type, title, content);
}

module.exports = { TYPE, push, pushToCurrent };
