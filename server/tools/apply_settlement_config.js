/**
 * 写入一套可用的全局分账配置（幂等，仅在 L1 尚未配置时写入）
 *
 * 2026-11-11 需求：分配模型测试人员填的数字不算数，给一套正常口径，
 * 让运营端 / 小程序能显示比例，并让订单可以正常出快照与对账。
 *
 * 口径（与 admin/src/mock/seed.ts 演示配置一致）：
 *   供货方 68% / 平台 6% / 爱心推广员（一级）26%
 *   佣金池 20%（从推广员科目切出）
 *   佣金池内部：出单人 80% / 直接推荐人 20%
 *   技术服务费含在平台内；T+7；1 元 = 10 爱心值；起兑 ¥1；售后 7 天；自动确认 15 天
 *
 * 分级说明：
 *   出单人  = 订单的直接推广员（分享链接的人）；
 *   推荐人  = 直接推广员的直接邀请人；
 *   再往上的人不参与分配（A 邀请 B、B 卖 → A 有；B 邀请 C、C 卖 → B 有、A 没有）。
 *
 * 用法：
 *   node tools/apply_settlement_config.js            # 预演，只报告
 *   node tools/apply_settlement_config.js --apply    # 写库
 */

const store = require('../src/store');
const settlementConfig = require('../src/settlementConfig');

const APPLY = process.argv.indexOf('--apply') > -1;

const CONFIG = {
  level: 1,
  scopeId: '0',
  supplierRateBp: 6800,
  platformRateBp: 600,
  promoterRateBp: 2600,
  commissionPoolRateBp: 2000,
  selfShareRateBp: 8000,
  referrerRateBp: 2000,
  techFeeMode: 'inside',
  taxRateBp: 0,
  settleDays: 7,
  loveRate: 10,
  exchangeEnabled: 1,
  exchangeMinFen: 100,
  exchangeMaxFen: 0,
  noReferrerOwner: '',
  dailyStayLove: 2,
  stayStreak7Love: 10,
  donateEnabled: 1,
  // P0（2026-11-30）：最小捐赠 10 → 1（1 个 = 0.1 元，消解图 5 硬门槛）；与 settlementConfig.DEFAULTS 同步
  donateMinLove: 1,
  donatePlatformBp: 2000,
  autoConfirmDays: 15,
  afterSaleDays: 7,
  loveDeductMaxBp: 1000,
  allowProcessedFood: 0,
  boostDayFen: 1990,
  boostWeekFen: 9900,
  boostMonthFen: 29900,
  // L8：默认不设有效期（0 = 永久有效），要治理沉淀负债时在运营端改
  loveExpireDays: 0,
  loveExpireRemindDays: 7,
};

async function main() {
  await store.init();
  const sc = await store.readScope();
  const d = sc.data;
  const layers = settlementConfig.listLayers(d);

  if (layers.global) {
    console.log('L1 已配置（v' + layers.global.version + '），不覆盖：');
    console.log(JSON.stringify(layers.global.config, null, 2));
    return;
  }

  console.log('当前 L1 未配置。将写入：');
  console.log('  供货方 ' + (CONFIG.supplierRateBp / 100) + '% / 平台 ' + (CONFIG.platformRateBp / 100) +
    '% / 爱心推广员（一级） ' + (CONFIG.promoterRateBp / 100) + '%');
  console.log('  佣金池 ' + (CONFIG.commissionPoolRateBp / 100) + '%，内部 出单人 ' +
    (CONFIG.selfShareRateBp / 100) + '% / 直接推荐人 ' + (CONFIG.referrerRateBp / 100) + '%');
  console.log('  T+' + CONFIG.settleDays + ' / 1 元 = ' + CONFIG.loveRate + ' 爱心值 / 售后 ' +
    CONFIG.afterSaleDays + ' 天');
  if (!APPLY) {
    console.log('预演结束；确认无误后加 --apply 写库。');
    return;
  }

  const rec = settlementConfig.save(d, { adminId: 1, name: '超级管理员' }, CONFIG);
  await sc.commit();
  console.log('已写入 L1 分账配置 v' + rec.version + '（id=' + rec.id + '）。');
  console.log('下一步：重启后端（JSON 驱动）或直接在小程序/运营端刷新即可读到新比例。');
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  process.exitCode = 1;
}).then(function () {
  return Promise.resolve(store.close()).catch(function () {});
});
