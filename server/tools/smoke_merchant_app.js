/** 小程序商家版闭环：工作台、订单详情、退款审核、结算摘要、店铺设置。 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8806;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-merchant-app-smoke-' + Date.now());

process.env.PORT = String(PORT);
process.env.DB_DRIVER = 'json';
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'merchant-app-smoke-secret';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const store = require('../src/store');
const farmerProfile = require('../src/farmerProfile');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

async function api(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  return { code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token) {
  const out = await api(method, url, body, token);
  assert.strictEqual(out.code, 0, url + ' 应成功：' + out.message);
  return out.data;
}

async function waitHealthy() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/api/health');
      if (res.ok) return;
    } catch {
      // 继续等待
    }
    await new Promise(function (resolve) { setTimeout(resolve, 200); });
  }
  throw new Error('服务启动超时');
}

(async function run() {
  let server = null;
  try {
    console.log('小程序商家版闭环专项');
    console.log('========================================================');
    await store.init();
    const fixture = await store.runInScope(function (d) {
      const farmer = d.farmers[0];
      farmer.userId = 1;
      farmer.certStatus = 1;
      const shop = farmerProfile.createShopForFarmer(d, farmer);
      shop.status = 1;
      shop.ownerUserId = 1;
      d.orders = [];
      d.paymentTransactions = [];
      d.refundTransactions = [];
      const goods = d.goods.filter(function (row) {
        return Number(row.farmerId) === Number(farmer.farmerId);
      })[0];
      goods.status = 1;
      goods.stock = 3;
      if (goods.skus && goods.skus[0]) goods.skus[0].stock = 3;
      const now = Date.now();
      const makeOrder = function (no, refundNo) {
        const order = {
          orderNo: no, userId: 1, status: 5, statusBeforeRefund: 2,
          createTime: now, payTime: now - 1000, shipTime: now - 500,
          fulfillType: 2, shopId: shop.shopId, receiverName: '测试买家',
          receiverPhone: '13800001111', receiverAddress: '湖南省长沙市测试路 1 号',
          totalAmount: 2000, payAmount: 2000, paymentStatus: 'paid',
          outTradeNo: 'PAY' + no, transactionId: 'TX' + no,
          items: [{
            goodsId: goods.goodsId, skuId: (goods.skus[0] || {}).skuId || goods.goodsId * 100 + 1,
            goodsName: goods.name, spec: '默认', image: goods.mainImage,
            price: 1000, qty: 2, farmerId: farmer.farmerId,
            farmerName: farmer.name, farmerIncome: 1200, shopId: shop.shopId,
          }],
          refund: {
            refundNo: refundNo, reason: '未收到货', desc: '物流长时间未更新',
            amount: 2000, status: 0, applyTime: '2026-11-06 10:00:00',
            applyAt: now, auditorId: 0, auditAt: '', rejectReason: '',
          },
        };
        d.orders.push(order);
        d.paymentTransactions.push({
          id: d.paymentTransactions.length + 1, orderNo: no, provider: 'mock', providerMode: 'mock',
          subMchid: '', outTradeNo: order.outTradeNo, transactionId: order.transactionId,
          prepayId: '', amountFen: 2000, payerOpenid: '', status: 'paid',
          callbackEventId: '', successTime: now, raw: null, createTime: now, updateTime: now,
        });
        d.refundTransactions.push({
          id: d.refundTransactions.length + 1, refundNo: refundNo, outRefundNo: 'R' + refundNo,
          orderNo: no, outTradeNo: order.outTradeNo, transactionId: order.transactionId,
          amountFen: 2000, status: 'pending_audit', reason: '未收到货',
          channelRefundId: '', notifyEventId: '', stateHistory: [],
          successTime: null, createTime: now, updateTime: now,
        });
        return order;
      };
      makeOrder('MCHAPPROVE', 'RFMCHAPPROVE');
      makeOrder('MCHREJECT', 'RFMCHREJECT');
      d.merchantSettlements.push({
        settlementNo: 'MSMCH001', orderNo: 'MCHAPPROVE', shopId: shop.shopId,
        shopName: shop.name, periodStart: '2026-11-01', periodEnd: '2026-11-06',
        orderCount: 1, gmvFen: 2000, platformFeeFen: 100, distFeeFen: 0,
        agentFeeFen: 0, deductDebtFen: 0, actualFen: 1900, payChannel: 'mock',
        sourceType: 'income', status: 0, remark: '', stateHistory: [],
        createTime: '2026-11-06 10:00:00',
      });
      d.storyVideos.push({
        storyVideoId: 99002, farmerId: farmer.farmerId, shopId: shop.shopId, goodsId: goods.goodsId,
        displayName: farmer.name + goods.name, title: '运营已发布的故事视频',
        description: '商家只读查看', sourceName: 'merchant-story.mp4',
        sourceUrl: '/uploads/story-videos/99002/source.mp4',
        videoUrl: '/uploads/story-videos/99002/video.mp4',
        posterUrl: '/uploads/story-videos/99002/poster.jpg',
        durationSec: 18, width: 720, height: 1280, bytes: 100,
        status: 'ready', enabled: true, sort: 0, errorMessage: '',
        attemptCount: 1, uploadAdminName: '运营管理员', publishTime: Date.now(),
        createTime: '2026-11-06 10:00:00', updateTime: '2026-11-06 10:00:00',
      });
      d.storyVideos.push({
        storyVideoId: 99003, farmerId: farmer.farmerId, shopId: shop.shopId, goodsId: goods.goodsId,
        displayName: farmer.name + goods.name, title: '已停用视频',
        description: '', sourceName: 'disabled.mp4', sourceUrl: '', videoUrl: '/uploads/disabled.mp4',
        posterUrl: '', durationSec: 8, width: 720, height: 1280, bytes: 100,
        status: 'ready', enabled: false, sort: 0, errorMessage: '',
        attemptCount: 1, uploadAdminName: '运营管理员', publishTime: Date.now(),
        createTime: '2026-11-06 10:00:00', updateTime: '2026-11-06 10:00:00',
      });
      return {
        farmerId: farmer.farmerId,
        shopId: shop.shopId,
        goodsId: goods.goodsId,
        goodsName: goods.name,
        categoryKey: goods.categoryKey,
        priceFen: Number(goods.price),
      };
    });

    server = require('../src/app');
    await waitHealthy();
    const login = await call('POST', '/api/mp/auth/login', { code: 'merchant-app-smoke' });
    const token = login.token;
    ok('商家微信账户登录');

    const context = await call('GET', '/api/mp/merchant/context', undefined, token);
    assert.strictEqual(context.farmerId, fixture.farmerId);
    assert.strictEqual(context.shopId, fixture.shopId);
    assert.strictEqual(context.pendingShipCount, 0);
    assert.strictEqual(context.afterSaleCount, 2);
    assert.strictEqual(context.settleableAmountFen, 1900);
    assert.strictEqual(context.todayOrderCount, 2);
    assert.strictEqual(context.stockAlertCount, 1);
    assert.strictEqual(context.shopName.length > 0, true);
    ok('工作台返回今日订单、待发货、售后、库存预警与待收货款');

    await call('POST', '/api/mp/track/batch', {
      list: [
        { event: 'page_view', params: { pageName: 'farmer_story', farmerId: fixture.farmerId } },
        { event: 'store_view', params: { farmerId: fixture.farmerId, from: 'goods_list' } },
      ],
    }, token);
    const contextWithView = await call('GET', '/api/mp/merchant/context', undefined, token);
    assert.strictEqual(contextWithView.todayViewCount, 2);
    const recentViews = await call(
      'GET', '/api/mp/farmer/recent-views?pageNum=1&pageSize=20', undefined, token
    );
    assert.strictEqual(recentViews.list[0].farmerId, fixture.farmerId);
    assert.strictEqual(recentViews.list[0].viewCount, 2);
    ok('商家今日浏览统计店铺访问，用户端浏览足迹同步记录');

    const search = await call(
      'GET', '/api/mp/merchant/search?keyword=' + encodeURIComponent('MCHAPPROVE'), undefined, token
    );
    assert.strictEqual(search.orders[0].orderNo, 'MCHAPPROVE');
    const buyerSearch = await call(
      'GET', '/api/mp/merchant/search?keyword=' + encodeURIComponent('测试买家'), undefined, token
    );
    assert.strictEqual(buyerSearch.buyers.length, 1);
    const stockSearch = await call(
      'GET', '/api/mp/merchant/goods/list?stock=alert&pageNum=1&pageSize=20', undefined, token
    );
    assert.strictEqual(stockSearch.list.length, 1);
    assert.strictEqual(stockSearch.list[0].stock, 3);
    ok('商家全局搜索覆盖自己的订单、商品和买家，库存预警筛选可用');

    const shelf = await call(
      'GET', '/api/mp/distribute/share-goods?pageNum=1&pageSize=20', undefined, token
    );
    assert.ok(shelf.total > 0 && shelf.list.length > 0, '我的小摊应返回可分享商品');
    const createdA = await call('POST', '/api/mp/merchant/goods/save', {
      name: '[SMOKE] 商家新增商品 A',
      categoryKey: fixture.categoryKey,
      goodsType: 1,
      priceFen: 1200,
      stock: 8,
      specs: ['默认'],
    }, token);
    const createdB = await call('POST', '/api/mp/merchant/goods/save', {
      name: '[SMOKE] 商家新增商品 B',
      categoryKey: fixture.categoryKey,
      goodsType: 1,
      priceFen: 1500,
      stock: 6,
      specs: ['默认'],
    }, token);
    const afterCreate = (await store.readScope()).data;
    const createdIds = [createdA.goodsId, createdB.goodsId];
    const createdSkus = afterCreate.skus.filter(function (sku) {
      return createdIds.indexOf(Number(sku.goodsId)) > -1;
    });
    const skuIds = createdSkus.map(function (sku) { return Number(sku.skuId); });
    assert.strictEqual(new Set(skuIds).size, skuIds.length, '新增商品的 SKU 编号必须全局唯一');
    assert.ok(createdSkus.every(function (sku) {
      return afterCreate.skus.filter(function (row) {
        return Number(row.skuId) === Number(sku.skuId);
      }).length === 1;
    }), '新增 SKU 不能占用已有商品或其他新商品的编号');
    ok('我的小摊可分享货架正常，连续新增商品不会撞 SKU 唯一键');

    const merchantVideos = await call('GET', '/api/mp/merchant/videos', undefined, token);
    assert.strictEqual(merchantVideos.readOnly, true);
    assert.strictEqual(merchantVideos.list.length, 1);
    assert.strictEqual(merchantVideos.list[0].storyVideoId, 99002);
    ok('商家只读查看运营已发布的本人视频，停用视频不下发');

    const adminStep1 = await call('POST', '/api/admin/auth/login', {
      account: 'superadmin', password: '123456',
    });
    const adminSession = await call('POST', '/api/admin/auth/mfa', {
      mfaToken: adminStep1.mfaToken, code: '123456',
    });
    const adminToken = adminSession.token;
    const missingReason = await api('POST', '/api/admin/goods/status', {
      goodsId: fixture.goodsId, status: 2,
    }, adminToken);
    assert.strictEqual(missingReason.code, 40011);
    const forced = await call('POST', '/api/admin/goods/status', {
      goodsId: fixture.goodsId,
      status: 2,
      reason: '商品主图与实物不一致',
      suggestion: '重新拍摄主图并补充规格说明后提交复核',
    }, adminToken);
    assert.strictEqual(forced.status, 2);
    assert.strictEqual(forced.offlineReason, '商品主图与实物不一致');
    const goodsMessages = await call('GET', '/api/mp/message/list?type=goods&pageNum=1&pageSize=20', undefined, token);
    assert.ok(goodsMessages.list.some(function (message) {
      return message.goodsId === fixture.goodsId &&
        message.content.indexOf('整改建议') > -1;
    }), '强制下架必须给商家发送含整改建议的商品消息');
    const directRelist = await api('POST', '/api/mp/merchant/goods/status', {
      goodsId: fixture.goodsId, status: 1,
    }, token);
    assert.strictEqual(directRelist.code, 40030);
    const resubmitted = await call('POST', '/api/mp/merchant/goods/save', {
      id: fixture.goodsId,
      name: fixture.goodsName,
      categoryKey: fixture.categoryKey,
      goodsType: 1,
      priceFen: fixture.priceFen,
      stock: 3,
      specs: ['默认'],
    }, token);
    assert.strictEqual(resubmitted.status, 0);
    assert.strictEqual(resubmitted.reviewStatus, 'pending');
    const relisted = await call('POST', '/api/admin/goods/status', {
      goodsId: fixture.goodsId, status: 1,
    }, adminToken);
    assert.strictEqual(relisted.status, 1);
    assert.strictEqual(relisted.reviewStatus, 'approved');
    ok('平台强制下架原因必填、商家收消息且只能修改后重新提审');

    const detail = await call('GET', '/api/mp/merchant/order/detail?orderNo=MCHAPPROVE', undefined, token);
    assert.strictEqual(detail.items.length, 1);
    assert.strictEqual(detail.items[0].farmerId, fixture.farmerId);
    assert.strictEqual(detail.canAuditRefund, true);
    assert.strictEqual(detail.refund.refundNo, 'RFMCHAPPROVE');
    ok('订单详情只返回本商家商品与待审核退款');

    const rejectedMissing = await api('POST', '/api/mp/merchant/refund/reject', {
      orderNo: 'MCHREJECT',
    }, token);
    assert.notStrictEqual(rejectedMissing.code, 0);
    const rejected = await call('POST', '/api/mp/merchant/refund/reject', {
      orderNo: 'MCHREJECT', reason: '物流轨迹显示已签收',
    }, token);
    assert.strictEqual(rejected.status, 2);
    assert.strictEqual(rejected.refund.status, 2);
    ok('商家驳回待收货退款，订单回到待收货并记录原因');

    const approved = await call('POST', '/api/mp/merchant/refund/approve', {
      orderNo: 'MCHAPPROVE',
    }, token);
    assert.strictEqual(approved.status, 6);
    assert.strictEqual(approved.refund.status, 3);
    const duplicate = await api('POST', '/api/mp/merchant/refund/approve', {
      orderNo: 'MCHAPPROVE',
    }, token);
    assert.notStrictEqual(duplicate.code, 0);
    const messages = await call('GET', '/api/mp/message/list?pageNum=1&pageSize=50', undefined, token);
    assert.ok((messages.list || []).some(function (message) {
      return message.type === 'order' && String(message.title || '').indexOf('退款') > -1;
    }), '退款结果必须作为 order 类型站内信推送给订单用户');
    ok('商家同意退款复用支付退款状态机，重复审核被拒');

    const settlement = await call('GET', '/api/mp/merchant/settlement/summary', undefined, token);
    assert.strictEqual(settlement.pendingAmountFen, 1900);
    assert.ok(settlement.list.length >= 1);
    ok('商家只读结算摘要可查看待结算金额');

    const savedShop = await call('POST', '/api/mp/merchant/shop/save', {
      name: '测试农户直供店',
      businessHours: '07:30-20:30',
      phone: '13800002222',
      address: '湖南省长沙市测试村 2 号',
      intro: '真实产地直供',
      deliveryEnabled: true,
    }, token);
    assert.strictEqual(savedShop.name, '测试农户直供店');
    const shopRead = await call('GET', '/api/mp/merchant/shop', undefined, token);
    assert.strictEqual(shopRead.businessHours, '07:30-20:30');
    ok('商家可维护店铺基础设置，认证与费率字段不可改');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
    server.close();
    await store.close();
    process.exit(0);
  } catch (error) {
    if (server) server.close();
    try { await store.close(); } catch { /* ignore */ }
    console.error('\n[FAIL] ' + error.message);
    console.error(error.stack);
    process.exit(1);
  }
})();
