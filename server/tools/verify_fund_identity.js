/**
 * verify_fund_identity.js —— 资金口径恒等式与三端同源（从零编写）
 *
 * 重点（需求5）：
 *   ① incomeTotalFen ≡ settledFen + pendingFen（farmerFund 与 rules.farmerIncomeSummary 两套视图）
 *   ② 平台汇总 ≡ Σ 各农户；不读 farmers[].incomeTotal 静态字段（用「假静态值」行为学证明）
 *   ③ 三端同源：admin 行（_shared.farmerRow）/ C 端（farmerBrief、farmerDetail）/ 排行榜（farmerTop）
 *      的「累计带动增收」都必须等于同一台账值
 *
 * 独立运行：node tools/verify_fund_identity.js
 */
const assert = require('assert');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const farmerFund = require(path.join(SRC, 'farmerFund.js'));
const rules = require(path.join(SRC, 'rules.js'));
const adminRules = require(path.join(SRC, 'adminRules.js'));
const shared = require(path.join(SRC, 'routes', 'admin', '_shared.js'));

let passed = 0;
let failed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }
function bad(msg) { failed += 1; console.log('  [FAIL] ' + msg); }
function step(msg) { console.log('--- ' + msg); }

// 合成数据：静态 incomeTotal 故意写成天文数字 —— 谁读它谁穿帮
const d = {
  seq: {},
  farmers: [
    { farmerId: 1, name: '甲', certStatus: 1, regionFull: '湖南湘西·十八洞村', incomeTotal: 999999999 },
    { farmerId: 2, name: '乙', certStatus: 1, regionFull: '江西赣州·潭头村', incomeTotal: 888888888 },
    { farmerId: 3, name: '丙', certStatus: 0, regionFull: '陕西延安', incomeTotal: 777777777 },
  ],
  farmerIncome: [
    { farmerId: 1, orderNo: 'O1', date: '2026-11-01', incomeFen: 1000000, settleStatus: 1 },
    { farmerId: 1, orderNo: 'O2', date: '2026-11-02', incomeFen: 250000, settleStatus: 0 },
    { farmerId: 1, orderNo: 'O3', date: '2026-11-03', incomeFen: 700000, settleStatus: 0 },
    // 老数据 settleStatus 存成字符串
    { farmerId: 2, orderNo: 'O4', date: '2026-10-30', incomeFen: 400000, settleStatus: '1' },
    { farmerId: 2, orderNo: 'O5', date: '2026-11-01', incomeFen: 600000, settleStatus: '0' },
    { farmerId: 3, orderNo: 'O6', date: '2026-11-02', incomeFen: 900000, settleStatus: 0 },
    // 历史迁移的非 0 值：应算已结算
    { farmerId: 3, orderNo: 'O7', date: '2026-09-01', incomeFen: 100000, settleStatus: 2 },
  ],
  farmerMaterials: [],
  goods: [],
  users: [],
  donations: [],
};

step('① 恒等式：incomeTotalFen ≡ settledFen + pendingFen');
[1, 2, 3, 0].forEach(function (fid) {
  const ov = farmerFund.overview(d, fid);
  const sum = ov.settledFen + ov.pendingFen;
  if (sum === ov.incomeTotalFen) {
    ok('farmerFund.overview(' + (fid || '全平台') + ')：' + ov.incomeTotalFen + ' = ' + ov.settledFen + ' + ' + ov.pendingFen + '（单 ' + ov.orderCount + '）');
  } else {
    bad('overview(' + fid + ') 不平：' + ov.incomeTotalFen + ' ≠ ' + ov.settledFen + '+' + ov.pendingFen);
  }
});

step('② 平台汇总 ≡ Σ 各农户 overview；pendingItems 对得上 pendingFen');
const perFarmerSum = [1, 2, 3].reduce(function (s, fid) { return s + farmerFund.overview(d, fid).incomeTotalFen; }, 0);
const ps = farmerFund.platformSummary(d);
if (ps.incomeTotalFen === perFarmerSum && ps.incomeTotalFen === farmerFund.overview(d, 0).incomeTotalFen) {
  ok('platformSummary.incomeTotalFen = Σ 农户 = overview(0) = ' + ps.incomeTotalFen);
} else {
  bad('平台汇总穿帮：' + ps.incomeTotalFen + ' vs Σ=' + perFarmerSum);
}
[1, 2, 3].forEach(function (fid) {
  const items = farmerFund.pendingItems(d, fid);
  const s = items.reduce(function (a, x) { return a + x.incomeFen; }, 0);
  const ov = farmerFund.overview(d, fid);
  if (s === ov.pendingFen && items.every(function (x) { return x.settleStatus === 0; })) {
    ok('pendingItems(farmer ' + fid + ') 合计 ' + s + ' = pendingFen，且仅含待结算行');
  } else {
    bad('pendingItems(farmer ' + fid + ') 合计 ' + s + ' ≠ pendingFen ' + ov.pendingFen);
  }
});

step('③ rules.farmerIncomeSummary 恒等式（C 端口径）');
[1, 2].forEach(function (fid) {
  const s = rules.farmerIncomeSummary(d, fid);
  if (s.incomeTotalFen === s.settledFen + s.pendingSettleFen) {
    ok('farmerIncomeSummary(' + fid + ')：' + s.incomeTotalFen + ' = ' + s.settledFen + ' + ' + s.pendingSettleFen);
  } else {
    bad('farmerIncomeSummary(' + fid + ') 不平');
  }
});

step('④ 三端同源 + 不读静态 incomeTotal（假值 999999999 等）');
const ov1 = farmerFund.overview(d, 1).incomeTotalFen;
const checks = [
  ['admin 行 _shared.farmerRow', shared.farmerRow(d, d.farmers[0]).incomeFen],
  ['C 端 farmerBrief', rules.farmerBrief(d, d.farmers[0]).incomeTotal],
  ['C 端 farmerDetail', rules.farmerDetail(d, d.farmers[0]).incomeTotal],
];
checks.forEach(function (c) {
  if (c[1] === ov1) ok(c[0] + ' = 台账值 ' + ov1 + '（未读静态 999999999）');
  else bad(c[0] + ' = ' + c[1] + '，期望台账值 ' + ov1);
});

// 排行榜：farmerTop 只排已认证农户（certStatus===1），金额必须与台账一致（万元）
const top = adminRules.farmerTop(d, 3);
const topVals = top.map(function (x) { return x.value; });
const ledgerVals = [1, 2].map(function (fid) { // farmer3 未认证，不进榜
  return Math.round(farmerFund.overview(d, fid).incomeTotalFen / 100 / 10000 * 100) / 100;
}).sort(function (a, b) { return a - b; });
if (JSON.stringify(topVals) === JSON.stringify(ledgerVals) && topVals.indexOf(1.95) > -1) {
  ok('farmerTop 按台账排序取值（升序）：[' + topVals.join(', ') + ']（静态假值未混入，未认证不进榜）');
} else {
  bad('farmerTop 取值 ' + JSON.stringify(topVals) + ' ≠ 台账 ' + JSON.stringify(ledgerVals));
}

// 平台 stat（C 端首页）
const stat = rules.platformStat(d);
if (stat.incomeTotal === ps.incomeTotalFen && stat.incomeTotal < 10000000) {
  ok('platformStat.incomeTotal = 台账 ' + stat.incomeTotal + '（静态假值未混入）');
} else {
  bad('platformStat.incomeTotal 异常：' + stat.incomeTotal);
}

step('⑤ 字符串 settleStatus 归类（老数据）');
const ov = farmerFund.overview(d, 2);
if (ov.incomeTotalFen === 1000000 && ov.settledFen === 400000 && ov.pendingFen === 600000) {
  ok('farmerFund：farmer 2（含字符串 settleStatus）total=1000000 / settled=400000 / pending=600000');
} else {
  bad('farmerFund farmer 2 拆分错误：' + JSON.stringify(ov));
}
// C 端 rules.farmerIncomeSummary 的待结算口径必须与 farmerFund 一致（同一笔钱不能两个数）
const s2 = rules.farmerIncomeSummary(d, 2);
if (s2.pendingSettleFen === ov.pendingFen && s2.settledFen === ov.settledFen) {
  ok('C 端 farmerIncomeSummary 与 farmerFund 待结算拆分一致（' + s2.pendingSettleFen + '/' + s2.settledFen + '）');
} else {
  bad('口径分叉：C 端 farmerIncomeSummary 待结算=' + s2.pendingSettleFen + ' 已结算=' + s2.settledFen +
    '，而 farmerFund 待结算=' + ov.pendingFen + ' 已结算=' + ov.settledFen +
    '（rules.js:354 用 settleStatus === 0 严格比较，字符串 \'0\' 被算成已结算）');
}
// farmerIncomeRow 的结算文案同理（settleStatus === 1 严格比较）
const rowStr = rules.farmerIncomeRow({ settleStatus: '1', incomeFen: 1, date: '' });
const rowNum = rules.farmerIncomeRow({ settleStatus: 1, incomeFen: 1, date: '' });
if (rowStr.settleText === rowNum.settleText) {
  ok('farmerIncomeRow：字符串 settleStatus=1 与数字 1 文案一致（' + rowStr.settleText + '）');
} else {
  bad("farmerIncomeRow 文案分叉：settleStatus '1' → 「" + rowStr.settleText + '」，1 → 「' + rowNum.settleText +
    '」（rules.js:326 严格 === 比较，老数据会显示错文案）');
}

console.log('========================================================');
console.log('verify_fund_identity: ' + passed + ' PASS / ' + failed + ' FAIL');
process.exit(failed ? 1 : 0);
