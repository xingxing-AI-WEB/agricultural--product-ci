const assert = require('assert');
const money = require('../utils/money');

const cases = [
  [99900, '999'],
  [100000, '1千'],
  [123400, '1.23千'],
  [999999, '1万'],
  [2000000, '2万'],
  [1234500, '1.23万'],
  [-150000, '-1.5千'],
];

cases.forEach(function (item) {
  assert.strictEqual(money.fen2compact(item[0]), item[1], item[0] + ' 分单位展示错误');
});

console.log('[PASS] 小程序金额动态单位 ' + cases.length + ' 项');
