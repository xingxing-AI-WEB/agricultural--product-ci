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

console.log('========================================================');
console.log('全部通过 ✅  共 ' + passed + ' 项断言');
