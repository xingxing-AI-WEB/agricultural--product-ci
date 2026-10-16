/**
 * 老路径（快递）数据清理工具
 *
 * 背景：v0.4 起平台只做「到店自提 + 商家配送（商家自己骑车送上门）」，快递路径整条删除。
 * 但库里可能还留着快递时代的订单与站内信，会在小程序上以很怪的方式露出来，例如：
 *   - 订单详情「配送进度」显示「圆通速递 75543426495895 / 圆通速递已揽收」；
 *   - 消息中心「您的订单 xxx 已由圆通速递发出，运单号 xxx」。
 * 代码侧已经不再下发这些快递信息（见 src/rules.js 的 orderDetail、
 * src/adminRules.js 的 adminOrderDetail），本工具把数据本身也清掉。
 *
 * 清什么：
 *   ① 老路径订单（orders.fulfill_type 不是 1 自提 / 2 商家配送）及其明细、幂等键
 *   ② C 端 / 运营端站内信里命中 快递|速递|运单号|发货 的记录
 * 不清什么（只报警，请人工确认）：
 *   - 农户收益账单 farmer_income、佣金台账 commission_records、结算单 settlements
 *     （牵涉钱与结算口径，不能由脚本替业务做主）
 *
 * 用法：
 *   node tools/purge_legacy_path.js            # 预演，只报告不改库（默认）
 *   node tools/purge_legacy_path.js --apply    # 真的删除
 *
 * 说明：MySQL 驱动下直接对线上库执行即可；JSON 驱动是进程内快照，跑完记得重启后端。
 */

const store = require('../src/store');
const legacyCleanup = require('../src/legacyCleanup');

const APPLY = process.argv.indexOf('--apply') > -1;

async function main() {
  const target = store.describe();
  console.log('老路径（快递）数据清理' + (APPLY ? '（--apply 已写库）' : '（预演，未改库；加 --apply 生效）'));
  console.log('  存储驱动：' + target.driver + '  →  ' + target.target);
  console.log('');
  console.log('========================================================');

  await store.init();
  const scope = require('../src/scope');
  const sc = await store.readScope();
  const outcome = scope.run(sc.data, function () {
    const p = legacyCleanup.plan(sc.data);
    return { plan: p, result: APPLY && p.needed ? legacyCleanup.apply(sc.data) : null };
  });
  const p = outcome.plan;

  console.log('清点结果：');
  console.log('  ① 老路径订单 ' + p.orders.length + ' 笔');
  p.orders.forEach(function (o) {
    const express = o.express ? (' / ' + (o.express.company || '快递') + ' ' + (o.express.no || '')) : '';
    console.log('     · ' + o.orderNo + '（fulfillType=' + Number(o.fulfillType || 0)
      + ' status=' + o.status + '）' + express);
  });
  console.log('  ② C 端快递话术站内信 ' + p.messages.length + ' 条 / 运营端 ' + p.adminMessages.length + ' 条');
  p.messages.forEach(function (m) { console.log('     · [C端] ' + m.title + '：' + String(m.content).slice(0, 48)); });
  p.adminMessages.forEach(function (m) { console.log('     · [运营端] ' + m.title + '：' + String(m.content).slice(0, 48)); });
  console.log('  ③ 指向被删订单的幂等键 ' + p.idempotents.length + ' 个');

  const refs = p.referenced;
  if (refs.farmerIncome.length || refs.commissionRecords.length || refs.settlements.length) {
    console.log('');
    console.log('⚠ 以下记录引用了这些老路径订单，脚本**不会**动它们，请人工确认：');
    if (refs.farmerIncome.length) console.log('   · 农户收益账单 ' + refs.farmerIncome.length + ' 条');
    if (refs.commissionRecords.length) console.log('   · 佣金台账 ' + refs.commissionRecords.length + ' 条');
    if (refs.settlements.length) console.log('   · 结算单 ' + refs.settlements.length + ' 条');
  }

  console.log('');
  if (!p.needed) {
    console.log('  ✅ 没有老路径残留数据，无需清理（幂等：可重复执行）。');
    return;
  }
  if (!APPLY) {
    console.log('  以上为预演结果，未修改任何数据。确认后执行：node tools/purge_legacy_path.js --apply');
    return;
  }

  await sc.commit();
  const r = outcome.result;
  console.log('  ✅ 已清理：老路径订单 -' + r.ordersDeleted + ' 笔 / C 端站内信 -' + r.messagesDeleted
    + ' 条 / 运营端站内信 -' + r.adminMessagesDeleted + ' 条 / 幂等键 -' + r.idempotentsDeleted + ' 个');
  if (target.driver === 'json') {
    console.log('  ⚠ JSON 驱动有进程内快照，正在运行的后端需重启后才会读到本次清理。');
  }
  console.log('  建议自测：node tools/smoke_fulfill.js && node tools/smoke_api.js');
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.code ? e.code + ' ' : '') + (e && e.message));
  process.exitCode = 1;
}).then(function () {
  return Promise.resolve(store.close()).catch(function () {});
});
