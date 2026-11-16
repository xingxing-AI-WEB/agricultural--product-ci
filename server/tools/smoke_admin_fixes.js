/**
 * 运营端修复项单元回归：违禁词 / 价格 / 库存 / 审计脱敏 / 地址清洗。
 * 用法：node tools/smoke_admin_fixes.js
 */

const assert = require('assert');
const goodsValidation = require('../src/goodsValidation');
const adminRules = require('../src/adminRules');
const addressText = require('../src/addressText');
const goodsSku = require('../src/goodsSku');

function throws(fn, includes, label) {
  let error = null;
  try { fn(); } catch (e) { error = e; }
  assert.ok(error, label + ' 应抛错');
  if (includes) assert.ok(String(error.message).indexOf(includes) > -1,
    label + ' 错误文案应包含「' + includes + '」，实际：' + error.message);
}

/* ---------------- BUG-005 名称长度 ---------------- */
assert.strictEqual(goodsValidation.assertName('高山有机番茄 3斤装'), '高山有机番茄 3斤装');
throws(() => goodsValidation.assertName('一'.repeat(31)), '最多 30 个字', '名称 31 字');

/* ---------------- BUG-010 违禁词 ---------------- */
throws(() => goodsValidation.assertName('最顶级第一包治百病'), '违禁词', '违禁词组合');
assert.deepStrictEqual(goodsValidation.findBannedWords('最新鲜的山货'), [], '最新鲜不应误伤');
assert.ok(goodsValidation.findBannedWords('加微信 xxx 详聊').length > 0, '导流词应命中');
throws(() => goodsValidation.assertText('包治百病', '商品简介', 500), '违禁词', '简介违禁词');

/* ---------------- BUG-011 售价 ---------------- */
assert.strictEqual(goodsValidation.assertPriceFen(1), 1);
throws(() => goodsValidation.assertPriceFen(9.999), '两位小数', '售价三位小数');
throws(() => goodsValidation.assertPriceFen(100000000), '不能超过', '售价超上限');
throws(() => goodsValidation.assertPriceFen(0), '大于 0', '售价为 0');
throws(() => goodsValidation.assertPriceFen('abc'), '请填写商品价格', '售价非数字');

/* ---------------- BUG-012 库存 ---------------- */
assert.strictEqual(goodsValidation.assertStock(0), 0);
assert.strictEqual(goodsValidation.assertStock(12), 12);
throws(() => goodsValidation.assertStock(1.5), '必须为整数', '库存小数');
throws(() => goodsValidation.assertStock(-1), '不能为负数', '库存负数');
throws(() => goodsValidation.assertStock(''), '请输入库存', '库存为空');
throws(() => goodsValidation.assertStock(1000000), '不能超过', '库存超上限');

/* ---------------- BUG-003 审计脱敏 ---------------- */
assert.strictEqual(adminRules.maskSensitiveText('梁云涛 / 19331275663'), '梁云涛 / 193****5663');
assert.strictEqual(adminRules.maskSensitiveText('订单 20261016290980'), '订单 20261016290980',
  '14 位订单号不能被误伤');
assert.strictEqual(adminRules.maskSensitiveText('身份证 110101199001011234'), '身份证 110********1234');
assert.strictEqual(adminRules.maskSensitiveText('卡号 6222020202020202020'), '卡号 6222****2020');
const masked = adminRules.sanitizeSensitive({
  receiverName: '梁云涛', receiverPhone: '19331275663', orderNo: '20261016290980',
});
assert.strictEqual(masked.receiverPhone, '193****5663');
assert.notStrictEqual(masked.receiverName, '梁云涛');
assert.strictEqual(masked.orderNo, '20261016290980');

/* ---------------- BUG-007 地址清洗 ---------------- */
assert.strictEqual(
  addressText.cleanAddress('河南省周口市鹿邑县河南省周口市鹿邑县王庄村承包地（详细发货地址待人工核验）',
    ['河南省', '周口市', '鹿邑县']),
  '王庄村承包地'
);
assert.strictEqual(
  addressText.cleanAddress('河北省保定市竞秀区河北省 保定市 竞秀区', ['河北省', '保定市', '竞秀区']),
  ''
);
assert.ok(addressText.isInvalidAddress('cs测试cscs'), '测试串应判无效');
assert.ok(addressText.isInvalidAddress('11111'), '纯数字串应判无效');
assert.ok(!addressText.isInvalidAddress('王庄村承包地'), '正常地址应通过');

/* ---------------- BUG-010 warn 级别：提示但不阻断 ---------------- */
const warnDb = { bannedWords: [{ id: 1, word: '试用装', category: '其他违规', level: 'warn', enabled: 1 }] };
assert.strictEqual(goodsValidation.assertName('试用装番茄', warnDb), '试用装番茄', 'warn 词不应阻断保存');
assert.deepStrictEqual(goodsValidation.findBannedHits(warnDb, '试用装番茄').map((h) => h.level), ['warn']);
const blockDb = { bannedWords: [{ id: 1, word: '试用装', category: '其他违规', level: 'block', enabled: 1 }] };
throws(() => goodsValidation.assertName('试用装番茄', blockDb), '违禁词', 'block 词应阻断');

/* ---------------- BUG-006 逐 SKU 独立定价 ---------------- */
const skuGoods = { goodsId: 999, price: 0, stock: 0, skus: [] };
goodsSku.rebuild(skuGoods, ['3斤装', '5斤装'], 1000, 15, [
  { spec: '3斤装', priceFen: 1000, stock: 10 },
  { spec: '5斤装', priceFen: 2000, stock: 5 },
], []);
assert.deepStrictEqual(skuGoods.skus.map((s) => s.price), [1000, 2000], '两个 SKU 应保留各自价格');
assert.strictEqual(skuGoods.price, 1000, '商品售价应取最低 SKU 价');
assert.strictEqual(skuGoods.stock, 15, '商品库存应取 SKU 合计');
assert.deepStrictEqual(skuGoods.skus.map((s) => s.stock), [10, 5], '两个 SKU 应保留各自库存');
throws(() => goodsValidation.assertSkuRows([{ spec: '3斤装', priceFen: 0, stock: 1 }]), '大于 0', 'SKU 价格为 0');
throws(() => goodsValidation.assertSkuRows([{ spec: '3斤装', priceFen: 1000, stock: 1.5 }]), '整数', 'SKU 库存小数');

console.log('运营端修复项单元回归通过');
