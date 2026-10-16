/**
 * 老路径（快递）数据清理
 *
 * v0.4 起平台只做「到店自提 + 商家配送（商家自己骑车送上门）」，快递路径整条删除。
 * 但升级上来的库里还留着快递时代的东西，它们会以非常奇怪的方式冒出来：
 *   - 老订单 `fulfill_type = 0`，却带着「圆通速递 / 中通快递」的运单号与轨迹；
 *   - 站内信「您的订单 xxx 已由圆通速递发出，运单号 xxx」。
 * 代码侧已经不再下发这些快递信息（见 rules.orderDetail / adminRules.adminOrderDetail），
 * 本模块负责把数据本身也清掉。
 *
 * 判定口径（只认这两类，不做模糊猜测）：
 *   ① 老路径订单：`fulfill_type` 不是 1（自提）/ 2（商家配送）
 *   ② 快递话术站内信：标题+内容命中 /快递|速递|运单号|发货/
 *      （v0.4 门店履约的口径是「接单 / 骑手配送」，站内信里不该再出现「发货」字样）
 *
 * 安全约定：
 *   - 默认只预演（plan），写库必须显式 --apply；
 *   - 农户收益账单（farmer_income）/ 佣金台账不删，只在有引用时报警提示人工确认；
 *   - 删除走集合的 splice，保证两个驱动（MySQL / JSON）都能真正落库。
 */

const ORDER_FULFILL = { PICKUP: 1, DELIVERY: 2 };
const COURIER_RE = /快递|速递|运单号|发货/;

function isLegacyOrder(o) {
  const ft = Number(o.fulfillType || 0);
  return ft !== ORDER_FULFILL.PICKUP && ft !== ORDER_FULFILL.DELIVERY;
}

function isCourierMessage(m) {
  return COURIER_RE.test(String(m.title || '') + ' ' + String(m.content || ''));
}

/**
 * 体检：列出需要清理的数据（不改任何数据）
 */
function plan(d) {
  const orders = (d.orders || []).filter(isLegacyOrder);
  const messages = (d.messages || []).filter(isCourierMessage);
  const adminMessages = (d.adminMessages || []).filter(isCourierMessage);
  const orderNos = {};
  orders.forEach(function (o) { orderNos[String(o.orderNo)] = true; });

  const idempotents = Object.keys(d.idempotents || {}).filter(function (k) {
    return orderNos[String(d.idempotents[k])];
  });
  // 只报警不删除：这些表牵涉钱与结算，必须人工确认
  const referenced = {
    farmerIncome: (d.farmerIncome || []).filter(function (r) { return orderNos[String(r.orderNo)]; }),
    commissionRecords: (d.commissionRecords || []).filter(function (r) { return orderNos[String(r.orderNo)]; }),
    settlements: (d.settlements || []).filter(function (r) {
      return orderNos[String(r.orderNo)] || (r.orderNos || []).some(function (no) { return orderNos[String(no)]; });
    }),
  };

  return {
    needed: !!(orders.length || messages.length || adminMessages.length),
    orders: orders,
    messages: messages,
    adminMessages: adminMessages,
    idempotents: idempotents,
    referenced: referenced,
  };
}

/** 执行清理（就地修改快照，调用方负责提交） */
function apply(d) {
  const p = plan(d);
  // 倒序 splice：集合代理能正确标记删除，两个驱动都会真的删行
  for (let i = (d.orders || []).length - 1; i >= 0; i--) {
    if (isLegacyOrder(d.orders[i])) d.orders.splice(i, 1);
  }
  for (let i = (d.messages || []).length - 1; i >= 0; i--) {
    if (isCourierMessage(d.messages[i])) d.messages.splice(i, 1);
  }
  for (let i = (d.adminMessages || []).length - 1; i >= 0; i--) {
    if (isCourierMessage(d.adminMessages[i])) d.adminMessages.splice(i, 1);
  }
  // 幂等键指向已删订单的一并清掉，避免重复提交记录命中不存在的订单
  Object.keys(d.idempotents || {}).forEach(function (k) {
    const o = (d.orders || []).filter(function (x) { return String(x.orderNo) === String(d.idempotents[k]); })[0];
    if (!o) delete d.idempotents[k];
  });
  return {
    ordersDeleted: p.orders.length,
    messagesDeleted: p.messages.length,
    adminMessagesDeleted: p.adminMessages.length,
    idempotentsDeleted: p.idempotents.length,
  };
}

/**
 * 启动自检用：只报告有没有老路径残留（绝不自动删数据）
 */
function inspect(store) {
  const st = store || require('./store');
  const scope = require('./scope');
  return st.readScope().then(function (sc) {
    const p = scope.run(sc.data, function () { return plan(sc.data); });
    if (!p.needed) return { needed: false, message: '' };
    return {
      needed: true,
      message: '检测到老路径（快递）残留：订单 ' + p.orders.length + ' 笔 / 站内信 '
        + (p.messages.length + p.adminMessages.length) + ' 条 → 执行 node tools/purge_legacy_path.js --apply 清理',
    };
  }).catch(function (e) {
    return { needed: false, message: '老路径数据自检失败（不影响启动）：' + (e && e.message) };
  });
}

module.exports = {
  ORDER_FULFILL: ORDER_FULFILL,
  COURIER_RE: COURIER_RE,
  isLegacyOrder: isLegacyOrder,
  isCourierMessage: isCourierMessage,
  plan: plan,
  apply: apply,
  inspect: inspect,
};
