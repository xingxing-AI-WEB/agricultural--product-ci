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

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const PORT = 8793;
const DATA_DIR = path.join(os.tmpdir(), 'xz-merchant-scope-' + Date.now());

// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
process.env.PORT = String(PORT);
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'merchant-scope-secret';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';

const server = require('../src/app');
const auth = require('../src/auth');
const store = require('../src/store');
const merchantScope = require('../src/merchantScope');

const BASE = { host: '127.0.0.1', port: PORT };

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
 * 读最新数据：MySQL 模式下没有 db.json，统一走 store.readScope() 直连查库。
 * 每次调用都新建作用域读库，能看到后端刚提交的数据（与 smoke_commission_split 同法）。
 */
async function snapshot() {
  await store.init();
  return (await store.readScope()).data;
}

function tokenOf(adminId) {
  return auth.signToken({ scope: 'admin', adminId: adminId }, 2 * 3600 * 1000);
}

async function main() {
  const deadline = Date.now() + 15000;
  while (true) {
    try {
      const r = await fetch('http://127.0.0.1:' + PORT + '/api/health');
      if (r.ok) break;
    } catch (e) {}
    if (Date.now() > deadline) throw new Error('服务启动超时');
    await new Promise(function (r) { setTimeout(r, 200); });
  }
  await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言
  await store.runInScope(function (data) {
    if (!data.adminUsers.some(function (a) { return a.account === 'nonghu'; })) {
      const maxId = data.adminUsers.reduce(function (m, a) {
        return Math.max(m, Number(a.adminId) || 0);
      }, 0);
      data.adminUsers.push({
        adminId: maxId + 1, account: 'nonghu', password: '', name: '测试助残农户',
        orgName: '测试', shopId: 0, farmerId: 19, status: 1, mfaEnabled: false,
        lastLoginTime: '', roleCodes: ['AU'], mfaSecret: '', failCount: 0, lockedUntil: 0,
        passwordUpdatedAt: '', activateCode: '', activateExpireAt: 0,
      });
      data.seq.admin = maxId + 1;
    }
  });
  const d = await snapshot();

  const platformAdmin = d.adminUsers.filter(function (a) { return a.roleCodes.indexOf('SUPER_ADMIN') > -1; })[0];
  const merchantAdmin = d.adminUsers.filter(function (a) { return a.account === 'merchant1'; })[0];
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
    const d2 = await snapshot();
    const row = d2.goods.filter(function (g) { return g.goodsId === createdId; })[0];
    ok('新商品在库里唯一（没有串到旧 id）',
      d2.goods.filter(function (g) { return g.goodsId === createdId; }).length === 1);
    ok('新商品自动落在自己店名下', Number(row.shopId) === myShopId, row && row.shopId);
    ok('农户认证门店的新商品保留商品级「助残」标签',
      Number(row.isCharity) === 1 && Number(row.isHandmade) === 0 &&
        (row.tags || []).some(function (tag) { return String(tag).indexOf('助残') > -1; }),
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
    const gone = (await snapshot()).goods.filter(function (g) { return g.goodsId === createdId; }).length;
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
    businessHours: '06:30-21:30', avgPrepareMin: 20, notice: '今日脐橙新到',
  });
  ok('合法设置可保存', goodHours.body && goodHours.body.code === 0, goodHours.body && goodHours.body.message);
  const blockedFee = await request('POST', '/api/admin/merchant/shop/save', mToken, {
    deliveryFeeFen: 9999,
  });
  ok('模板接管时显式改配送费被拒', blockedFee.body && blockedFee.body.code === 40030,
    blockedFee.body && blockedFee.body.message);
  // 复原，别把演示数据改脏
  await request('POST', '/api/admin/merchant/shop/save', mToken, {
    businessHours: oldHours || '07:00-22:00', avgPrepareMin: 15, notice: '',
  });

  console.log('\n【9】数据统计（商家域）');
  const st = await request('GET', '/api/admin/merchant/stats?range=30', mToken);
  ok('商家可读统计', st.body && st.body.code === 0, st.body && st.body.message);
  if (st.body && st.body.data) {
    const sd = st.body.data;
    ok('趋势长度 = 30 天', sd.trend.dates.length === 30, sd.trend.dates.length);
    ok('趋势两个序列与日期等长', sd.trend.orders.length === 30 && sd.trend.amounts.length === 30);
    ok('时段分布 24 桶', sd.hourDist.length === 24, sd.hourDist.length);
    ok('商品榜只含本店商品', (sd.topGoods || []).every(function (g) {
      return mine.some(function (x) { return x.goodsId === g.goodsId; });
    }), (sd.topGoods || []).map(function (g) { return g.goodsId; }));
    const pieSum = (sd.categoryPie || []).reduce(function (s, x) { return s + x.amountFen; }, 0);
    ok('品类金额不超过销售额（折扣/运费不计入品类）', pieSum <= sd.summary.gmvFen,
      { pieSum: pieSum, gmv: sd.summary.gmvFen });
    ok('客单价 = 销售额 / 已付款单数', sd.summary.paidCount === 0
      ? sd.summary.avgAmountFen === 0
      : Math.abs(sd.summary.avgAmountFen - Math.round(sd.summary.gmvFen / sd.summary.paidCount)) <= 1,
    { avg: sd.summary.avgAmountFen, gmv: sd.summary.gmvFen, paid: sd.summary.paidCount });
    ok('支付转化落在 0–100', sd.summary.paidRate >= 0 && sd.summary.paidRate <= 100, sd.summary.paidRate);
  }
  const st7 = await request('GET', '/api/admin/merchant/stats?range=7', mToken);
  ok('切换近 7 天生效', st7.body && st7.body.data && st7.body.data.trend.dates.length === 7,
    st7.body && st7.body.data && st7.body.data.trend.dates.length);
  const stBad = await request('GET', '/api/admin/merchant/stats?range=999', mToken);
  ok('非法区间回退到 30 天', stBad.body && stBad.body.data && stBad.body.data.range === 30,
    stBad.body && stBad.body.data && stBad.body.data.range);
  const stP = await request('GET', '/api/admin/merchant/stats?range=30', pToken);
  ok('平台账号调商家统计 → 明确拒绝（否则可反查单店经营）',
    !stP.body || stP.body.code === 40305, stP.body && stP.body.code);

  console.log('\n【10】爱心与荣誉（商家 = 助残农户）');
  // 解析规则：农户账号直接取；门店商家按「本店店主农户」取，没挂就按商品兜底；都没有则 null，不许编造
  const shopOf = function (id) { return d.shops.filter(function (s) { return Number(s.shopId) === Number(id); })[0]; };
  const linked = merchantScope.farmerOf(d, { kind: 'shop', shopId: 1, shop: shopOf(1) });
  ok('门店 1 能解析到供货农户（店 1 ↔ 农户 1）', linked && Number(linked.farmerId) === 1,
    linked && linked.farmerId);

  // 9–12 号店：2026-11-03 起有店主农户档案（店 ↔ 农户 1:1），不再走空态
  const pairs = [[9, 19], [10, 20], [11, 21], [12, 22]];
  const shopLinks = pairs.map(function (p) {
    const f = merchantScope.farmerOf(d, { kind: 'shop', shopId: p[0], shop: shopOf(p[0]) });
    return { shopId: p[0], want: p[1], got: f && Number(f.farmerId), name: f && f.name };
  });
  ok('9–12 号店都挂上了店主农户',
    shopLinks.every(function (x) { return x.got === x.want; }), shopLinks);
  ok('店主农户都已认证（爱心页要有认证徽标）',
    shopLinks.every(function (x) {
      const f = (d.farmers || []).filter(function (v) { return Number(v.farmerId) === x.want; })[0];
      return f && Number(f.certStatus) === 1;
    }), shopLinks);
  ok('9–12 号店的商品都归到店主名下',
    (d.goods || []).filter(function (g) { return [9, 10, 11, 12].indexOf(Number(g.shopId)) > -1; })
      .every(function (g) {
        const p = pairs.filter(function (x) { return x[0] === Number(g.shopId); })[0];
        return Number(g.farmerId) === p[1];
      }));

  // 空态分支仍然要覆盖：14 号店（merchant14）刻意没关联农户
  const none = merchantScope.farmerOf(d, {
    kind: 'shop', shopId: 99999, shop: { shopId: 99999, farmerId: null },
  });
  ok('既未关联农户也无商品的空门店不编造农户', none === null, none && none.farmerId);

  const careShop = await request('GET', '/api/admin/merchant/care', mToken);
  ok('门店商家也能打开爱心页（不再按 kind 拦人）',
    careShop.body && careShop.body.code === 0, careShop.body && careShop.body.message);
  if (careShop.body && careShop.body.data) {
    const sd = careShop.body.data;
    const expect = merchantScope.farmerOf(d, { kind: 'shop', shopId: myShopId, shop: shopOf(myShopId) });
    ok('已关联农户的门店 linked=true', sd.linked === true, sd.linked);
    ok('爱心页农户 = 店主农户（不串人）',
      !!(sd.farmer && expect && Number(sd.farmer.farmerId) === Number(expect.farmerId)),
      { got: sd.farmer && sd.farmer.farmerId, want: expect && expect.farmerId });
    ok('爱心页 KPI 与捐赠台账自洽', sd.kpi.supporterCount === (sd.donations || []).length,
      { kpi: sd.kpi.supporterCount, rows: (sd.donations || []).length });
  }

  const emptyAdmin = d.adminUsers.filter(function (a) { return a.account === 'merchant14'; })[0];
  if (emptyAdmin) {
    const emptyCare = await request('GET', '/api/admin/merchant/care', tokenOf(emptyAdmin.adminId));
    ok('未关联农户的门店 → 爱心页空态（不是 403）',
      emptyCare.body && emptyCare.body.code === 0 && emptyCare.body.data.linked === false,
      emptyCare.body && (emptyCare.body.code + '/' + (emptyCare.body.data && emptyCare.body.data.linked)));
    if (emptyCare.body && emptyCare.body.data) {
      ok('空态不返回假数据',
        emptyCare.body.data.kpi.totalLove === 0 && emptyCare.body.data.donations.length === 0);
      ok('空态给出可读提示', !!emptyCare.body.data.tip);
    }
  } else {
    console.log('  · 跳过空态接口断言（没有 merchant14，请先跑 node tools/seed_merchants.js --apply）');
  }

  const farmerAdmin = d.adminUsers.filter(function (a) { return a.account === 'nonghu'; })[0];
  ok('库里存在农户商家账号 nonghu', !!farmerAdmin, '请先跑 node tools/seed_merchants.js --apply');
  if (farmerAdmin) {
    const fToken = tokenOf(farmerAdmin.adminId);
    const fId = Number(farmerAdmin.farmerId);
    const care = await request('GET', '/api/admin/merchant/care', fToken);
    ok('农户可读爱心与荣誉', care.body && care.body.code === 0, care.body && care.body.message);
    if (care.body && care.body.data) {
      const cd = care.body.data;
      ok('农户账号 linked=true', cd.linked === true, cd.linked);
      const wantLove = (d.donations || [])
        .filter(function (x) { return Number(x.targetFarmerId) === fId; })
        .reduce(function (s, x) { return s + Number(x.loveAmount || 0); }, 0);
      ok('累计爱心值 = 该农户定向捐赠之和', cd.kpi.totalLove === wantLove,
        { got: cd.kpi.totalLove, want: wantLove });
      ok('支持者昵称已脱敏（都含 **）', (cd.supporters || []).every(function (x) {
        return String(x.nickname).indexOf('**') > -1;
      }), cd.supporters);
      ok('捐赠明细只含本农户', (cd.donations || []).every(function (x) {
        return (d.donations || []).some(function (y) {
          return y.donationNo === x.donationNo && Number(y.targetFarmerId) === fId;
        });
      }), cd.donations);
      ok('勋章为数组（允许为空）', Array.isArray(cd.medals), cd.medals);
    }
    const careP = await request('GET', '/api/admin/merchant/care', pToken);
    ok('平台账号读商家爱心页 → 明确拒绝', !careP.body || careP.body.code === 40305,
      careP.body && careP.body.code);
  }

  console.log('\n' + (failures.length ? '❌ 失败 ' + failures.length + ' / ' + total + ' 项' : '✅ 全部通过（' + total + ' 项）'));
  if (failures.length) {
    failures.forEach(function (f) { console.log('   - ' + f); });
    process.exitCode = 1;
  }
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.stack));
  process.exitCode = 1;
}).finally(async function () {
  server.close();
  await harness.close(); // 关连接池，否则 MySQL 模式下断言全绿却卡在 exit=124
  setTimeout(function () {
    try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
    process.exit(process.exitCode || 0);
  }, 300);
});
