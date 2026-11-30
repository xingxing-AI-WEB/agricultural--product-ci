/**
 * 已下线履约（老路径 / 自提）数据清理
 *
 * 批次 4（2026-10-27）起平台履约只剩「全国发快递」（fulfillType=2）。
 * 升级上来的库里可能还留着两代旧履约的数据，它们会以非常奇怪的方式冒出来：
 *   - 老路径订单 `fulfill_type = 0`（v0.4 之前的农产物流单）；
 *   - 自提订单 `fulfill_type = 1`（批次 4 已下线，带自提码）；
 *   - 站内信「请到店自提 / 自提码 668812 / 骑手配送」。
 * 代码侧已不再认这两种履约（下单传 1 → 40008；核销接口已删），
 * 本模块负责把数据本身也清掉。
 *
 * 判定口径（只认这几类，不做模糊猜测）：
 *   ① 残留订单：`fulfillType` 不是 2（快递）
 *   ② 自提话术站内信：标题+内容命中 /自提|骑手|门店配送/
 *      （快递是现在的唯一履约方式，「已发货 / 运单号」是合法话术，不能误删）
 *
 * 安全约定：
 *   - 默认只预演（plan），写库必须显式 --apply；
 *   - 农户收益账单（farmer_income）/ 佣金台账不删，只在有引用时报警提示人工确认；
 *   - 删除走集合的 splice，保证两个驱动（MySQL / JSON）都能真正落库。
 */

const EXPRESS_FULFILL = 2;
const LEGACY_FULFILL_RE = /自提|骑手|门店配送/;

function isLegacyOrder(o) {
  return Number(o.fulfillType || 0) !== EXPRESS_FULFILL;
}

function isLegacyMessage(m) {
  return LEGACY_FULFILL_RE.test(String(m.title || '') + ' ' + String(m.content || ''));
}

/**
 * 体检：列出需要清理的数据（不改任何数据）
 */
function plan(d) {
  const orders = (d.orders || []).filter(isLegacyOrder);
  const messages = (d.messages || []).filter(isLegacyMessage);
  const adminMessages = (d.adminMessages || []).filter(isLegacyMessage);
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
    if (isLegacyMessage(d.messages[i])) d.messages.splice(i, 1);
  }
  for (let i = (d.adminMessages || []).length - 1; i >= 0; i--) {
    if (isLegacyMessage(d.adminMessages[i])) d.adminMessages.splice(i, 1);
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
 * 启动自检用：只报告有没有已下线履约残留（绝不自动删数据）
 */
function inspect(store) {
  const st = store || require('./store');
  const scope = require('./scope');
  return st.readScope().then(function (sc) {
    // runWith 而非 run：保留作用域句柄（P3-1，2026-11-25，理由见 communityData.runRepair）
    const p = scope.runWith(sc.data, sc, function () { return plan(sc.data); });
    if (!p.needed) return { needed: false, message: '' };
    return {
      needed: true,
      message: '检测到已停用履约（老路径/自提）残留：订单 ' + p.orders.length + ' 笔 / 站内信 '
        + (p.messages.length + p.adminMessages.length) + ' 条 → 执行 node tools/purge_legacy_path.js --apply 清理',
    };
  }).catch(function (e) {
    return { needed: false, message: '履约残留自检失败（不影响启动）：' + (e && e.message) };
  });
}

module.exports = {
  EXPRESS_FULFILL: EXPRESS_FULFILL,
  LEGACY_FULFILL_RE: LEGACY_FULFILL_RE,
  isLegacyOrder: isLegacyOrder,
  isLegacyMessage: isLegacyMessage,
  plan: plan,
  apply: apply,
  inspect: inspect,
};
