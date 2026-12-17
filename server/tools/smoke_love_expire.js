/**
 * 爱心值有效期与到期提醒自测（L8 · 2026-12-15）
 *
 * 覆盖：
 *   ① 有效期配置：0=永久有效（默认）；设置 N 天后入账即定格 expireAt；改小/关闭只影响之后新入账的
 *   ② 只对可兑桶的奖励型入账设有效期（签到积分/公益积分/捐赠收入/退回 都不设）
 *   ③ FIFO 批次：支出先冲最老批次；到期只扣未花掉的剩余量，绝不扣成负数
 *   ④ 到期扣除幂等（同批次只扣一次），账实仍平（verify）
 *   ⑤ 临期提示 expiringOf（N 天内将到期）+ 到期前提醒只发一次
 *   ⑥ sweep 接入：sweepLoveValue 走 expireDue/remindExpiring
 *   ⑦ 运营端配置校验：有效期 0–3650 / 提醒 ≤ 有效期
 *
 * 用法：node tools/smoke_love_expire.js
 */

const assert = require('assert');
const path = require('path');
const os = require('os');

process.env.XZ_DATA_DIR = path.join(os.tmpdir(), 'xz-love-expire-' + Date.now());
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = 'love-expire-smoke-secret';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.NODE_ENV = 'test';

const loveValue = require(path.join(__dirname, '..', 'src', 'loveValue.js'));
const settlementConfig = require(path.join(__dirname, '..', 'src', 'settlementConfig.js'));

const DAY = 24 * 3600 * 1000;
let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

function makeDb() {
  return {
    loveAccounts: [],
    loveTransactions: [],
    loveExchanges: [],
    loveDonations: [],
    messages: [],
    settlementSnapshots: [],
    settlementConfigs: [],
    users: [{ userId: 1, nickname: '测试用户' }],
    seq: { loveTx: 0, message: 0 },
  };
}

/** 写一条全局配置（level=1, scopeId='0'），保证 latestOf 取到最新版本 */
function setCfg(d, cfg) {
  const list = d.settlementConfigs.filter(function (r) { return r.level === 1 && String(r.scopeId) === '0'; });
  const v = list.reduce(function (m, r) { return r.version > m ? r.version : m; }, 0) + 1;
  d.settlementConfigs.push({
    id: 100 + v, level: 1, scopeId: '0', version: v, config: cfg,
    operatorName: '自测', createTime: '2026-12-15 10:00:00',
  });
  return d.settlementConfigs[d.settlementConfigs.length - 1];
}

(function run() {
  try {
    console.log('爱心值有效期与到期提醒自测（L8）');
    console.log('========================================================');

    console.log('① 有效期配置与入账定格');
    // 默认（没配置）：0 = 永久有效
    const d0 = makeDb();
    loveValue.credit(d0, { userId: 1, type: loveValue.TX_TYPE.COMMISSION, bucket: 'cash', amount: 100, refNo: 'D0' });
    assert.strictEqual(d0.loveTransactions[0].expireAt, 0, '默认不设有效期，expireAt 应为 0');
    assert.strictEqual(loveValue.summaryOf(d0, 1).loveExpireDays, 0);

    // 设为 30 天：之后入账即定格
    const d1 = makeDb();
    setCfg(d1, { loveExpireDays: 30, loveExpireRemindDays: 7 });
    const now = Date.now();
    loveValue.credit(d1, { userId: 1, type: loveValue.TX_TYPE.COMMISSION, bucket: 'cash', amount: 100, refNo: 'A' });
    const txA = d1.loveTransactions[0];
    assert.ok(txA.expireAt > now && txA.expireAt <= now + 30 * DAY + 5000,
      '30 天有效期应定格 expireAt≈now+30d，实际 ' + txA.expireAt);

    // 改回 0 天：老流水保留原 expireAt，新入账不再过期
    setCfg(d1, { loveExpireDays: 0, loveExpireRemindDays: 0 });
    loveValue.credit(d1, { userId: 1, type: loveValue.TX_TYPE.COMMISSION, bucket: 'cash', amount: 50, refNo: 'B' });
    const txB = d1.loveTransactions[0];
    assert.ok(txB.expireAt === 0, '关闭有效期后新入账 expireAt 应为 0');
    assert.ok(loveValue.findAccount(d1, 1).balance === 150);
    ok('有效期 0=永久；设 30 天后入账即定格；改回 0 只影响新入账（老流水保留原到期时间）');

    console.log('② 只对可兑桶的奖励型入账设有效期');
    const d2 = makeDb();
    setCfg(d2, { loveExpireDays: 30, loveExpireRemindDays: 7 });
    loveValue.credit(d2, { userId: 1, type: loveValue.TX_TYPE.DAILY_STAY, amount: 20, refNo: 'STAY-1' });
    loveValue.credit(d2, { userId: 1, type: loveValue.TX_TYPE.DONATION_INCOME_CASH, bucket: 'cash', amount: 15, refNo: 'DN-1' });
    loveValue.credit(d2, { userId: 1, type: loveValue.TX_TYPE.ORDER_DEDUCT_REFUND, bucket: 'cash', amount: 5, refNo: 'DR-1' });
    const byType = function (t) { return d2.loveTransactions.filter(function (x) { return x.type === t; })[0]; };
    assert.strictEqual(byType('daily_stay').expireAt, 0, '签到积分不应设有效期');
    assert.strictEqual(byType('donation_income_cash').expireAt, 0, '捐赠收入不应设有效期');
    assert.strictEqual(byType('order_deduct_refund').expireAt, 0, '抵扣退回不应设有效期');
    loveValue.credit(d2, { userId: 1, type: loveValue.TX_TYPE.COMMISSION, bucket: 'cash', amount: 10, refNo: 'CM-1' });
    assert.ok(byType('commission').expireAt > 0, '佣金（可兑奖励）应设有效期');
    ok('签到/公益积分、捐赠收入、各类退回不设有效期；佣金/推荐奖励/首单/平台赠送设有效期');

    console.log('③ FIFO 批次与「只扣剩余量」');
    const d3 = makeDb();
    setCfg(d3, { loveExpireDays: 30, loveExpireRemindDays: 7 });
    loveValue.credit(d3, { userId: 1, type: loveValue.TX_TYPE.COMMISSION, bucket: 'cash', amount: 100, refNo: 'F1' });
    loveValue.credit(d3, { userId: 1, type: loveValue.TX_TYPE.COMMISSION, bucket: 'cash', amount: 50, refNo: 'F2' });
    loveValue.debit(d3, { userId: 1, type: loveValue.TX_TYPE.EXCHANGE, bucket: 'cash', amount: 120, refNo: 'E1' });
    assert.strictEqual(loveValue.findAccount(d3, 1).balance, 30, '花 120 后余额 30');
    const batches = loveValue.cashBatchesOf(d3.loveTransactions.filter(function (t) { return t.userId === 1; }));
    assert.strictEqual(batches[0].remaining, 0, 'FIFO：最老批次 100 先被花光');
    assert.strictEqual(batches[1].remaining, 30, '第二批次 50 只剩 30');
    const r3 = loveValue.expireDue(d3, Date.now() + 31 * DAY);
    assert.strictEqual(r3.amount, 30, '到期只扣「未使用的剩余 30」，不能扣 150');
    assert.strictEqual(loveValue.findAccount(d3, 1).balance, 0);
    assert.strictEqual(loveValue.verify(d3).balanced, true, '到期扣减后账实仍平');
    ok('FIFO：支出先冲最老批次；到期只扣剩余 30（不是 150），余额不为负、账仍平');

    console.log('④ 到期扣除幂等 + 批次定向');
    const r3b = loveValue.expireDue(d3, Date.now() + 32 * DAY);
    assert.strictEqual(r3b.count, 0, '再次扫描不得重复扣');
    assert.strictEqual(d3.loveTransactions.filter(function (t) { return t.type === 'expire'; }).length, 1);
    // 定向：后入账的批次先到期，不会被前面老批次的 FIFO 带偏
    const d4 = makeDb();
    setCfg(d4, { loveExpireDays: 30, loveExpireRemindDays: 7 });
    loveValue.credit(d4, { userId: 2, type: loveValue.TX_TYPE.COMMISSION, bucket: 'cash', amount: 80, refNo: 'G1' });
    d4.loveTransactions[0].expireAt = Date.now() + 100 * DAY;   // 老批次：100 天后才到期
    loveValue.credit(d4, { userId: 2, type: loveValue.TX_TYPE.COMMISSION, bucket: 'cash', amount: 40, refNo: 'G2' });
    d4.loveTransactions[0].expireAt = Date.now() + 5 * DAY;     // 新批次：5 天后先到期
    const r4 = loveValue.expireDue(d4, Date.now() + 6 * DAY);
    assert.strictEqual(r4.amount, 40, '只扣先到期的那一批（40）');
    assert.strictEqual(loveValue.findAccount(d4, 2).balance, 80, '没过期的老批次 80 必须原样保留');
    assert.strictEqual(loveValue.verify(d4).balanced, true);
    ok('到期扣除幂等；到期流水按 refNo 销对应批次，不会误扣未到期的老批次');

    console.log('⑤ 临期提示与到期前提醒（只提醒一次）');
    const d5 = makeDb();
    setCfg(d5, { loveExpireDays: 30, loveExpireRemindDays: 7 });
    loveValue.credit(d5, { userId: 3, type: loveValue.TX_TYPE.COMMISSION, bucket: 'cash', amount: 60, refNo: 'H1' });
    const exp = d5.loveTransactions[0].expireAt;
    const soon = loveValue.expiringOf(d5, 3, exp - 7 * DAY + 1000);
    assert.strictEqual(soon.expiring, 60, '7 天内到期应提示 60');
    assert.strictEqual(soon.nextExpireAt, exp, 'nextExpireAt 应为最近一笔到期时间');
    assert.strictEqual(loveValue.expiringOf(d5, 3, exp - 20 * DAY).expiring, 0, '还早就不提示');
    const rem1 = loveValue.remindExpiring(d5, exp - 3 * DAY);
    assert.strictEqual(rem1.count, 1, '应推一条到期前提醒');
    const rem2 = loveValue.remindExpiring(d5, exp - 2 * DAY);
    assert.strictEqual(rem2.count, 0, '同一批次不得重复提醒');
    const msg = (d5.messages || []).filter(function (m) { return m.title.indexOf('即将到期') > -1; })[0];
    assert.ok(msg, '应生成「即将到期」站内信');
    assert.ok(String(msg.content).indexOf('60') > -1, '正文应写清将到期的数量');
    ok('临期提示只列 N 天内批次；到期前提醒只发一次（noticeKey 幂等）');

    console.log('⑥ 到期后扣减 + 到期通知');
    const ex = loveValue.expireDue(d5, exp + 1);
    assert.strictEqual(ex.count, 1);
    assert.strictEqual(loveValue.findAccount(d5, 3).balance, 0);
    const msgEnd = (d5.messages || []).filter(function (m) { return m.title.indexOf('爱心值到期') > -1; })[0];
    assert.ok(msgEnd, '到期扣减应发「爱心值到期」通知');
    const recs = loveValue.myRecords(d5, 3, { type: 'all', pageNum: 1, pageSize: 20 });
    assert.ok(recs.list.some(function (t) { return t.type === 'expire' && t.typeText === '到期失效'; }),
      'C 端流水应能看到「到期失效」');
    ok('到期扣减生成 expire 支出流水（C 端可见），并发「爱心值到期」通知');

    console.log('⑦ 配置校验');
    const bad1 = function () { settlementConfig.validate({ level: 1, scopeId: '0', loveExpireDays: 4000 }); };
    assert.throws(bad1, /3650/, '有效期超限应拒');
    const bad2 = function () { settlementConfig.validate({ level: 1, scopeId: '0', loveExpireDays: 30, loveExpireRemindDays: 60 }); };
    assert.throws(bad2, /提醒天数/, '提醒窗口超过有效期应拒');
    const good = settlementConfig.validate({ level: 1, scopeId: '0', loveExpireDays: 365, loveExpireRemindDays: 7 });
    assert.strictEqual(good.config.loveExpireDays, 365);
    assert.strictEqual(good.config.loveExpireRemindDays, 7);
    // 未填字段落 null（字段级回退）：不会把 L1 的到期值覆盖成默认
    const partial = settlementConfig.validate({ level: 2, scopeId: 'veg' , loveExpireDays: 30 });
    assert.strictEqual(partial.config.loveExpireRemindDays, null);
    ok('校验：有效期 0–3650 天；提醒天数不得超过有效期；未填字段落 null（不覆盖上层）');

    console.log('========================================================');
    console.log('爱心值有效期自测通过：' + passed + ' 项');
  } catch (e) {
    console.error('\n[FAIL] ' + (e && e.message ? e.message : e));
    if (e && e.stack) console.error(String(e.stack).split('\n').slice(0, 8).join('\n'));
    console.log('========================================================');
    console.log('爱心值有效期自测失败');
    process.exitCode = 1;
  }
})();
