#!/usr/bin/env node
/**
 * 售后规则自测（F2）
 *
 * 锁定三件事：
 *  1. 原因目录是唯一口径：code 唯一、必填项标注清楚、未知 code 直接拒绝
 *     （不能静默降级成「其他」）；
 *  2. 举证要求：requiresPhoto 的原因（坏果/破损/缺重/错发等）至少 1 张照片；
 *  3. 理赔时限：坏果类走「坏果包赔窗口」(platform_settings.damageWindowDays)，
 *     其它走「售后窗口」(settlement_configs.afterSaleDays)；窗口 0 = 关闭。
 *
 * 纯函数自测，不需要数据库/HTTP。
 */

const assert = require('assert');
const afterSale = require('../src/afterSale');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

/** 构造最小请求快照：平台设置行 + 结算配置行 */
function snapshotWith(options) {
  const o = options || {};
  return {
    platformSettings: [{ id: 1, damageWindowDays: o.damageWindowDays === undefined ? 7 : o.damageWindowDays }],
    settlementConfigs: o.afterSaleDays === undefined ? [] : [{ id: 1, afterSaleDays: o.afterSaleDays }],
  };
}

(function run() {
  console.log('售后规则（原因 / 举证 / 理赔时限）专项');
  console.log('========================================================');

  /* ① 目录：code 唯一，坏果类必须可识别，需举证原因带 hint */
  const list = afterSale.list();
  assert.ok(list.length >= 8, '原因目录应有足够粒度，实际 ' + list.length + ' 条');
  const codes = list.map(function (r) { return r.code; });
  assert.strictEqual(new Set(codes).size, codes.length, '原因 code 不得重复');
  assert.ok(list.some(function (r) { return r.damageWindow; }), '应有受坏果包赔窗口约束的原因');
  assert.ok(list.some(function (r) { return r.requiresPhoto; }), '应有需举证的原因');
  list.filter(function (r) { return r.requiresPhoto; }).forEach(function (r) {
    assert.ok(r.hint, '需举证的原因必须带举证提示：' + r.code);
  });
  ok('原因目录 ' + list.length + ' 条：code 唯一、举证提示齐备');

  /* ② 按 code 解析；未知 code 必须报错，不能降级 */
  const damaged = afterSale.resolve({ reasonCode: 'damaged' });
  assert.strictEqual(damaged.code, 'damaged');
  assert.strictEqual(damaged.damageWindow, true);
  assert.strictEqual(damaged.requiresPhoto, true);
  assert.strictEqual(afterSale.resolve({ reasonCode: 'not_received' }).damageWindow, false);
  assert.throws(function () { afterSale.resolve({ reasonCode: 'not_exist' }); }, /原因无效/);
  ok('按 code 解析：未知 code 直接拒绝（不静默降级）');

  /* ③ 老客户端只传 reason 文案：能对上标准原因就升级，对不上按 legacy 兼容放行 */
  const byLabel = afterSale.resolve({ reason: '腐烂变质' });
  assert.strictEqual(byLabel.code, 'spoiled');
  assert.strictEqual(byLabel.legacy, false);
  const legacy = afterSale.resolve({ reason: '商品变质或损坏' });
  assert.strictEqual(legacy.legacy, true, '历史文案应走 legacy 兼容');
  assert.strictEqual(legacy.requiresPhoto, false, 'legacy 不能强制举证（否则老入口全挂）');
  assert.strictEqual(afterSale.resolve({}), null, '无原因返回 null');
  ok('兼容老文案：标准文案升级、非标准文案 legacy 放行');

  /* ④ 举证：需举证原因没图必须拒；有图放行；不需举证的原因没图也放行 */
  assert.throws(function () { afterSale.assertEvidence(damaged, []); }, /凭证照片/);
  assert.doesNotThrow(function () { afterSale.assertEvidence(damaged, ['https://x/a.jpg']); });
  assert.doesNotThrow(function () { afterSale.assertEvidence(afterSale.resolve({ reasonCode: 'not_received' }), []); });
  ok('举证校验：需举证原因无图被拒，有图 / 无需举证原因放行');

  /* ⑤ 时限：坏果 7 天窗口；普通原因也 7 天（默认） */
  const d7 = snapshotWith({});
  const received8Days = Date.now() - 8 * 24 * 3600 * 1000;
  assert.throws(function () {
    afterSale.assertWithinWindow({ status: 3, receiveTime: received8Days }, damaged, d7);
  }, /售后期限/, '坏果类超过 7 天应被拒');
  assert.doesNotThrow(function () {
    afterSale.assertWithinWindow({ status: 3, receiveTime: Date.now() - 1 * 24 * 3600 * 1000 }, damaged, d7);
  });
  ok('坏果类：签收 8 天超窗被拒、1 天放行');

  /* ⑥ 坏果窗口 0 = 关闭该类售后（普通售后仍可走） */
  const dClosed = snapshotWith({ damageWindowDays: 0 });
  assert.throws(function () {
    afterSale.assertWithinWindow({ status: 3, receiveTime: Date.now() - 1 * 24 * 3600 * 1000 }, damaged, dClosed);
  }, /坏果包赔窗口已关闭/);
  assert.doesNotThrow(function () {
    afterSale.assertWithinWindow({ status: 3, receiveTime: Date.now() - 1 * 24 * 3600 * 1000 },
      afterSale.resolve({ reasonCode: 'not_received' }), dClosed);
  });
  ok('坏果包赔窗口 0：坏果类关闭，其它原因不受影响');

  /* ⑦ 待收货（2）还没签收，不套「签收后 N 天」窗口 */
  assert.doesNotThrow(function () {
    afterSale.assertWithinWindow({ status: 2, receiveTime: 0 }, damaged, d7);
  });
  ok('待收货订单不套签收后窗口');

  /* ⑧ policyOf 下发窗口口径：坏果窗口取平台设置、普通窗口取结算配置 */
  const p = afterSale.policyOf(snapshotWith({ damageWindowDays: 3 }));
  assert.strictEqual(p.damageWindowDays, 3);
  assert.strictEqual(p.damageEnabled, true);
  assert.ok(p.generalDays >= 0);
  assert.strictEqual(afterSale.policyOf(snapshotWith({ damageWindowDays: 0 })).damageEnabled, false);
  ok('policyOf：坏果窗口/普通窗口/开关与配置一致');

  console.log('========================================================');
  console.log('全部通过 ✅  共 ' + passed + ' 项断言');
})();
