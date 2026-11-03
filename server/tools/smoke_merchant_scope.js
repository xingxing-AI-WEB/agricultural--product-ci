/**
 * 商家数据域边界测试
 *
 * 目的：证明「商家登录后只看得到自己店」这件事在**服务端**成立，
 * 而不是靠前端把按钮藏起来。所以这一组断言全部直接打接口。
 *
 * 覆盖：
 *   1. 商品列表：平台 27 件 / 商家只有自己店那几件
 *   2. 商品详情：商家读别人家的商品 → 按「不存在」返回
 *   3. 商品保存：商家新增的商品必须自动落在自己店名下，且不带助残标识
 *   4. 商品上下架：商家改别人家的商品 → 失败
 *   5. 订单列表：商家只看到自己店的单
 *   6. 工作台：KPI 与商品数自洽（在售 + 下架 = 总数）
 *   7. 店铺设置：能改营业时间，非法格式被拒
 *
 * 用法：node tools/smoke_merchant_scope.js
 * 前提：后端已在 8080 运行，且已执行过 node tools/seed_merchants.js --apply
 */

const http = require('http');
const auth = require('../src/auth');
const store = require('../src/store');

const BASE = { host: '127.0.0.1', port: 8080 };

let total = 0;
const failures = [];

function ok(name, cond, extra) {
  total += 1;
  if (cond) {
    console.log('  ✅ ' + name);
  } else {
    failures.push(name + (extra ? ' → ' + JSON.stringify(extra) : ''));
    console.log('  ❌ ' + name + (extra ? ' → ' + JSON.stringify(extra) : ''));
  }
}

function request(method, path, token, body) {
  return new Promise(function (resolve, reject) {
    const payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = http.request({
      hostname: BASE.host,
      port: BASE.port,
      path: path,
      method: method,
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        token ? { Authorization: 'Bearer ' + token } : {},
        payload ? { 'Content-Length': payload.length } : {}
      ),
    }, function (res) {
      let buf = '';
      res.on('data', function (c) { buf += c; });
      res.on('end', function () {
        let json = null;
        try { json = JSON.parse(buf); } catch (e) { /* 非 JSON 原样返回 */ }
        resolve({ status: res.statusCode, body: json, raw: buf });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * 读最新数据：必须直接读文件。
 * 脚本是独立进程，store 的内存快照是它启动那一刻的，
 * 后端刚提交的商品在文件里，不在这个进程的缓存里。
 */
function snapshot() {
  const fs = require('fs');
  const path = require('path');
  return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'db.json'), 'utf8'));
}

function tokenOf(adminId) {
  return auth.signToken({ scope: 'admin', adminId: adminId }, 2 * 3600 * 1000);
}

async function main() {
  const d = snapshot();

  const platformAdmin = d.adminUsers.filter(function (a) { return a.roleCodes.indexOf('SUPER_ADMIN') > -1; })[0];
  const merchantAdmin = d.adminUsers.filter(function (a) { return a.account === 'merchant9'; })[0];
  if (!platformAdmin) throw new Error('找不到平台管理员账号，无法对比');
  if (!merchantAdmin) throw new Error('找不到 merchant9，请先跑 node tools/seed_merchants.js --apply');

  const pToken = tokenOf(platformAdmin.adminId);
  const mToken = tokenOf(merchantAdmin.adminId);
  const myShopId = Number(merchantAdmin.shopId);

  const allGoods = d.goods.slice();
  const mine = allGoods.filter(function (g) { return Number(g.shopId) === myShopId; });
  const others = allGoods.filter(function (g) { return Number(g.shopId) !== myShopId; });

  console.log('\n【1】商品列表隔离');
  const pList = await request('GET', '/api/admin/goods/list?pageSize=100', pToken);
  const mList = await request('GET', '/api/admin/goods/list?pageSize=100', mToken);
  ok('平台能看到全量商品', pList.body && pList.body.data && pList.body.data.total === allGoods.length,
    { got: pList.body && pList.body.data && pList.body.data.total, want: allGoods.length });
  ok('商家只看到自己店的 ' + mine.length + ' 件', mList.body && mList.body.data && mList.body.data.total === mine.length,
    { got: mList.body && mList.body.data && mList.body.data.total, want: mine.length });
  ok('商家列表里没有别人家的商品', (mList.body.data.list || []).every(function (g) {
    return mine.some(function (x) { return x.goodsId === g.id; });
  }), (mList.body.data.list || []).map(function (g) { return g.id; }));

  console.log('\n【2】商品详情越权');
  const otherGoods = others[0];
  if (otherGoods) {
    const r = await request('GET', '/api/admin/goods/detail?goodsId=' + otherGoods.goodsId, mToken);
    ok('商家读别人家商品 → 按不存在拒绝', !r.body || r.body.code === 40004, r.body && r.body.code);
    const r2 = await request('GET', '/api/admin/goods/detail?goodsId=' + otherGoods.goodsId, pToken);
    ok('平台读同一件商品正常', r2.body && r2.body.code === 0, r2.body && r2.body.code);
  }

  console.log('\n【3】上下架越权');
  if (otherGoods) {
    const r = await request('POST', '/api/admin/goods/status', mToken, { goodsId: otherGoods.goodsId, status: 0 });
    ok('商家下架别人家商品 → 被拒', !r.body || r.body.code === 40004, r.body && r.body.code);
  }

  console.log('\n【4】商家新增商品归属');
  const created = await request('POST', '/api/admin/goods/save', mToken, {
    name: '[SMOKE] 商家自营测试品',
    categoryKey: 'fruit',
    priceFen: 1990,
    stock: 20,
    image: '',
    specs: ['默认'],
    description: '自动化测试创建，跑完自动删除',
  });
  ok('商家可以新增商品', created.body && created.body.code === 0, created.body && created.body.message);
  let createdId = 0;
  if (created.body && created.body.data) {
    createdId = created.body.data.id;
    const d2 = snapshot();
    const row = d2.goods.filter(function (g) { return g.goodsId === createdId; })[0];
    ok('新商品在库里唯一（没有串到旧 id）',
      d2.goods.filter(function (g) { return g.goodsId === createdId; }).length === 1);
    ok('新商品自动落在自己店名下', Number(row.shopId) === myShopId, row && row.shopId);
    ok('门店商品不带「助残」标识（避免虚假公益标）',
      Number(row.isCharity) === 0 && Number(row.isHandmade) === 0,
      { isCharity: row.isCharity, isHandmade: row.isHandmade, tags: row.tags });
    ok('新商品默认下架，需显式上架', Number(row.status) === 0, row.status);
    ok('新商品 id 落在最大 id 之后', createdId > 110, createdId);

    // 上架三要素：有图（无图会被占位图兜底）、有价、有库存
    const up1 = await request('POST', '/api/admin/goods/status', mToken, { goodsId: createdId, status: 1 });
    ok('有价有库存可上架（无图时用占位图兜底）', up1.body && up1.body.code === 0, up1.body && up1.body.message);
    ok('上架后状态为在售', up1.body && up1.body.data && Number(up1.body.data.status) === 1);

    // 库存清零后不允许再上架 —— 否则 C 端能下单，商家发不出货
    await request('POST', '/api/admin/goods/save', mToken, {
      id: createdId, name: '[SMOKE] 商家自营测试品', categoryKey: 'fruit', priceFen: 1990, stock: 0, specs: ['默认'],
    });
    await request('POST', '/api/admin/goods/status', mToken, { goodsId: createdId, status: 0 });
    const up2 = await request('POST', '/api/admin/goods/status', mToken, { goodsId: createdId, status: 1 });
    ok('库存为 0 不能上架', !up2.body || up2.body.code === 40030, up2.body && up2.body.message);

    // 卖出过的不能删（这条没卖出，先验证删除可用）
    const del = await request('POST', '/api/admin/goods/delete', mToken, { goodsId: createdId });
    ok('下架商品可以删除（清理误建）', del.body && del.body.code === 0, del.body && del.body.message);
    const gone = snapshot().goods.filter(function (g) { return g.goodsId === createdId; }).length;
    ok('删除后库里确实没有了', gone === 0, gone);
  }

  console.log('\n【4b】越权删除');
  if (otherGoods) {
    const del2 = await request('POST', '/api/admin/goods/delete', mToken, { goodsId: otherGoods.goodsId });
    ok('商家删别人家商品 → 被拒', !del2.body || del2.body.code === 40004, del2.body && del2.body.code);
  }

  console.log('\n【5】订单隔离');
  const mOrders = await request('GET', '/api/admin/order/list?pageSize=100', mToken);
  const pOrders = await request('GET', '/api/admin/order/list?pageSize=100', pToken);
  const myOrderCount = d.orders.filter(function (o) {
    return Number(o.shopId) === myShopId || (o.items || []).some(function (it) { return Number(it.shopId) === myShopId; });
  }).length;
  ok('商家订单数 = 自己店的 ' + myOrderCount + ' 单',
    mOrders.body && mOrders.body.data && mOrders.body.data.total === myOrderCount,
    { got: mOrders.body && mOrders.body.data && mOrders.body.data.total, want: myOrderCount });
  ok('平台订单数是全量', pOrders.body && pOrders.body.data && pOrders.body.data.total === d.orders.length);

  console.log('\n【6】商家工作台');
  const ov = await request('GET', '/api/admin/merchant/overview', mToken);
  const k = ov.body && ov.body.data && ov.body.data.kpi;
  ok('工作台可访问', ov.body && ov.body.code === 0, ov.body && ov.body.message);
  if (k) {
    ok('在售 + 下架 = 商品总数', k.onSaleCount + k.offSaleCount === k.goodsTotal,
      { onSale: k.onSaleCount, off: k.offSaleCount, total: k.goodsTotal });
    ok('商品总数 = 本店商品数（测试商品已清理）', k.goodsTotal === mine.length,
      { got: k.goodsTotal, want: mine.length });
    ok('趋势返回 7 天', ov.body.data.trend.dates.length === 7);
  }

  console.log('\n【7】平台账号不应进商家工作台');
  const pOv = await request('GET', '/api/admin/merchant/overview', pToken);
  ok('平台账号访问商家接口 → 明确拒绝', !pOv.body || pOv.body.code === 40305, pOv.body && pOv.body.code);

  console.log('\n【8】店铺设置');
  const shopInfo = await request('GET', '/api/admin/merchant/shop', mToken);
  ok('能读到自己店铺资料', shopInfo.body && shopInfo.body.code === 0 && shopInfo.body.data.shopId === myShopId,
    shopInfo.body && shopInfo.body.data && shopInfo.body.data.shopId);
  const badHours = await request('POST', '/api/admin/merchant/shop/save', mToken, { businessHours: '25:00-26:00' });
  ok('非法营业时间被拒', !badHours.body || badHours.body.code === 40030, badHours.body && badHours.body.message);
  const oldHours = shopInfo.body && shopInfo.body.data && shopInfo.body.data.businessHours;
  const goodHours = await request('POST', '/api/admin/merchant/shop/save', mToken, {
    businessHours: '06:30-21:30', deliveryFeeFen: 300, minOrderFen: 0, avgPrepareMin: 20, notice: '今日脐橙新到',
  });
  ok('合法设置可保存', goodHours.body && goodHours.body.code === 0, goodHours.body && goodHours.body.message);
  // 复原，别把演示数据改脏
  await request('POST', '/api/admin/merchant/shop/save', mToken, {
    businessHours: oldHours || '07:00-22:00', deliveryFeeFen: 300, minOrderFen: 0, avgPrepareMin: 15, notice: '',
  });

  console.log('\n' + (failures.length ? '❌ 失败 ' + failures.length + ' / ' + total + ' 项' : '✅ 全部通过（' + total + ' 项）'));
  if (failures.length) {
    failures.forEach(function (f) { console.log('   - ' + f); });
    process.exitCode = 1;
  }
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.stack));
  process.exitCode = 1;
});
