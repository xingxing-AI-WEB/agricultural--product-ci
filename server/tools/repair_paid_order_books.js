/**
 * 历史已支付订单账务补记（资金对账修复）
 *
 * 背景（2026-11-16）：三层对账发现部分已支付订单缺少分账快照 / 平台台账 order_in。
 * 新订单在下单/支付链路会同时写入两者；本工具只针对**历史遗漏**做补记：
 *   - 缺分账快照 → 按当前生效配置补建（幂等：已有快照不覆盖）
 *   - 缺 order_in 收单入账 → 补一条正向分录（先查重，不重复入账）
 *   - 每单写一条操作日志，记录操作人（系统修复）、原因与原单号
 *
 * 用法：
 *   node tools/repair_paid_order_books.js                 # 干跑，只列出待补订单
 *   node tools/repair_paid_order_books.js --apply         # 真正补记
 *   node tools/repair_paid_order_books.js --order=20261016290980 --apply   # 只补指定单
 *
 * 注意：补记快照按「当前配置」计算，不会回改订单已收金额；这与 settlementSnapshot.recalc
 * 的口径一致。补记前请确认当前三科目配置就是该历史订单应适用的配置。
 */

const store = require('../src/store');
const settlementSnapshot = require('../src/settlementSnapshot');
const settlementEngine = require('../src/settlementEngine');
const adminRules = require('../src/adminRules');

const APPLY = process.argv.indexOf('--apply') > -1;
const ORDER_ARG = (function () {
  const hit = process.argv.filter(function (a) { return a.indexOf('--order=') === 0; })[0];
  return hit ? hit.slice('--order='.length).trim() : '';
})();

const PAID_STATUS = [1, 2, 3, 5, 6];

function hasOrderIn(d, orderNo) {
  return (d.platformLedger || []).some(function (row) {
    return String(row.orderNo) === String(orderNo) &&
      row.bizType === 'order_in' && Number(row.direction) === 1;
  });
}

(async function main() {
  let changed = 0;
  try {
    await store.init();
    await store.runInScope(function (d) {
      const orders = (d.orders || []).filter(function (o) {
        if (PAID_STATUS.indexOf(Number(o.status)) === -1) return false;
        return !ORDER_ARG || String(o.orderNo) === ORDER_ARG;
      });
      orders.forEach(function (order) {
        const hasSnapshot = !!settlementSnapshot.find(d, order.orderNo);
        const hasIn = hasOrderIn(d, order.orderNo);
        if (hasSnapshot && hasIn) return;
        changed += 1;
        console.log('  ' + order.orderNo +
          ' 缺' + (hasSnapshot ? '' : '分账快照') +
          (!hasSnapshot && !hasIn ? ' / ' : '') +
          (hasIn ? '' : 'order_in') +
          '（实付 ¥' + (Number(order.payAmount || 0) / 100).toFixed(2) + '）');
        if (!APPLY) return;
        if (!hasSnapshot) {
          settlementSnapshot.record(d, order);
        }
        if (!hasIn) {
          settlementEngine.appendLedger(d, {
            bizType: 'order_in',
            orderNo: order.orderNo,
            shopId: Number(order.shopId || 0),
            userId: Number(order.userId || 0),
            direction: 1,
            amountFen: Number(order.payAmount || 0),
            remark: '历史订单补记收单入账（资金对账修复）：实付 ¥' +
              (Number(order.payAmount || 0) / 100).toFixed(2) +
              '（含运费 ¥' + (Number(order.freightAmount || 0) / 100).toFixed(2) + '）',
          });
        }
        adminRules.writeOperationLog(d, { adminId: 0, name: '系统修复' },
          '资金对账', '补记历史订单账务', order.orderNo,
          order.orderNo,
          {},
          {
            snapshot: !hasSnapshot,
            orderIn: !hasIn,
            operator: 'repair_paid_order_books',
            reason: '已支付订单缺少分账快照或收单入账，按当前配置补记',
          });
      });
    });
    console.log((APPLY ? '已补记 ' : '待补记 ') + changed + ' 笔订单');
    if (!APPLY) console.log('提示：加 --apply 才会真正写入；补记前请确认当前分账配置适用于这些历史订单。');
    await store.close();
  } catch (e) {
    console.error('[repair_paid_order_books] 失败：' + (e && e.message));
    process.exit(1);
  }
})();
