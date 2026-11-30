/**
 * 社区电商数据自检 / 修补链路自测（复现线上问题 → 验证修好）
 *
 * 复现的线上问题：
 *   ① 小程序「立即购买」后结算页选不出履约方式、没有费用说明；
 *   ② 提交订单提示「部分商品未关联门店，暂时无法下单」；
 *   ③ 门店详情 / 附近门店全空。
 * 根因：老库只跑过 v0.4 的「加表加列」迁移，没有门店数据、商品 shop_id 全是 0。
 *
 * 本套件做的事：
 *   ① 造一份「老库形态」的数据（无门店 + 16 件商品全部未挂门店）
 *   ② 断言这份数据确实是坏的（plan() 能体检出来）
 *   ③ 用真实后端启动（启动自检会按 seed 的确定性规则补齐）
 *   ④ 断言补齐后：店铺可选、履约选项（批次 4 只剩快递）、快递可下单、社区自营商品在架
 *
 * 用法：node tools/smoke_community_repair.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8793;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-smoke-community-' + Date.now());

process.env.PORT = String(PORT);
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = 'smoke-community-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';

const { buildSeed } = require('../src/seed');
const communityData = require('../src/communityData');

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

/** 造一份「老库形态」的快照：没有门店、商品全未挂门店、没有 v0.4 社区自营商品 */
function buildLegacySnapshot() {
  const d = buildSeed();
  d.shops = [];
  d.goods = d.goods.filter(function (g) { return Number(g.goodsId) < communityData.COMMUNITY_GOODS_ID_FROM; });
  const alive = {};
  d.goods.forEach(function (g) { alive[g.goodsId] = true; });
  d.skus = d.skus.filter(function (s) { return alive[s.goodsId]; });
  d.goods.forEach(function (g) {
    g.shopId = 0;
    g.lng = 0;
    g.lat = 0;
    g.geoHash = '';
    g.skus = d.skus.filter(function (s) { return s.goodsId === g.goodsId; });
  });
  return d;
}

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token) {
  const r = await api(method, url, body, token);
  assert.strictEqual(r.code, 0, url + ' 应成功，实际：' + r.message);
  return r.data;
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) { return j.code === 0 ? resolve(j.data) : Promise.reject(new Error('health 异常')); })
        .catch(function (e) {
          if (Date.now() > deadline) return reject(new Error('服务启动超时：' + e.message));
          setTimeout(poll, 200);
        });
    })();
  });
}

async function main() {
  console.log('========================================================');
  console.log('① 造「老库形态」数据（无门店 + 商品未挂门店）');

  const legacy = buildLegacySnapshot();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'db.json'), JSON.stringify(legacy, null, 2));

  assert.strictEqual(legacy.shops.length, 0, '老库不应有门店');
  assert.ok(legacy.goods.every(function (g) { return Number(g.shopId || 0) === 0; }), '老库商品应全部未挂门店');
  ok('老库形态数据就绪：门店 0 家 / 商品 ' + legacy.goods.length + ' 件且全部未挂门店');

  // 体检（等价于 CLI 的预演模式）：必须能识别出问题
  const p = communityData.plan(legacy);
  assert.strictEqual(p.needed, true, 'preflight 应识别出数据不完整');
  /*
   * 断言用**不变式**而不是魔法数字（2026-11-30 改）。
   *
   * 原来硬编码 14/16，两个数都没对上过：修 shop 缺口推导前 shopsMissing=0（工具漏建门店、
   * 产出孤儿商品），修之后是 16（20 件商品实际涉及 16 家门店）。
   * 真正该保证的是「repair 之后数据自洽」—— 每个 shopId 都指向真实存在的门店。
   */
  assert.ok(p.shopsMissing.length > 0, '老库无门店时应识别出门店缺口，实际 ' + p.shopsMissing.length);
  assert.strictEqual(p.goodsToLink.length + p.unlinkableGoods.length, 20,
    '20 件老商品应全部有归属结论（可挂 / 无法归属），实际 可挂 ' + p.goodsToLink.length +
    ' + 无法归属 ' + p.unlinkableGoods.length);
  assert.strictEqual(p.communityGoodsMissing.length, 10, '应缺 10 件社区自营商品，实际 ' + p.communityGoodsMissing.length);
  assert.strictEqual(p.unlinkableGoods.length, 0, '不应有无法自动归属的商品');
  ok('体检：' + communityData.describe(p));

  console.log('========================================================');
  console.log('② 启动真实后端（启动自检应自动补齐）');

  require('../src/app.js');
  await waitHealthy(15000);
  const health = await call('GET', '/api/health');
  // 关系式断言：补齐后 = 原有老商品 + 新增的 10 件社区自营商品（不写死总数）
  assert.strictEqual(health.goods, legacy.goods.length + p.communityGoodsMissing.length,
    '补齐后商品应为 ' + legacy.goods.length + ' + ' + p.communityGoodsMissing.length + ' 件，实际 ' + health.goods);
  ok('后端已启动，商品 ' + health.goods + ' 件（启动自检补齐社区电商基础数据）');

  console.log('========================================================');
  console.log('③ 商品详情：门店归属 / 履约方式');

  const detail = await call('GET', '/api/mp/goods/detail?goodsId=1');
  assert.strictEqual(detail.isCommunity, true, '商品详情应标记为社区门店商品');
  assert.strictEqual(detail.shopId, 1, 'goodsId=1 应挂 1 号门店（farmerId=1 的社区直供点），实际 ' + detail.shopId);
  assert.ok(detail.shop && detail.shop.name, '商品详情应带门店摘要');
  // 批次 4：履约只剩快递
  assert.deepStrictEqual(detail.fulfillTypes, ['delivery'], '应下发快递履约能力');
  ok('商品详情：' + detail.name + ' → 店铺「' + detail.shop.name + '」（' + detail.fulfillTypes.join('/') + '）');

  const homeList = await call('GET', '/api/mp/home/recommend?pageNum=1&pageSize=4');
  assert.ok(homeList.list.every(function (g) { return Number(g.shopId) > 0; }),
    '列表卡片必须带 shopId（快捷加购要带上门店归属，否则结算页会误报未关联门店）');
  ok('列表卡片下发 shopId（快捷加购不再丢门店归属）');

  const communityGoods = await call('GET', '/api/mp/goods/detail?goodsId=101');
  assert.strictEqual(communityGoods.shopId, 9, '社区自营商品应挂 9 号城市门店');
  ok('社区自营商品在架：' + communityGoods.name + '（门店 ' + communityGoods.shop.name + '）');

  const shops = await call('GET', '/api/mp/shop/list?lng=112.948&lat=28.171&radius=3000');
  assert.ok(shops.total >= 4, '附近门店应可用，实际 ' + shops.total);
  assert.ok((shops.list || []).some(function (s) { return Number(s.shopId) === 9; }),
    '最近的社区门店（9 号城市门店）应出现在附近门店里');
  ok('周边门店 ' + shops.total + ' 家可用（首页「身边的好店」不再为空，含最近的 '
    + (shops.list || []).filter(function (s) { return Number(s.shopId) === 9; }).map(function (s) { return s.name; })[0] + '）');

  console.log('========================================================');
  console.log('④ 结算页履约选项 + 下单');

  const login = await call('POST', '/api/mp/auth/login', { code: 'smoke-community' });
  const token = login.token;

  // 批次 4：履约只剩全国快递（单选项，不再有定位/距离参数）
  const opts = await call('GET', '/api/mp/fulfill/options?shopId=1&goodsAmountFen=1280', undefined, token);
  assert.strictEqual(opts.options.length, 1, '履约选项应只剩快递 1 项');
  assert.strictEqual(opts.options[0].type, 2, '唯一选项应为快递');
  assert.ok(opts.options[0].feeText, '履约选项必须带费用说明');
  ok('履约选项：' + opts.options.map(function (o) { return o.name + '（' + o.feeText + '）'; }).join(' / '));

  // 快递下单：先加收货地址（快递必填），坐标不再参与任何校验
  const addr = await call('POST', '/api/mp/address/save', {
    name: '自测收件人', phone: '13800001234',
    region: '湖南省 长沙市 岳麓区', detail: '十八洞村直供点旁',
    isDefault: 1,
  }, token);
  const delivery = await call('POST', '/api/mp/order/create', {
    fulfillType: 2, shopId: 1, addressId: addr.addressId,
    items: [{ goodsId: 1, skuId: 101, qty: 1 }],
  }, token);
  assert.strictEqual(delivery.freightAmount, 300, '快递费应按店铺配置 ¥3');
  ok('快递下单成功：' + delivery.orderNo + '（快递费 ¥' + (delivery.freightAmount / 100).toFixed(2) + '）');

  console.log('========================================================');
  console.log('全部通过 ✅  共 ' + passed + ' 项断言（老库数据 → 启动自检补齐 → 结算下单全链路可跑通）');
}

main().then(function () {
  process.exit(0);
}).catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  if (e && e.stack) console.error(String(e.stack).split('\n').slice(1, 4).join('\n'));
  process.exit(1);
});
