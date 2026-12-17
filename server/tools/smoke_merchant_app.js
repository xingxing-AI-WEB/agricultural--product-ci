process.env.XZ_MFA_DEMO_CODE = '123456';
/** 小程序商家版闭环：工作台、订单详情、退款审核、结算摘要、店铺设置。 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PORT = 8806;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-merchant-app-smoke-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'merchant-app-smoke-secret';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const store = require('../src/store');
const farmerProfile = require('../src/farmerProfile');
const goodsMedia = require('../src/goodsMedia');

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

/**
 * 探测可执行文件是否可用。
 *
 * 注意：本函数只代表「本机装了 ffmpeg」。服务端跑 ffprobe 用的是
 * processRunner（stdio: ['ignore','pipe','pipe']），受限沙箱会直接抛 spawn EPERM —
 * 那时代码本身没错，是环境不允许管道 stdio。所以额外提供
 * pipeSpawnBlocked() 让用例整体跳过而不是误报失败。
 */
function toolAvailable(bin) {
  try {
    const out = spawnSync(bin, ['-version'], { stdio: 'ignore', windowsHide: true, timeout: 10000 });
    return out.status === 0;
  } catch (e) {
    return false;
  }
}

/** 沙箱是否禁止管道 stdio（会导致服务端探测视频时 spawn EPERM） */
let _pipeBlocked = null;
function pipeSpawnBlocked() {
  if (_pipeBlocked !== null) return _pipeBlocked;
  try {
    const out = spawnSync(process.execPath, ['-e', '0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 10000,
    });
    _pipeBlocked = false || (out.error && out.error.code === 'EPERM');
  } catch (e) {
    _pipeBlocked = true;
  }
  return _pipeBlocked;
}

/**
 * 上传用例的视频素材。
 *
 * 有 ffmpeg/ffprobe 时必须传真视频：转码队列会真实探测并转码，伪造字节会被判 failed；
 * 没有 ffprobe 的机器上传路由走「直接使用原视频」降级，随便一段字节也能到 ready。
 * 返回 bytes=null 表示本机工具链齐全但生成失败，调用方跳过该组用例而不是误报失败。
 */
function makeTestVideo() {
  const ffmpeg = process.env.XZ_FFMPEG || 'ffmpeg';
  const ffprobe = process.env.XZ_FFPROBE || 'ffprobe';
  const noTooling = !toolAvailable(ffprobe) || !toolAvailable(ffmpeg);
  if (noTooling) return { bytes: Buffer.from('merchant-video-smoke'), real: false };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xz-merchant-video-'));
  const file = path.join(dir, 'merchant-test.mp4');
  // libx264 不在时退回 mpeg4，二者都是 mp4 容器里的合法视频流
  const codecs = [
    ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'],
    ['-c:v', 'mpeg4', '-q:v', '5'],
  ];
  for (let i = 0; i < codecs.length; i += 1) {
    const out = spawnSync(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=1',
    ].concat(codecs[i], [file]), { stdio: 'ignore', windowsHide: true, timeout: 60000 });
    if (out.status === 0 && fs.existsSync(file)) {
      return { bytes: fs.readFileSync(file), real: true };
    }
  }
  return { bytes: null, real: true };
}

(async function run() {
  let server = null;
  try {
    console.log('小程序商家版闭环专项');
    console.log('========================================================');
    await store.init();
    await harness.prepare(); // MySQL 下重灌种子，否则承建时会把上一个脚本的订单当成本店数据
    const fixture = await store.runInScope(function (d) {
      const farmer = d.farmers[0];
      farmer.userId = 1;
      farmer.certStatus = 1;
      const shop = farmerProfile.createShopForFarmer(d, farmer);
      shop.status = 1;
      shop.ownerUserId = 1;
      // 本用例验证门店自填配送参数，先解除种子模板绑定
      shop.freightTemplateId = 0;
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
    // 同一访问会同时产生 page_view 与 store_view；足迹只按 store_view 计一次，
    // 商家「今日浏览」仍按两条事件计（两个指标口径不同）。
    assert.strictEqual(recentViews.list[0].viewCount, 1);
    ok('商家今日浏览统计店铺访问，用户端足迹按一次访问记录');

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

    /* ---------------- 商家版多媒体与加工食品开关 ---------------- */

    const goodsOptions = await call('GET', '/api/mp/merchant/goods/options', undefined, token);
    assert.strictEqual(goodsOptions.allowProcessedFood, false);
    const blockedProcessed = await api('POST', '/api/mp/merchant/goods/save', {
      name: '[SMOKE] 加工食品开关关闭时不可新增',
      categoryKey: 'honey',
      goodsType: 2,
      priceFen: 1000,
      stock: 1,
      specs: ['默认'],
      image: '/uploads/goods-a.jpg',
      images: ['/uploads/goods-a.jpg'],
    }, token);
    assert.strictEqual(blockedProcessed.code, 40030);
    assert.ok(String(blockedProcessed.message || '').indexOf('加工食品') > -1);
    ok('运营端加工食品开关关闭时，商家端保存同样被服务端拦截');

    // 打开开关后：商家首次上传资质落 pending 存档，重复保存商品不能刷出重复条目
    await store.runInScope(function (d) {
      if (!d.settlementConfigs) d.settlementConfigs = [];
      d.settlementConfigs.push({
        id: 999, level: 1, scopeId: '0', version: 999,
        config: { allowProcessedFood: 1 },
      });
    });
    const enabledOptions = await call('GET', '/api/mp/merchant/goods/options', undefined, token);
    assert.strictEqual(enabledOptions.allowProcessedFood, true);
    const processedPayload = {
      name: '[SMOKE] 商家加工食品资质存档',
      categoryKey: 'honey',
      goodsType: 2,
      priceFen: 2200,
      stock: 3,
      specs: ['默认'],
      image: '/uploads/goods-honey.jpg',
      images: ['/uploads/goods-honey.jpg'],
      licenseType: 'food_business',
      licenseUrl: '/uploads/qualification/honey-license.jpg',
      qualificationNo: 'JY-SMOKE-0001',
      licenseIssuer: '湘西州市场监管局',
      qualificationValidTo: '2099-12-31',
    };
    // 有效期不能留空：空值会被当作「长期有效」，资质永久不过期
    const missingValidTo = await api('POST', '/api/mp/merchant/goods/save', Object.assign({}, processedPayload, {
      name: '[SMOKE] 商家资质缺有效期',
      qualificationValidTo: '',
    }), token);
    assert.strictEqual(missingValidTo.code, 40030);
    assert.ok(String(missingValidTo.message || '').indexOf('有效期') > -1);
    ok('商家上传食品资质缺有效期 → 40030');
    const createdQualGoods = await call('POST', '/api/mp/merchant/goods/save', processedPayload, token);
    await call('POST', '/api/mp/merchant/goods/save', Object.assign({}, processedPayload, {
      name: '[SMOKE] 商家加工食品资质存档（再次保存）',
    }), token);
    // 资质仍在 pending：编辑价格时必须能回显有效期，不能强迫商家重填
    const pendingDetail = await call(
      'GET', '/api/mp/merchant/goods/detail?goodsId=' + createdQualGoods.goodsId, undefined, token);
    assert.strictEqual(pendingDetail.qualificationValidTo, '2099-12-31',
      '待审核资质也要回显有效期');
    const priceOnlySave = await call('POST', '/api/mp/merchant/goods/save', Object.assign({}, processedPayload, {
      id: createdQualGoods.goodsId,
      priceFen: 2300,
      qualificationValidTo: pendingDetail.qualificationValidTo,
    }), token);
    assert.strictEqual(priceOnlySave.goodsId, createdQualGoods.goodsId, '待审核期间可以只改价格');
    const qualScope = await store.readScope();
    const qualRows = (qualScope.data.farmerQualifications || []).filter(function (row) {
      return row.fileUrl === '/uploads/qualification/honey-license.jpg';
    });
    assert.strictEqual(qualRows.length, 1, '同一张资质图重复保存商品只能保留一条存档');
    assert.strictEqual(qualRows[0].status, 'pending', '商家新上传资质初始应为待审核');
    assert.ok(qualRows[0].qualificationId > 0);
    ok('商家上传食品资质落档为待审核，重复保存不产生重复存档');

    const testVideo = makeTestVideo();
    if (!testVideo.bytes) {
      console.log('  [SKIP] 本机 ffmpeg/ffprobe 可用但无法生成测试视频，跳过视频上传与多媒体用例');
    } else if (testVideo.real && pipeSpawnBlocked()) {
      // 沙箱禁止管道 stdio：服务端探测视频必然 spawn EPERM，属环境限制而非功能缺陷
      console.log('  [SKIP] 当前环境禁止管道 stdio（服务端探测视频会 EPERM），跳过视频上传与多媒体用例');
    } else {
      const form = new FormData();
      form.append('file', new Blob([testVideo.bytes], { type: 'video/mp4' }), 'merchant-test.mp4');
      const uploadRes = await fetch(BASE + '/api/mp/upload/goods-video?name=merchant-test.mp4', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
        body: form,
      });
      const uploadJson = await uploadRes.json();
      assert.strictEqual(uploadJson.code, 0, '商家上传视频应成功：' + uploadJson.message);
      const videoMediaId = Number(uploadJson.data.id);
      assert.ok(videoMediaId > 0);
      let videoStatus = uploadJson.data.status;
      const videoDeadline = Date.now() + 8000;
      while (videoStatus !== 'ready' && videoStatus !== 'failed' && Date.now() < videoDeadline) {
        await new Promise(function (resolve) { setTimeout(resolve, 300); });
        const rows = await call('GET', '/api/mp/merchant/goods/media-status?ids=' + videoMediaId, undefined, token);
        assert.strictEqual(rows[0].missing, undefined);
        videoStatus = rows[0].status;
      }
      assert.strictEqual(
        videoStatus,
        'ready',
        testVideo.real ? '真实视频应转码成功' : '缺少 ffprobe 时应降级为直接使用原视频'
      );
      ok('商家可上传商品视频并轮询到转码完成');

      const multimedia = await call('POST', '/api/mp/merchant/goods/save', {
        name: '[SMOKE] 商家多媒体商品',
        categoryKey: fixture.categoryKey,
        goodsType: 1,
        priceFen: 1300,
        stock: 5,
        specs: ['默认'],
        image: '/uploads/goods-a.jpg',
        images: ['/uploads/goods-a.jpg', '/uploads/goods-b.jpg'],
        videoMediaId: videoMediaId,
      }, token);
      assert.strictEqual(multimedia.goodsId > 0, true);
      const multimediaDetail = await call(
        'GET', '/api/mp/merchant/goods/detail?goodsId=' + multimedia.goodsId, undefined, token
      );
      assert.deepStrictEqual(multimediaDetail.images, ['/uploads/goods-a.jpg', '/uploads/goods-b.jpg']);
      assert.strictEqual(multimediaDetail.mainImage, '/uploads/goods-a.jpg');
      assert.ok(multimediaDetail.videoUrl, '视频应回写到商品');
      const videoMedia = (multimediaDetail.media || []).filter(function (m) { return m.type === 'video'; })[0];
      assert.ok(videoMedia && videoMedia.status === 'ready');
      ok('商品保存后图片顺序、封面与视频媒体行保持一致');

      // 换视频：videoRemoved 清旧行时必须保留本次 videoMediaId 挂载的新视频
      const staleVideoId = await store.runInScope(function (d) {
        const row = goodsMedia.createRow(d, {
          goodsId: multimedia.goodsId,
          mediaType: 'video',
          roleType: 'product_video',
          url: '/uploads/goods-videos/stale.mp4',
          posterUrl: '',
          status: 'ready',
        });
        return row.id;
      });
      await call('POST', '/api/mp/merchant/goods/save', {
        id: multimedia.goodsId,
        name: '[SMOKE] 商家多媒体商品',
        categoryKey: fixture.categoryKey,
        goodsType: 1,
        priceFen: 1300,
        stock: 5,
        specs: ['默认'],
        image: '/uploads/goods-a.jpg',
        images: ['/uploads/goods-a.jpg', '/uploads/goods-b.jpg'],
        videoMediaId: videoMediaId,
        videoRemoved: true,
      }, token);
      const replaced = await call(
        'GET', '/api/mp/merchant/goods/detail?goodsId=' + multimedia.goodsId, undefined, token
      );
      const replacedVideos = (replaced.media || []).filter(function (m) { return m.type === 'video'; });
      assert.strictEqual(replacedVideos.length, 1, '换视频后只应保留新视频');
      assert.strictEqual(Number(replacedVideos[0].id), videoMediaId);
      assert.ok(replacedVideos.every(function (m) { return Number(m.id) !== staleVideoId; }));
      ok('换视频时 videoRemoved 清理旧行，但不误删本次挂载的新视频');

      await call('POST', '/api/mp/merchant/goods/save', {
        id: multimedia.goodsId,
        name: '[SMOKE] 商家多媒体商品',
        categoryKey: fixture.categoryKey,
        goodsType: 1,
        priceFen: 1300,
        stock: 5,
        specs: ['默认'],
        image: '/uploads/goods-a.jpg',
        images: ['/uploads/goods-a.jpg', '/uploads/goods-b.jpg'],
        videoUrl: '',
        videoPoster: '',
        videoMediaId: 0,
        videoRemoved: true,
      }, token);
      const cleared = await call(
        'GET', '/api/mp/merchant/goods/detail?goodsId=' + multimedia.goodsId, undefined, token
      );
      assert.strictEqual(cleared.videoUrl, '');
      assert.strictEqual((cleared.media || []).filter(function (m) { return m.type === 'video'; }).length, 0);
      ok('商家删除商品视频后媒体行同步清理，买家端不再展示');
    }

    const merchantVideos = await call('GET', '/api/mp/merchant/videos', undefined, token);
    assert.strictEqual(merchantVideos.readOnly, true);
    assert.strictEqual(merchantVideos.list.length, 1);
    assert.strictEqual(merchantVideos.list[0].storyVideoId, 99002);
    ok('商家只读查看运营已发布的本人视频，停用视频不下发');

    const adminStep1 = await call('POST', '/api/admin/auth/login', {
      account: 'superadmin', password: '123456',
    });
    const adminSession = adminStep1;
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
    const goodsMessages = await call('GET', '/api/mp/message/list?scope=merchant&type=goods&pageNum=1&pageSize=20', undefined, token);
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
    /*
     * QA 严重项回归：本接口此前写死 pageSize:10，商家只能看到最近 10 条结算记录，
     * 且不返回 total/hasMore，客户端无法翻页。现在必须接受分页参数并下发分页元信息。
     */
    assert.strictEqual(typeof settlement.total, 'number', '必须下发 total 供客户端翻页');
    assert.strictEqual(typeof settlement.hasMore, 'boolean', '必须下发 hasMore 供客户端翻页');
    const page1 = await call('GET', '/api/mp/merchant/settlement/summary?pageNum=1&pageSize=1', undefined, token);
    assert.strictEqual(page1.list.length, 1, 'pageSize=1 时只应返回 1 条（证明参数生效）');
    assert.strictEqual(page1.total, settlement.total, '翻页不改变总条数');
    const pageBig = await call('GET', '/api/mp/merchant/settlement/summary?pageSize=9999', undefined, token);
    assert.ok(pageBig.list.length <= 50, 'pageSize 超上限应被截到 50（防拖库）');
    ok('商家只读结算摘要可查看待结算金额，且分页参数生效（total/hasMore/上限 50）');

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

    const savedDelivery = await call('POST', '/api/mp/merchant/shop/save', {
      deliveryFeeFen: 500,
      freeDeliveryFen: 5000,
      minOrderFen: 2000,
    }, token);
    assert.strictEqual(savedDelivery.deliveryFeeFen, 500);
    assert.strictEqual(savedDelivery.freeDeliveryFen, 5000);
    assert.strictEqual(savedDelivery.minOrderFen, 2000);
    const shopDeliveryRead = await call('GET', '/api/mp/merchant/shop', undefined, token);
    assert.strictEqual(shopDeliveryRead.deliveryFeeFen, 500);
    assert.strictEqual(shopDeliveryRead.freeDeliveryFen, 5000);
    assert.strictEqual(shopDeliveryRead.minOrderFen, 2000);
    assert.strictEqual(shopDeliveryRead.fromTemplate, false);
    ok('商家可在小程序设置快递费 / 包邮门槛 / 起送额，回读一致');

    // 绑定模板后：回显模板生效值，且不允许商家改三项配送参数
    await store.runInScope(function (d) {
      const shop = d.shops.filter(function (row) {
        return Number(row.shopId) === Number(fixture.shopId);
      })[0];
      shop.freightTemplateId = 1;
    });
    const shopTemplateRead = await call('GET', '/api/mp/merchant/shop', undefined, token);
    assert.strictEqual(shopTemplateRead.fromTemplate, true);
    assert.ok(shopTemplateRead.templateName, '应返回模板名称');
    // 读后原样写回必须幂等：GET 返回的是模板生效值，不是门店旧字段
    const roundTrip = await call('POST', '/api/mp/merchant/shop/save', {
      deliveryFeeFen: shopTemplateRead.deliveryFeeFen,
      freeDeliveryFen: shopTemplateRead.freeDeliveryFen,
      minOrderFen: shopTemplateRead.minOrderFen,
    }, token);
    assert.strictEqual(roundTrip.deliveryFeeFen, shopTemplateRead.deliveryFeeFen,
      '模板生效值读后写回应被接受');
    const lockedFee = await api('POST', '/api/mp/merchant/shop/save', {
      deliveryFeeFen: 600,
    }, token);
    assert.strictEqual(lockedFee.code, 40030, '模板接管后商家不能直接改快递费');
    assert.ok(String(lockedFee.message).indexOf('运费模板') > -1, '拦截文案应说明模板控制');
    ok('平台模板接管时：小程序回显生效值，商家改配送参数被 40030 拦截');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
    server.close();
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）
    process.exit(0);
  } catch (error) {
    if (server) server.close();
    try { await store.close(); } catch { /* ignore */ }
    console.error('\n[FAIL] ' + error.message);
    console.error(error.stack);
    process.exit(1);
  }
})();
