#!/usr/bin/env node
/**
 * 发货时效与超时提醒判定自测（F1 / F6）
 *
 * 改造前：`发货时效` / `超时提醒` 是平台设置里两个「只保存展示、未接入任何判定」
 * 的字段，真正的超时判定写死在 adminRules.BIZ.ACCEPT_TIMEOUT_MS = 24h，
 * 前端还有一份 admin/src/config/constants.ts 的同名常量。运营把它改成 48h/12h
 * 对系统没有任何影响。
 *
 * 改造后：判定统一走 platformConfig.shipSla（平台设置 → 单一口径 → 所有消费方）。
 * 本脚本锁定这条口径，防止有人再把它改回硬编码。
 */

const assert = require('assert');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

function hoursAgo(h) {
  return Date.now() - h * 3600 * 1000;
}

/** 造一个只有平台设置行的最小快照 */
function snapshotWith(overrides) {
  return {
    platformSettings: [Object.assign({
      id: 1,
      deliverHours: 48,
      overtimeRemindHours: 24,
      damageWindowDays: 7,
    }, overrides || {})],
  };
}

(function run() {
  console.log('发货时效与超时提醒判定专项');
  console.log('========================================================');

  const platformConfig = require('../src/platformConfig');

  /* ① 配置读取：有记录读记录，无记录回落默认（48h / 24h / 7 天） */
  assert.strictEqual(platformConfig.deliverHours(snapshotWith({})), 48);
  assert.strictEqual(platformConfig.deliverHours({ platformSettings: [] }), 48);
  assert.strictEqual(platformConfig.overtimeRemindHours(snapshotWith({ overtimeRemindHours: 12 })), 12);
  assert.strictEqual(platformConfig.damageWindowDays(snapshotWith({ damageWindowDays: 3 })), 3);
  ok('配置读取：有记录按记录，无记录回落 48h/24h/7天');

  /* ② 48h 时限：付款 30 小时 → 未超时、未进入提醒窗口（提醒提前量 24h，剩 18h < 24h 应预警） */
  const d48 = snapshotWith({});
  const o30 = { status: 1, payTime: hoursAgo(30) };
  const sla30 = platformConfig.shipSla(o30, d48);
  assert.strictEqual(sla30.overdue, false, '付款 30h 未超 48h，不得判超时');
  assert.strictEqual(sla30.warn, true, '剩 18h < 提醒提前量 24h，应进入预警');
  ok('48h 时限：付款 30h 未超时但已进入预警窗口');

  /* ③ 48h 时限：付款 49 小时 → 超时 */
  const sla49 = platformConfig.shipSla({ status: 1, payTime: hoursAgo(49) }, d48);
  assert.strictEqual(sla49.overdue, true, '付款 49h 应判超时');
  assert.strictEqual(sla49.warn, false, '已超时不再算「临近」');
  ok('48h 时限：付款 49h 判超时且不再算临近');

  /* ④ 运营把发货时效改成 72h，同一笔 49h 的订单不再是超时（证明配置真的生效） */
  const d72 = snapshotWith({ deliverHours: 72 });
  const sla72 = platformConfig.shipSla({ status: 1, payTime: hoursAgo(49) }, d72);
  assert.strictEqual(sla72.overdue, false, '时效改 72h 后 49h 不应超时');
  ok('配置生效：发货时效改 72h 后同一订单不再判超时');

  /* ⑤ 发货时效设为 0 = 不设时限：既不超时也不预警 */
  const d0 = snapshotWith({ deliverHours: 0 });
  const sla0 = platformConfig.shipSla({ status: 1, payTime: hoursAgo(999) }, d0);
  assert.strictEqual(sla0, null, '时效为 0 时不应产生 SLA 判定');
  ok('发货时效 0 = 关闭判定（不产生超时/预警）');

  /* ⑥ 非待发货状态不参与判定 */
  assert.strictEqual(platformConfig.shipSla({ status: 2, payTime: hoursAgo(100) }, d48), null);
  assert.strictEqual(platformConfig.shipSla({ status: 1, payTime: 0 }, d48), null);
  assert.strictEqual(platformConfig.shipSla(null, d48), null);
  ok('非待发货 / 无支付时间 / 空订单均不参与判定');

  /* ⑦ adminRules.isAcceptOverdue 与 shipSla 同源：不再硬编码 24h */
  const adminRules = require('../src/adminRules');
  assert.strictEqual(adminRules.isAcceptOverdue({ status: 1, payTime: hoursAgo(30) }, d48), false,
    '30h 在 48h 口径下不应超时（旧硬编码 24h 会误判为超时）');
  assert.strictEqual(adminRules.isAcceptOverdue({ status: 1, payTime: hoursAgo(49) }, d48), true);
  assert.strictEqual(adminRules.isAcceptOverdue({ status: 1, payTime: hoursAgo(49) }, d72), false,
    '运营改 72h 后 isAcceptOverdue 必须跟着变');
  ok('isAcceptOverdue 与 shipSla 同源，旧的 24h 硬编码已失效');

  console.log('========================================================');
  console.log('全部通过 ✅  共 ' + passed + ' 项断言');
})();
