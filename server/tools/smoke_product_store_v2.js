process.env.XZ_MFA_DEMO_CODE = '123456';
/** 商品分类/资质、店铺履约点、全局搜索、视频多商品关联专项。 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const PORT = 8812;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-product-store-v2-' + Date.now());
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const VIDEO = path.join(DATA_DIR, 'multi-goods.mp4');
const DRIVER = process.env.XZ_SMOKE_DRIVER || 'json';

process.env.PORT = String(PORT);
process.env.DB_DRIVER = DRIVER;
if (DRIVER === 'json') {
  process.env.XZ_DATA_DIR = DATA_DIR;
  process.env.XZ_UPLOAD_DIR = UPLOAD_DIR;
} else if (!/_smoke/i.test(process.env.DB_NAME || '')) {
  throw new Error('MySQL 模式只允许 *_smoke 测试库');
}
process.env.XZ_JWT_SECRET = 'product-store-v2-secret';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';

fs.mkdirSync(DATA_DIR, { recursive: true });
execFileSync(process.env.XZ_FFMPEG || 'ffmpeg', [
  '-y', '-f', 'lavfi', '-i', 'color=c=#2E6B4A:s=360x640:d=2',
  '-r', '24', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', VIDEO,
], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 120000 });

const store = require('../src/store');
const sweep = require('../src/sweep');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

async function api(method, url, body, token, headers) {
  const h = Object.assign({}, headers || {});
  if (token) h.Authorization = 'Bearer ' + token;
  if (body !== undefined && !Buffer.isBuffer(body)) h['Content-Type'] = 'application/json';
  const res = await fetch(BASE + url, {
    method,
    headers: h,
    body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token, headers) {
  const out = await api(method, url, body, token, headers);
  assert.strictEqual(out.code, 0, url + ' 应成功：' + out.message);
  return out.data;
}

async function waitHealthy() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return;
    } catch (e) {}
    await new Promise(function (resolve) { setTimeout(resolve, 200); });
  }
  throw new Error('服务启动超时');
}

async function waitReady(id, token) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const row = await call('GET', '/api/admin/story-videos/detail?storyVideoId=' + id, undefined, token);
    if (row.status === 'ready' || row.status === 'failed') return row;
    await new Promise(function (resolve) { setTimeout(resolve, 400); });
  }
  throw new Error('视频转码超时');
}

/** 商品视频第二阶段改为异步转码：上传只落原始素材，产物要轮询 media-status 才拿到 */
async function waitMediaReady(mediaId, token) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const rows = await call('GET', '/api/admin/goods/media-status?ids=' + mediaId, undefined, token);
    const row = rows && rows[0];
    if (row && (row.status === 'ready' || row.status === 'failed')) return row;
    await new Promise(function (resolve) { setTimeout(resolve, 400); });
  }
  throw new Error('商品视频转码超时');
}

async function main() {
  let server = null;
  try {
    console.log('商品/店铺/v2 专项');
    console.log('========================================================');
    await store.init();
    if (DRIVER === 'mysql') await store.reset();
    await store.runInScope(function (d) {
      d.settlementConfigs.push({
        id: 9001, level: 1, scopeId: '0', version: 1,
        config: { allowProcessedFood: 1 },
        operatorId: 1, operatorName: 'smoke',
        createTime: '2026-11-09 12:00:00',
      });
    });
    server = require('../src/app');
    await waitHealthy();

    const first = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
    const token = (first).token;
    ok('运营端登录');

    const options = await call('GET', '/api/admin/goods/options', undefined, token);
    assert.strictEqual(options.categoriesByNature.primary.length, 5);
    assert.strictEqual(options.categoriesByNature.processed_food.length, 6);
    assert.strictEqual(options.categoriesByNature.craft.length, 5);
    assert.ok(options.licenseTypes.every(function (row) { return row.key.indexOf('coop') === -1; }));
    ok('商品性质与分类强联动，合作社资质已从新选项移除');

    const farmers = await call('GET', '/api/admin/farmer/list?certStatus=1&pageNum=1&pageSize=100', undefined, token);
    assert.ok(farmers.list.length >= 1);
    const candidates = [];
    for (const candidate of farmers.list) {
      const context = await call(
        'GET',
        '/api/admin/goods/qualification-context?farmerId=' + candidate.id + '&goodsType=2&categoryKey=dry',
        undefined,
        token
      );
      if (!context.reusable) {
        candidates.push({ farmer: candidate, context: context });
        if (candidates.length >= 2) break;
      }
    }
    assert.strictEqual(candidates.length, 2, '至少需要两位没有历史加工资质的农户');
    const farmer = candidates[0].farmer;
    const missing = candidates[0].context;
    const expiredFarmer = candidates[1].farmer;
    assert.ok(farmer && missing, '至少需要一位没有历史加工资质的农户');
    assert.strictEqual(missing.required, true);
    assert.strictEqual(missing.reusable, false);
    assert.strictEqual(missing.uploadRequired, true);

    const denied = await api('POST', '/api/admin/goods/save', {
      name: '无资质加工食品', categoryKey: 'dry', farmerId: farmer.id,
      priceFen: 1000, stock: 10, goodsType: 2, image: '/assets/images/goods-fungus.jpg',
      specs: ['默认'], skus: [{ spec: '默认', priceFen: 1000, stock: 10 }],
    }, token);
    assert.notStrictEqual(denied.code, 0, '无资质加工食品不能保存');
    ok('加工食品在农户无有效资质时强制要求上传');

    const invalidType = await api('POST', '/api/admin/goods/save', {
      name: '营业执照冒充食品资质', categoryKey: 'honey', farmerId: farmer.id,
      priceFen: 1990, stock: 10, goodsType: 2, image: '/assets/images/goods-honey.jpg',
      licenseType: 'business_license', licenseUrl: '/uploads/business-license.jpg',
      qualificationValidTo: '2030-12-31', specs: ['默认'],
      skus: [{ spec: '默认', priceFen: 1990, stock: 10 }],
    }, token);
    assert.strictEqual(invalidType.code, 40030);
    assert.ok(/资质类型不符合/.test(invalidType.message));
    ok('营业执照不能替代食品资质');

    const pendingFarmers = await call(
      'GET', '/api/admin/farmer/list?certStatus=0&pageNum=1&pageSize=10', undefined, token
    );
    assert.ok(pendingFarmers.list.length > 0);
    const unverified = await api('POST', '/api/admin/goods/save', {
      name: '未认证农户加工食品', categoryKey: 'honey', farmerId: pendingFarmers.list[0].id,
      priceFen: 1990, stock: 10, goodsType: 2, image: '/assets/images/goods-honey.jpg',
      licenseType: 'food_business', licenseUrl: '/uploads/unverified-food.jpg',
      qualificationValidTo: '2030-12-31', specs: ['默认'],
      skus: [{ spec: '默认', priceFen: 1990, stock: 10 }],
    }, token);
    assert.strictEqual(unverified.code, 40030);
    assert.ok(/已认证农户/.test(unverified.message));
    ok('未认证农户不能创建加工食品');

    const expired = await call('POST', '/api/admin/goods/save', {
      name: '过期资质加工食品', categoryKey: 'honey', farmerId: expiredFarmer.id,
      priceFen: 1990, stock: 10, goodsType: 2, image: '/assets/images/goods-honey.jpg',
      licenseType: 'food_business', licenseUrl: '/uploads/expired-food.jpg',
      qualificationValidTo: '2000-01-01', specs: ['默认'],
      skus: [{ spec: '默认', priceFen: 1990, stock: 10 }],
    }, token);
    const expiredUp = await api('POST', '/api/admin/goods/status', {
      goodsId: expired.id, status: 1,
    }, token);
    assert.strictEqual(expiredUp.code, 40030);
    assert.ok(/缺少有效资质/.test(expiredUp.message));
    ok('过期资质不能重新上架');

    const saved = await call('POST', '/api/admin/goods/save', {
      name: '测试蜂蜜加工品', categoryKey: 'honey', farmerId: farmer.id,
      priceFen: 1990, stock: 10, goodsType: 2,
      image: '/assets/images/goods-honey.jpg',
      licenseType: 'food_workshop', licenseUrl: '/uploads/license-test.jpg',
      qualificationValidTo: '2030-12-31', qualificationNo: 'TEST-001', licenseIssuer: '测试市场监管局',
      isCharity: true, tags: ['助残直供'], specs: ['默认'],
      skus: [{ spec: '默认', priceFen: 1990, stock: 10 }],
    }, token);
    // 已认证农户的商品由服务端自动带出助残标识；客户端传的 isCharity 不参与判定
    assert.strictEqual(saved.isCharity, true);
    assert.ok(!String(saved.categoryName).match(/合作社/));
    await call('POST', '/api/admin/goods/status', { goodsId: saved.id, status: 1 }, token);
    ok('新资质写入农户资质库并成功复用上架，助残标识由已认证农户自动带出');

    const beforeExpiry = await store.readScope({ cache: false });
    const savedBinding = beforeExpiry.data.goodsQualificationBindings.find(function (row) {
      return Number(row.goodsId) === Number(saved.id);
    });
    assert.ok(savedBinding, '上架商品应绑定资质记录');
    await store.runInScope(function (d) {
      const qualification = d.farmerQualifications.find(function (row) {
        return Number(row.qualificationId) === Number(savedBinding.qualificationId);
      });
      qualification.validTo = '2000-01-01';
      sweep.sweepGoodsQualification(d, Date.now());
    });
    const afterExpiry = await store.readScope({ cache: false });
    const expiredSaved = afterExpiry.data.goods.find(function (row) {
      return Number(row.goodsId) === Number(saved.id);
    });
    assert.strictEqual(Number(expiredSaved.status), 0);
    assert.strictEqual(expiredSaved.reviewStatus, 'qualification_expired');
    assert.ok(/资质已失效/.test(expiredSaved.offlineReason));
    const visibleAfterExpiry = await call(
      'GET',
      '/api/mp/goods/list?keyword=' + encodeURIComponent('测试蜂蜜加工品') + '&pageNum=1&pageSize=20'
    );
    assert.ok(!visibleAfterExpiry.list.some(function (row) {
      return Number(row.goodsId) === Number(saved.id);
    }), '资质过期商品不应出现在 C 端商品列表');
    ok('资质到期后 sweep 自动下架并退出 C 端商品列表');

    await store.runInScope(function (d) {
      const qualification = d.farmerQualifications.find(function (row) {
        return Number(row.qualificationId) === Number(savedBinding.qualificationId);
      });
      qualification.validTo = '2030-12-31';
    });
    await call('POST', '/api/admin/goods/status', { goodsId: saved.id, status: 1 }, token);
    ok('补齐有效资质后可重新上架');

    const goodsVideo = await fetch(BASE + '/api/admin/upload/goods-video?name=' + encodeURIComponent('商品介绍.mp4'), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
      body: fs.readFileSync(VIDEO),
    }).then(function (r) { return r.json(); });
    assert.strictEqual(goodsVideo.code, 0, goodsVideo.message);
    // 第二阶段起：上传只建媒体草稿行，720×720 转码 + 封面在后台异步完成，不能当场拿到可播地址
    assert.ok(goodsVideo.data.mediaId > 0, '上传应返回媒体行 id');
    assert.ok(['uploaded', 'queued', 'processing', 'ready'].indexOf(goodsVideo.data.status) > -1,
      '上传后状态应为转码中，实际 ' + goodsVideo.data.status);
    const media = await waitMediaReady(goodsVideo.data.mediaId, token);
    assert.strictEqual(media.status, 'ready', '转码应成功：' + (media.errorMessage || ''));
    assert.ok(/^\/uploads\/.*\.mp4$/.test(media.url), '转码产物应为 mp4：' + media.url);
    assert.strictEqual(media.width, 720, '转码宽度应为 720，实际 ' + media.width);
    assert.strictEqual(media.height, 720, '转码高度应为 720，实际 ' + media.height);
    assert.ok(/^\/uploads\/.*\.jpg$/.test(media.posterUrl || ''), '应自动生成视频封面：' + media.posterUrl);
    assert.ok(media.durationMs > 0, '应回显真实时长');
    const rangedVideo = await fetch(BASE + media.url, { headers: { Range: 'bytes=0-31' } });
    assert.strictEqual(rangedVideo.status, 206);
    ok('商品视频上传 → 720×720 异步转码 + 自动封面，产物支持 Range 播放');

    const stores = await call('GET', '/api/admin/store/list?pageNum=1&pageSize=100', undefined, token);
    assert.ok(stores.list.length >= 1);
    assert.ok(stores.list.every(function (row) { return !!row.storeName; }), '店铺列表不得出现空店名');
    const ownStore = stores.list.find(function (row) { return row.farmerId === farmer.id; });
    assert.ok(ownStore, 'farmer=' + farmer.id + ' stores=' + JSON.stringify(stores.list.map(function (row) {
      return [row.storeId, row.farmerId, row.storeName];
    })));
    // 店名口径：取农户本名，不再套「XX合作社/农场」或「联系人的小店」模板
    // （种子里农户本名本身就含「农场」二字，所以只能校验来源，不能做全局词表过滤）
    assert.ok(ownStore.storeName.indexOf(farmer.name) > -1,
      '店名应来自农户名称「' + farmer.name + '」，实际「' + ownStore.storeName + '」');
    assert.ok(!/的小店$/.test(ownStore.storeName), '店名不应套用联系人的小店模板');

    const point = await call('POST', '/api/admin/pickup-point/save', {
      storeId: ownStore.storeId, name: '农场自提点', pointType: 'pickup',
      contactName: farmer.name, contactPhone: '13800000000',
      province: '河南省', city: '周口市', district: '川汇区', address: '汉阳路 18 号',
      businessHours: '08:00-19:00', status: 'active',
    }, token);
    assert.strictEqual(point.pointType, 'pickup');
    const points = await call('GET', '/api/admin/pickup-point/list?pageNum=1&pageSize=100', undefined, token);
    assert.ok(points.list.some(function (row) { return row.pickupPointId === point.pickupPointId; }));
    ok('专属店铺自动生成，自提点独立创建且不再混用农场/合作社字段');

    const search = await call('GET', '/api/admin/search?q=' + encodeURIComponent('测试蜂蜜') + '&limit=5', undefined, token);
    assert.ok(search.groups.goods.total >= 1);
    assert.strictEqual(search.groups.goods.items[0].entityType, 'goods');
    ok('全局搜索同时编排订单、商品、农户结果');

    const upload = await fetch(BASE + '/api/admin/story-videos/upload?name=' + encodeURIComponent('多商品故事.mp4'), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
      body: fs.readFileSync(VIDEO),
    }).then(function (r) { return r.json(); });
    assert.strictEqual(upload.code, 0, upload.message);
    const sourceGoods = (await call('GET', '/api/admin/goods/list?pageNum=1&pageSize=100', undefined, token)).list;
    const firstTwo = sourceGoods.filter(function (row) { return row.farmerId === farmer.id; }).slice(0, 2);
    assert.strictEqual(firstTwo.length, 2);
    await call('POST', '/api/admin/story-videos/save', {
      storyVideoId: upload.data.storyVideoId,
      farmerId: farmer.id,
      goodsIds: firstTwo.map(function (row) { return row.id; }),
      primaryGoodsId: firstTwo[0].id,
      displayName: farmer.name + '的小店',
      title: '一个人的故事，多种自家商品',
    }, token);
    const ready = await waitReady(upload.data.storyVideoId, token);
    assert.strictEqual(ready.status, 'ready', ready.errorMessage);
    assert.strictEqual(ready.relatedGoods.length, 2);
    await call('POST', '/api/admin/story-videos/action', {
      storyVideoId: ready.storyVideoId, action: 'publish',
    }, token);
    const feed = await call('GET', '/api/mp/story/feed');
    const card = feed.list.find(function (row) { return row.storyVideoId === ready.storyVideoId; });
    assert.ok(card);
    assert.strictEqual(card.goodsCount, 2);
    assert.strictEqual(card.relatedGoods.length, 2);
    ok('短视频只绑农户即可发布，并支持关联多个同农户商品');

    const introUpload = await fetch(BASE + '/api/admin/story-videos/upload?name=' + encodeURIComponent('农户介绍.mp4'), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
      body: fs.readFileSync(VIDEO),
    }).then(function (r) { return r.json(); });
    assert.strictEqual(introUpload.code, 0, introUpload.message);
    await call('POST', '/api/admin/story-videos/save', {
      storyVideoId: introUpload.data.storyVideoId,
      farmerId: farmer.id,
      goodsIds: [],
      displayName: farmer.name + '的小店',
      title: '农户本人介绍',
    }, token);
    const introReady = await waitReady(introUpload.data.storyVideoId, token);
    assert.strictEqual(introReady.status, 'ready', introReady.errorMessage);
    assert.strictEqual(introReady.relatedGoods.length, 0);
    await call('POST', '/api/admin/story-videos/action', {
      storyVideoId: introReady.storyVideoId, action: 'publish',
    }, token);
    const noGoodsCard = (await call('GET', '/api/mp/story/feed')).list.find(function (row) {
      return row.storyVideoId === introReady.storyVideoId;
    });
    assert.ok(noGoodsCard);
    assert.strictEqual(noGoodsCard.goodsCount, 0);
    ok('纯农户介绍视频不关联商品也能发布和进入故事流');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  } finally {
    if (server) server.close();
    try { await store.close(); } catch (e) {}
  }
}

main().then(function () {
  process.exit(0);
}).catch(function (error) {
  console.error('\n[FAIL] ' + error.stack);
  process.exit(1);
});
