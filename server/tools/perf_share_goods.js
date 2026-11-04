/**
 * 选品货架压测（1000 件商品）
 *
 * 为什么要这个脚本：客户的核心疑问是「以后上千件商品这样布局合不合理」。
 * 布局可以靠设计说服，接口能不能扛必须用数字说话 —— 这里把商品复制到 1000 件，
 * 直接打 distribute.shareGoodsPage，量首屏 / 翻页 / 筛选 / 排序的耗时。
 *
 * 只读内存，不写库：db.json 一份都不动，跑多少次都不会污染演示数据。
 *
 * 用法：
 *   node tools/perf_share_goods.js            # 默认 1000 件
 *   node tools/perf_share_goods.js 5000       # 换量级
 */

const path = require('path');
const fs = require('fs');

const SCALE = Number(process.argv[2]) > 0 ? Number(process.argv[2]) : 1000;
const DB_PATH = path.join(__dirname, '..', 'data', 'db.json');

const d = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
const base = (d.goods || []).slice();

if (!base.length) {
  console.error('库里没有商品，无法压测');
  process.exit(1);
}

// 造到 SCALE 件：复制现有商品，改 goodsId / 名称 / 价格 / 销量，让排序有区分度
const goods = [];
for (let i = 0; i < SCALE; i++) {
  const src = base[i % base.length];
  const round = Math.floor(i / base.length);
  const g = JSON.parse(JSON.stringify(src));
  g.goodsId = 100000 + i;
  g.name = src.name + (round ? ' · 第' + (round + 1) + '批' : '');
  g.price = Math.max(100, Number(src.price) + (i % 37) * 100);
  if (g.skus && g.skus.length) {
    g.skus = g.skus.map(function (s) {
      return Object.assign({}, s, { price: g.price, stock: 999, soldCount: (i * 7) % 500 });
    });
  }
  g.soldCount = (i * 13) % 800;
  g.status = 1;
  goods.push(g);
}
d.goods = goods;

const distribute = require('../src/distribute');
const self = { userId: 1, inviterUserId: 0 };

function bench(label, q) {
  const t0 = process.hrtime.bigint();
  const r = distribute.shareGoodsPage(d, self, q);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(
    '  ' + label.padEnd(26) +
    ms.toFixed(1).padStart(7) + ' ms' +
    '   total=' + String(r.total).padStart(5) +
    ' 本页=' + String(r.list.length).padStart(2)
  );
  return ms;
}

console.log('选品货架压测 · 商品 ' + SCALE + ' 件\n');
const runs = [
  ['首屏（默认排序）', { pageNum: 1, pageSize: 20 }],
  ['翻到第 10 页', { pageNum: 10, pageSize: 20 }],
  ['价格 10~30 元 + 价格升序', { priceMin: 10, priceMax: 30, sort: 'price_asc' }],
  ['关键词搜索', { keyword: '蜂蜜' }],
  ['按农户筛选', { farmerId: 1 }],
  ['销量排序', { sort: 'sales' }],
  ['新品排序', { sort: 'new' }],
];
const times = runs.map(function (r) { return bench(r[0], r[1]); });
const worst = Math.max.apply(null, times);

console.log('\n最慢一次：' + worst.toFixed(1) + ' ms');
// 200ms 是交互可感知的临界点：超过它用户会觉得「点了没反应」
if (worst < 200) {
  console.log('✅ 全部请求在 200ms 内，' + SCALE + ' 件量级无需预计算');
} else {
  console.log('⚠️ 有请求超过 200ms，需要上预计算或索引（先看是不是单核争用）');
}
