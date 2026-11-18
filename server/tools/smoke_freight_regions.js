const assert = require('assert');
const freight = require('../src/freightTemplates');
const fulfill = require('../src/fulfill');

const admin = { adminId: 1, name: '测试运营' };
const d = {
  freightTemplates: [],
  shops: [{
    shopId: 1, name: '测试店铺', status: 1, deliveryEnabled: 1,
    deliveryFeeFen: 300, freeDeliveryFen: 4900, minOrderFen: 0,
  }],
  goods: [{ goodsId: 1, name: '测试商品', shopId: 1, weightG: 600, fulfillTypes: ['delivery'] }],
};

d.auditLogs = [];
d.seq = { auditLog: 0 };

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

console.log('区域重量运费专项');
console.log('========================================================');

const saved = freight.save(d, admin, {
  name: '全国区域模板',
  baseFeeFen: 300,
  freeThresholdFen: 4900,
  minOrderFen: 0,
  packagingWeightG: 200,
  remoteProvinces: '新疆,西藏',
  remoteSurchargeFen: 0,
  regionRules: [
    {
      id: 'default', name: '普通地区', provinces: [], default: true,
      firstWeightG: 1000, firstFeeFen: 300, extraWeightUnitG: 1000, extraFeeFen: 200,
      freeThresholdFen: 4900,
    },
    {
      id: 'remote', name: '偏远地区', provinces: ['新疆', '西藏'],
      firstWeightG: 1000, firstFeeFen: 1200, extraWeightUnitG: 1000, extraFeeFen: 500,
      freeThresholdFen: 0,
    },
    {
      id: 'blocked', name: '停发地区', provinces: ['港澳台'],
      firstWeightG: 1000, firstFeeFen: 0, extraWeightUnitG: 1000, extraFeeFen: 0,
      freeThresholdFen: 0, disabled: true,
    },
  ],
});
assert.strictEqual(saved.regionRules.length, 3);
d.shops[0].freightTemplateId = saved.id;
ok('运营模板保存区域分组、默认组和包装重量');

const normal = fulfill.calcDeliveryFee(d.shops[0], 2000, '湖南省', freight.ofShop(d, d.shops[0]), 900);
assert.strictEqual(normal.chargeableWeightG, 1100);
assert.strictEqual(normal.fee, 500, '首重 3 元 + 续重 2 元');
const remote = fulfill.calcDeliveryFee(d.shops[0], 5000, '新疆维吾尔自治区', freight.ofShop(d, d.shops[0]), 500);
assert.strictEqual(remote.fee, 1200, '偏远地区不包邮');
const blocked = fulfill.calcDeliveryFee(d.shops[0], 2000, '香港特别行政区', freight.ofShop(d, d.shops[0]), 500);
assert.strictEqual(blocked.disabled, true);
ok('区域匹配、首重续重、包装重量、偏远不包邮和停发区域正确');

let blockedError = null;
try {
  fulfill.checkFulfill({ d: d }, {
    shopId: 1, fulfillType: 2, goodsAmountFen: 2000, province: '香港特别行政区',
    items: [{ goodsId: 1, qty: 1 }],
  });
} catch (e) {
  blockedError = e;
}
assert.strictEqual(blockedError && blockedError.code, 40011);
ok('不可配送区域在下单服务端最终拦截');

/* 新增偏远区域：列表展示的偏远省份/附加费必须从区域规则反推，
 * 不能再出现「改了旧字段、运费没变」的假配置（2026-11-13 客户反馈）。 */
const remoteOnly = freight.save(d, admin, {
  name: '偏远专项模板',
  baseFeeFen: 300,
  freeThresholdFen: 0,
  minOrderFen: 0,
  remoteProvinces: '内蒙古',
  remoteSurchargeFen: 100,
  regionRules: [
    {
      id: 'default', name: '普通地区', provinces: [], default: true,
      firstWeightG: 1000, firstFeeFen: 300, extraWeightUnitG: 1000, extraFeeFen: 0,
      freeThresholdFen: 0,
    },
    {
      id: 'remote', name: '偏远地区', provinces: ['新疆', '西藏'],
      firstWeightG: 1000, firstFeeFen: 1300, extraWeightUnitG: 1000, extraFeeFen: 500,
      freeThresholdFen: 0,
    },
  ],
});
assert.deepStrictEqual(remoteOnly.remoteProvinces, ['新疆', '西藏'],
  '列表偏远省份应取区域规则，而不是旧的 remoteProvinces 字段');
assert.strictEqual(remoteOnly.remoteSurchargeFen, 1000,
  '列表偏远附加费应 = 偏远区域首费 − 基础运费');
ok('新增偏远区域后，列表的偏远省份/附加费与区域规则一致');

// 非默认区域漏填省份：错误必须点名是哪一行，而不是笼统的「只能有一个默认组」
let namedError = null;
try {
  freight.save(d, admin, {
    name: '错误模板', baseFeeFen: 300, freeThresholdFen: 0, minOrderFen: 0,
    regionRules: [
      {
        id: 'default', name: '普通地区', provinces: [], default: true,
        firstWeightG: 1000, firstFeeFen: 300, extraWeightUnitG: 1000, extraFeeFen: 0,
        freeThresholdFen: 0,
      },
      {
        id: 'r2', name: '漏填省份的区域', provinces: [], default: false,
        firstWeightG: 1000, firstFeeFen: 500, extraWeightUnitG: 1000, extraFeeFen: 0,
        freeThresholdFen: 0,
      },
    ],
  });
} catch (e) {
  namedError = e;
}
assert.strictEqual(namedError && namedError.code, 40080);
assert.ok(String(namedError && namedError.message).indexOf('漏填省份的区域') > -1,
  '报错要指出具体区域名：' + (namedError && namedError.message));
ok('非默认区域漏填省份 → 40080 且点名具体区域');

/* ---------------------------------------------------------------------------
 * 全场免运费开关（2026-11-18）
 *
 * 场景来源：商家把店铺运费设成 0，下单仍收 3 元。根因有两条——
 *   1) 店铺绑了运费模板时，模板的 baseFeeFen 优先，店铺字段根本不参与计算；
 *   2) 若干处用 `x || 默认值` 兜底，把合法的 0 当成「未设置」改回 300。
 * 这里把两种口径都钉住，避免以后又被 `||` 吃掉。
 * ------------------------------------------------------------------------- */

const freeShop = {
  shopId: 1, name: '测试店铺', status: 1, deliveryEnabled: 1,
  deliveryFeeFen: 300, freeDeliveryFen: 4900, minOrderFen: 0,
};
const freeTplBase = {
  id: 9, name: '免运费模板', baseFeeFen: 300, freeThresholdFen: 4900,
  minOrderFen: 0, enabled: true, freeShipping: true,
  regionRules: [
    { id: 'default', name: '普通地区', provinces: [], default: true,
      firstWeightG: 1000, firstFeeFen: 300, extraWeightUnitG: 1000, extraFeeFen: 0, freeThresholdFen: 4900 },
    { id: 'remote', name: '偏远地区', provinces: ['新疆', '西藏'], default: false,
      firstWeightG: 1000, firstFeeFen: 1100, extraWeightUnitG: 1000, extraFeeFen: 0, freeThresholdFen: 0 },
  ],
};
const freePolicy = freight.viewOf(freeTplBase);

// 开关打开：普通地区 0 元
const normalFree = fulfill.calcDeliveryFee(freeShop, 1, '湖南省', freePolicy, 0);
assert.strictEqual(normalFree.fee, 0, '免运费时普通地区应为 0 元，实际 ' + normalFree.fee);
assert.strictEqual(normalFree.reason, 'freeShipping');
ok('免运费开关：普通地区 0 元');

// 开关打开：偏远地区也 0 元（附加费不再叠加）
const remoteFree = fulfill.calcDeliveryFee(freeShop, 1, '新疆维吾尔自治区', freePolicy, 0);
assert.strictEqual(remoteFree.fee, 0, '免运费时偏远地区也应为 0 元，实际 ' + remoteFree.fee);
ok('免运费开关：偏远地区不再叠加附加费');

// 开关打开：起送门槛仍然生效（免运费 ≠ 免起送）
const withMin = freight.viewOf(Object.assign({}, freeTplBase, { minOrderFen: 2000 }));
const minBlocked = fulfill.calcDeliveryFee(freeShop, 1, '湖南省', withMin, 0);
assert.strictEqual(minBlocked.reason, 'minOrder', '起送门槛应继续拦截，实际 ' + minBlocked.reason);
const allowed = fulfill.calcDeliveryFee(freeShop, 2000, '湖南省', withMin, 0);
assert.strictEqual(allowed.fee, 0);
ok('免运费开关：起送门槛仍生效');

// 开关关闭：回到基础运费，证明可逆
const offPolicy = freight.viewOf(Object.assign({}, freeTplBase, { freeShipping: false }));
const normalCharge = fulfill.calcDeliveryFee(freeShop, 1, '湖南省', offPolicy, 0);
assert.strictEqual(normalCharge.fee, 300, '关闭免运费后应恢复 3 元，实际 ' + normalCharge.fee);
ok('免运费开关：关闭后恢复计费');

// 未挂模板的店铺把运费设 0，必须真的免运费（不能被 `|| 300` 吃掉）
const zeroShop = Object.assign({}, freeShop, { freightTemplateId: 0, deliveryFeeFen: 0, freeDeliveryFen: 0 });
const zeroFee = fulfill.calcDeliveryFee(zeroShop, 1, '湖南省', null, 0);
assert.strictEqual(zeroFee.fee, 0, '店铺运费设 0 应免运费，实际 ' + zeroFee.fee);
ok('店铺运费设 0 元有效（0 不被当成未设置）');

// 生效口径展示：免运费时列表应显示 0，而不是模板里的 3 元
const effFree = freight.effectiveOfShop({ freightTemplates: [freeTplBase] }, { shopId: 1, freightTemplateId: 9 });
assert.strictEqual(effFree.deliveryFeeFen, 0, '免运费时生效口径应为 0，实际 ' + effFree.deliveryFeeFen);
assert.strictEqual(effFree.freeShipping, true);
ok('免运费时店铺生效口径显示 0 元');

console.log('========================================================');
console.log('全部通过 ✅  共 ' + passed + ' 项断言');
