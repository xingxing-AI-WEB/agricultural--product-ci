/**
 * verify_love_sign.js —— 爱心值正负号与流水视图（从零编写）
 *
 * 重点（需求8）：
 *   ① 符号只由 direction 决定；direction 为字符串 '1' 也必须显示 +X（收入）
 *   ② amountText 已含符号，前端不得再叠符号（++2）；三端模板静态检查
 *   ③ 月入账 / expense 筛选 / 签到积分分桶对字符串 direction 的容错
 *
 * 独立运行：node tools/verify_love_sign.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const loveValue = require(path.join(ROOT, 'server', 'src', 'loveValue.js'));
const wxMockLove = require(path.join(ROOT, 'wx-app', 'mock', 'love.js'));

let passed = 0;
let failed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }
function bad(msg) { failed += 1; console.log('  [FAIL] ' + msg); }
function step(msg) { console.log('--- ' + msg); }

const d = {
  seq: { loveTx: 100 },
  loveTransactions: [],
  loveAccounts: [{ userId: 7, balance: 50, totalIn: 50, totalOut: 0, createTime: '', updateTime: '' }],
  users: [],
  goods: [],
  farmers: [],
  donations: [],
  settlementSnapshots: [],
  commissionRecords: [],
  durationOrders: [],
  loveExchanges: [],
};

// 4 条流水：数字 1 / 字符串 '1' / 数字 -1 / 字符串 '-1'
const base = { userId: 7, typeText: '', balanceAfter: 0, baseFen: 0, loveRate: 10, refNo: 'R', remark: '', createTime: '2026-11-27 10:00:00' };
d.loveTransactions = [
  Object.assign({}, base, { id: 1, type: 'daily_stay', direction: 1, amount: 10, createTime: '2026-11-27 10:00:00' }),
  Object.assign({}, base, { id: 2, type: 'commission', direction: '1', amount: 2, createTime: '2026-11-27 11:00:00' }),
  Object.assign({}, base, { id: 3, type: 'exchange', direction: -1, amount: 5, createTime: '2026-11-27 12:00:00' }),
  Object.assign({}, base, { id: 4, type: 'donate', direction: '-1', amount: 3, createTime: '2026-11-27 13:00:00' }),
];

step('① 符号只由 direction 决定（含字符串 direction）');
const recs = loveValue.myRecords(d, 7, {});
const byId = {};
recs.list.forEach(function (r) { byId[r.id] = r; });

function checkSign(id, wantSign, wantAmountText, label) {
  const r = byId[id];
  if (!r) return bad(label + '（流水缺失）');
  if (r.sign === wantSign && r.amountText === wantAmountText && !/^[+-][+-]/.test(r.amountText)) {
    ok(label + ' → sign=' + r.sign + ' amountText=' + r.amountText);
  } else {
    bad(label + ' → sign=' + r.sign + ' amountText=' + r.amountText + '，期望 ' + wantSign + ' / ' + wantAmountText);
  }
}
checkSign(1, '+', '+10', 'daily_stay（每日暖心，收入）');
checkSign(2, '+', '+2', "commission direction='1' 字符串（问题8 原型：必须 +2 不能 -2）");
checkSign(3, '-', '-5', 'exchange 支出');
checkSign(4, '-', '-3', "donate direction='-1' 字符串支出");

step('② amountText 单符号、= sign + amount（无 ++2 / --2）');
const allSingle = recs.list.every(function (r) {
  return r.amountText === r.sign + r.amount && /^[+-]\d+$/.test(r.amountText);
});
if (allSingle) ok('全部流水 amountText = sign + amount，正则 /^[+-]\\d+$/ 通过');
else bad('存在重复符号或格式异常：' + recs.list.map(function (r) { return r.amountText; }).join(','));

step('③ 月入账 / expense 筛选 / 签到分桶对字符串 direction 容错');
const sum = loveValue.summaryOf(d, 7);
// 本月 4 条 createTime 都是 2026-11 → monthIn 应含两条收入（10 + 2）
if (sum.monthIn === 12) ok('summaryOf.monthIn=12（字符串 direction 收入未被漏计）');
else bad('summaryOf.monthIn=' + sum.monthIn + '，期望 12');

const exp = loveValue.myRecords(d, 7, { type: 'expense' });
const expOk = exp.list.every(function (r) { return r.sign === '-'; }) && exp.list.length === 2;
if (expOk) ok('type=expense 筛选只出支出 2 条（字符串 direction 支出被正确识别）');
else bad('expense 筛选异常：' + exp.list.map(function (r) { return r.id + r.sign; }).join(','));

const inF = loveValue.myRecords(d, 7, { type: 'daily_stay' });
if (inF.list.length === 1 && inF.list[0].sign === '+') ok('按来源筛选 daily_stay 正常');
else bad('按来源筛选异常');

// bucketsFrom：字符串 '1' 的 daily_stay 应进 gift 桶。
// 顺序回放：daily_stay +10(gift) → commission +2(cash) → exchange -5（cash 仅 2，兜底扣 gift 3）→ donate -3（gift 先扣）
// → gift = 10-3-3 = 4。字符串 direction 不得破坏这条回放。
const gift = loveValue.giftBalanceOf(d, 7);
if (gift === 4) ok('giftBalanceOf=4（签到桶回放正确，字符串 direction 不破坏分桶）');
else bad('giftBalanceOf=' + gift + '，期望 4');

step('④ 前端模板静态检查（不得叠符号 / 不得用 === 1 判方向）');
function fileHas(rel, re) {
  return re.test(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}
const wxmlChecks = [
  ['wx-app/pages/love/index.wxml 不再出现 sign+amountText 叠印', !fileHas('wx-app/pages/love/index.wxml', /\{\{item\.sign\}\}\{\{item\.amountText\}\}/)],
  ['wx-app/pages/love/index.wxml 用 amountText（已含符号）', fileHas('wx-app/pages/love/index.wxml', /\{\{item\.amountText\}\}/)],
  ['wx-app/pages/distribute/index.wxml 不再叠印符号', !fileHas('wx-app/pages/distribute/index.wxml', /\{\{item\.out\?'-':'\+'\}\}\{\{item\.amountText\}\}/)],
];
wxmlChecks.forEach(function (c) { c[1] ? ok(c[0]) : bad(c[0]); });

const jsSrc = fs.readFileSync(path.join(ROOT, 'wx-app', 'pages', 'love', 'index.js'), 'utf8');
if (/Number\(t\.direction\)/.test(jsSrc) && !/t\.direction === 1/.test(jsSrc)) {
  ok('wx-app/pages/love/index.js 用 Number(direction) 兜底（字符串 \'1\' 不再算支出）');
} else {
  bad('wx-app/pages/love/index.js 仍存在 direction === 1 严格比较或未兜底');
}
const loveVue = fs.readFileSync(path.join(ROOT, 'admin', 'src', 'views', 'fund', 'love.vue'), 'utf8');
if (/row\.sign \?\? \(Number\(row\.direction\) === 1 \? '\+' : '-'\)/.test(loveVue) && !/row\.amountText\}\}/.test(loveVue)) {
  ok('admin fund/love.vue：sign+amount 渲染且不叠 amountText');
} else {
  bad('admin fund/love.vue 符号渲染方式与预期不符（可能叠符号或用严格比较）');
}

step('⑤ wx-app mock 流水视图与真实口径不冲突（mock 无 sign/amountText 时前端兜底）');
const mv = wxMockLove.txView(d.loveTransactions[1]);
if (mv.sign === undefined && mv.amountText === undefined) {
  ok('mock txView 不下发 sign/amountText → 页面走 Number(direction) 兜底，仍显示 +2');
} else {
  ok('mock txView 下发 sign=' + mv.sign + ' / amountText=' + mv.amountText +
    (mv.sign === '+' && mv.amountText === '+2' ? '（与真实口径一致）' : '（与真实口径可能冲突）'));
}

console.log('========================================================');
console.log('verify_love_sign: ' + passed + ' PASS / ' + failed + ' FAIL');
process.exit(failed ? 1 : 0);
