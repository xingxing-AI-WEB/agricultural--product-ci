const assert = require('assert');
const charity = require('../src/charityProject');
const loveValue = require('../src/loveValue');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

const d = {
  users: [{ userId: 1, nickname: '测试用户' }],
  farmers: [{ farmerId: 10, name: '测试农户', certStatus: 1 }],
  charityProjects: [
    { projectId: 1, title: '项目一', goalFen: 10000, status: 1, sort: 2, recommended: false, outcomes: [], updates: [] },
    { projectId: 2, title: '推荐项目', goalFen: 20000, status: 1, sort: 5, recommended: true, outcomes: [], updates: [] },
  ],
  donations: [
    { donationNo: 'OLD-1', userId: 9, amountFen: 1000, targetProjectId: 0, targetFarmerId: 0 },
    { donationNo: 'P2-1', userId: 9, amountFen: 2000, targetProjectId: 2, targetFarmerId: 0 },
  ],
  loveAccounts: [],
  loveTransactions: [],
  loveExchanges: [],
  certificates: [],
  messages: [],
  seq: { loveTx: 0, donation: 0 },
};

console.log('公益项目与捐赠专项');
console.log('========================================================');

assert.strictEqual(charity.recommendedOf(d).projectId, 2);
assert.strictEqual(charity.detailOf(d, 1).raisedFen, 1000, '历史公共池归入项目 1');
assert.strictEqual(charity.detailOf(d, 2).raisedFen, 2000, '项目金额按 targetProjectId 汇总');
ok('推荐项目、多项目列表和历史公共池兼容正确');

loveValue.credit(d, { userId: 1, type: 'commission', amount: 100, bucket: 'cash', refNo: 'SMOKE-CASH' });
loveValue.credit(d, { userId: 1, type: 'daily_stay', amount: 20, bucket: 'gift', refNo: 'SMOKE-GIFT' });
const donated = loveValue.donateApply(d, 1, { amount: 10, targetProjectId: 2, agreementAccepted: true });
assert.strictEqual(donated.targetProjectId, 2);
assert.strictEqual(donationsLast(d).targetProjectId, 2);
/*
 * P1（2026-11-30 R2）更新：项目捐赠拆桶顺序改为 公益积分→暖心值→公益余额，
 * 旧限制「项目捐赠不得使用签到积分（暖心值）」已按计划删除 —— 该用户无公益积分，
 * 10 个整笔落在暖心值桶，全额入公益池（商家份额 0）。
 */
assert.strictEqual(donationsLast(d).giftLove, 10, '项目捐赠优先扣暖心值（R2 顺序）');
assert.strictEqual(donationsLast(d).welfareLove, 0);
assert.strictEqual(donationsLast(d).cashLove, 0);
assert.strictEqual(donationsLast(d).platformFen, 100, '暖心值→项目 100% 公益池：10 个 = 100 分');
assert.strictEqual(donationsLast(d).merchantFen, 0, '暖心值→项目 商家份额 0（R3）');
ok('项目捐赠按 R2 顺序优先扣暖心值，并写入 targetProjectId（全额公益池）');

let mixed = null;
try {
  loveValue.donateApply(d, 1, { amount: 10, targetProjectId: 2, targetFarmerId: 10, agreementAccepted: true });
} catch (e) {
  mixed = e;
}
assert.strictEqual(mixed && mixed.code, 40084);
ok('同一笔捐赠不能同时指定农户和项目');

let insufficient = null;
try {
  loveValue.donateApply(d, 1, { amount: 120, targetProjectId: 2, agreementAccepted: true });
} catch (e) {
  insufficient = e;
}
// 前两笔后剩 暖心值 10 + 公益余额 100 = 110：捐 120 个不足 → 40072 新文案（R2 三桶合计口径）
assert.strictEqual(insufficient && insufficient.code, 40072);
assert.ok(String(insufficient && insufficient.message).indexOf('还差 10 个') > -1,
  '40072 文案应含「还差 10 个」（暖心值 10 / 公益余额 100，合计 110，需 120）');
ok('项目捐赠按三桶合计校验（暖心值可补足），不足 40072 并给差额引导');

console.log('========================================================');
console.log('全部通过 ✅  共 ' + passed + ' 项断言');

function donationsLast(db) {
  return db.donations[0];
}
