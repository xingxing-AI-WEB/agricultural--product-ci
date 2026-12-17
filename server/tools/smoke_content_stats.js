#!/usr/bin/env node
/**
 * 内容数据看板自测（S3 / C3）
 *
 * 纯函数口径测试（不连库）：
 *  1. 起播率 / 完播率 / 平均停留 / 进店率 / 下单转化率 的计算口径；
 *  2. 事件累加与维度归因（视频 / 农户 / 商品）；
 *  3. 订单 `sourceStoryVideoId` 才计入内容成交，无来源的不凑数；
 *  4. 加热档位 ROI 按「农户 × 生效时段」归因，成本为 0 时 ROI=null；
 *  5. rangeWindow 对 7d/30d/today/month 与非法输入的处理。
 */

const assert = require('assert');
const cs = require('../src/contentStats');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

function fakeStore(trackEvents) {
  return { driverName: 'json', trackEvents: trackEvents || [] };
}

function ev(event, params, ts) {
  return { event: event, params: params || {}, ts: ts === undefined ? Date.now() : ts, userId: 1 };
}

(async function run() {
  console.log('内容数据看板专项（S3/C3）');
  console.log('========================================================');

  const NOW = Date.now();
  const recent = NOW - 3600 * 1000;

  /* ① rangeWindow：四个档位 + 非法值回落 30d */
  assert.strictEqual(cs.rangeWindow('7d', NOW).key, '7d');
  assert.strictEqual(cs.rangeWindow('30d', NOW).key, '30d');
  assert.strictEqual(cs.rangeWindow('month', NOW).key, 'month');
  assert.strictEqual(cs.rangeWindow('garbage', NOW).key, '30d');
  assert.ok(cs.rangeWindow('7d', NOW).start < NOW, '起止时间应合法');
  ok('rangeWindow：7d/30d/month/非法回落');

  /* ② 事件累加 → 率的口径 */
  const bucket = cs._emptyBucket();
  cs._accumulate(bucket, ev('story_exposure', { storyVideoId: 1, farmerId: 3 }, recent));
  cs._accumulate(bucket, ev('story_exposure', { storyVideoId: 1, farmerId: 3 }, recent));
  cs._accumulate(bucket, ev('story_exposure', { storyVideoId: 1, farmerId: 3 }, recent));
  cs._accumulate(bucket, ev('story_exposure', { storyVideoId: 1, farmerId: 3 }, recent));
  cs._accumulate(bucket, ev('story_play', { storyVideoId: 1, farmerId: 3 }, recent));
  cs._accumulate(bucket, ev('story_play', { storyVideoId: 1, farmerId: 3 }, recent));
  cs._accumulate(bucket, ev('story_complete', { storyVideoId: 1, farmerId: 3 }, recent));
  cs._accumulate(bucket, ev('story_leave', { storyVideoId: 1, dwellMs: 4200 }, recent));
  cs._accumulate(bucket, ev('story_leave', { storyVideoId: 1, dwellMs: 1800 }, recent));
  cs._accumulate(bucket, ev('story_to_store', { storyVideoId: 1 }, recent));
  cs._accumulate(bucket, ev('story_share', { storyVideoId: 1 }, recent));
  const f = cs._finalize(bucket);
  assert.strictEqual(f.exposure, 4);
  assert.strictEqual(f.play, 2);
  assert.strictEqual(f.playRate, 50, '起播率 = 2/4 = 50');
  assert.strictEqual(f.complete, 1);
  assert.strictEqual(f.completeRate, 50, '完播率 = 1/2 = 50');
  assert.strictEqual(f.avgDwellSec, 3, '平均停留 = (4200+1800)/2/1000 = 3 秒');
  assert.strictEqual(f.toStore, 1);
  assert.strictEqual(f.storeRate, 50, '进店率 = 1/2');
  ok('事件累加与率：起播/完播/平均停留/进店率都正确');

  /* ③ build()：维度归因 + 下单归因 */
  const events = [
    ev('story_exposure', { storyVideoId: 10, farmerId: 3, goodsId: 100 }, recent),
    ev('story_play', { storyVideoId: 10, farmerId: 3, goodsId: 100 }, recent),
    ev('story_complete', { storyVideoId: 10, farmerId: 3, goodsId: 100 }, recent),
    ev('story_leave', { storyVideoId: 10, dwellMs: 5000 }, recent),
    ev('story_to_store', { storyVideoId: 10, farmerId: 3, goodsId: 100 }, recent),
    ev('story_exposure', { storyVideoId: 11, farmerId: 4, goodsId: 101 }, recent),
  ];
  const d = {
    trackEvents: events,
    storyVideos: [
      { storyVideoId: 10, farmerId: 3, primaryGoodsId: 100, title: '老李的菜园' },
      { storyVideoId: 11, farmerId: 4, primaryGoodsId: 101, title: '王阿姨的蔬菜' },
    ],
    farmers: [{ farmerId: 3, name: '李大哥' }, { farmerId: 4, name: '王阿姨' }],
    goods: [{ goodsId: 100, name: '高山番茄' }, { goodsId: 101, name: '青菜' }],
    orders: [
      { orderNo: 'O1', status: 3, payTime: recent, payAmount: 5000, sourceStoryVideoId: 10 },
      { orderNo: 'O2', status: 1, payTime: recent, payAmount: 3000, sourceStoryVideoId: 10 },
      // 无来源：不计入内容归因
      { orderNo: 'O3', status: 3, payTime: recent, payAmount: 9999, sourceStoryVideoId: 0 },
      // 已退款：不计入
      { orderNo: 'O4', status: 6, payTime: recent, payAmount: 7777, sourceStoryVideoId: 10 },
    ],
  };
  const built = await cs.build(d, { range: '7d', store: fakeStore(events) });
  const v10 = built.videos.filter(function (v) { return v.storyVideoId === 10; })[0];
  assert.ok(v10, '应按视频归因出 storyVideoId=10 行');
  assert.strictEqual(v10.exposure, 1);
  assert.strictEqual(v10.orderCount, 2, '只算 2 笔有效来源订单（排除退款单）');
  assert.strictEqual(v10.orderAmountFen, 8000, '成交额 = 5000 + 3000');
  assert.strictEqual(v10.title, '老李的菜园');
  const f3 = built.farmers.filter(function (x) { return x.farmerId === 3; })[0];
  assert.strictEqual(f3.name, '李大哥');
  assert.strictEqual(f3.orderCount, 2);
  const g100 = built.goods.filter(function (x) { return x.goodsId === 100; })[0];
  assert.strictEqual(g100.orderAmountFen, 8000);
  assert.strictEqual(built.summary.orderAmountFen, 8000, '汇总不重复计多商品订单');
  ok('build：视频/农户/商品三维归因，无来源单与退款单不凑数');

  /* ④ 无埋点数据时结构仍完整（页面不白屏） */
  const empty = await cs.build({ trackEvents: [], orders: [] }, { range: '7d', store: fakeStore([]) });
  assert.deepStrictEqual(empty.videos, []);
  assert.strictEqual(empty.summary.exposure, 0);
  assert.ok(empty.window.start < empty.window.end);
  ok('空数据：结构完整、汇总为 0');

  /* ⑤ 加热 ROI：按农户 × 生效时段归因，成本 0 时 ROI=null */
  const ago = Date.now() - 2 * 86400000;
  const dRoi = {
    exposures: [
      { id: 1, ad: true, orderNo: 'BH1', farmerId: 3, shopName: '李大哥', cycle: 'week',
        amountFen: 9900, loveCost: 990, status: 2, startAt: ago, endAt: ago + 7 * 86400000 },
      { id: 2, ad: true, orderNo: 'BH2', farmerId: 4, shopName: '王阿姨', cycle: 'day',
        amountFen: 0, loveCost: 0, status: 2, startAt: ago, endAt: ago + 86400000 },
      // 待支付 / 已取消：不算投放
      { id: 3, ad: true, orderNo: 'BH3', farmerId: 5, cycle: 'day', amountFen: 1990, loveCost: 199, status: 0, startAt: ago, endAt: ago + 86400000 },
    ],
    orders: [
      { orderNo: 'R1', status: 3, payTime: ago + 3600000, payAmount: 19800, items: [{ farmerId: 3 }] },
      { orderNo: 'R2', status: 6, payTime: ago + 7200000, payAmount: 9999, items: [{ farmerId: 3 }] },
    ],
  };
  const roi = cs.boostRoi(dRoi, { range: '30d', now: nowPlusDays(1) });
  const row1 = roi.filter(function (r) { return r.id === 1; })[0];
  assert.ok(row1, '应归因到生效中的加热订单');
  assert.strictEqual(row1.orderCount, 1, '仅已支付未退款订单计入');
  assert.strictEqual(row1.amountFen, 19800);
  assert.strictEqual(row1.roi, 2, 'ROI = 19800 / 9900 = 2');
  const row2 = roi.filter(function (r) { return r.id === 2; })[0];
  assert.strictEqual(row2.roi, null, '成本为 0 时 ROI 为 null（不是 Infinity）');
  assert.ok(!roi.some(function (r) { return r.id === 3; }), '待支付订单不参与 ROI');
  ok('加热 ROI：按农户×时段归因、排除退款、成本 0 返回 null');

  console.log('========================================================');
  console.log('全部通过 ✅  共 ' + passed + ' 项断言');
})().catch(function (e) {
  console.error(e);
  process.exit(1);
});

function nowPlusDays(n) { return Date.now() + n * 86400000; }
