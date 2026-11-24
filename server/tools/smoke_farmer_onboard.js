process.env.XZ_MFA_DEMO_CODE = '123456';
process.env.XZ_PAY_MODE = 'mock';
/**
 * 多租户农户入驻自测（2026-11-06）
 *
 * 验证阶段 1 的三条底线：
 *   ① 两个不同微信用户提交认证 → 两条 farmers，互不覆盖
 *   ② 运营审核通过 → 各自建 shops，shopId 不同
 *   ③ 认证通过后各自能读到自己的认证档案（userId 绑定没有丢）
 *
 * 用法：node tools/smoke_farmer_onboard.js
 * 只跑 JSON 临时目录，不碰开发库/MySQL。
 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8792;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-onboard-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'onboard-secret';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

require(path.join(__dirname, '..', 'src', 'app.js'));
const store = require(path.join(__dirname, '..', 'src', 'store.js'));

let passed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }

async function request(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method: method,
    headers: Object.assign(
      { 'Content-Type': 'application/json' },
      token ? { Authorization: 'Bearer ' + token } : {}
    ),
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  return res.json();
}

async function call(method, url, body, token) {
  const r = await request(method, url, body, token);
  if (r.code !== 0) throw new Error(url + ' 应成功，实际：' + r.message + '（' + r.code + '）');
  return r.data;
}

function certBody(name, phone, disabilityType, level) {
  return {
    name: name,
    contactName: name.slice(0, 2),
    phone: phone,
    region: ['湖南省', '湘西州', '十八洞村'],
    regionText: '湖南省 湘西州 十八洞村',
    disabilityType: disabilityType,
    disabilityLevel: level,
    materials: [
      { type: 'id_card_front', name: '身份证正面.jpg' },
      { type: 'id_card_back', name: '身份证反面.jpg' },
      { type: 'disability_card', name: '残疾人证.jpg' },
    ],
    agreed: true,
  };
}

(async function run() {
  try {
    await new Promise(function (r) { setTimeout(r, 800); });
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言

    // 演示模式默认固定 openid；multi: 前缀才会按 code 生成不同用户
    const a = await call('POST', '/api/mp/auth/login', { code: 'multi:onboard-user-a' });
    const b = await call('POST', '/api/mp/auth/login', { code: 'multi:onboard-user-b' });
    assert.notStrictEqual(a.token, b.token, '两个用户应有不同 token');

    const beforeA = await call('GET', '/api/mp/farmer/cert', null, a.token);
    assert.strictEqual(beforeA.certStatus, -1, 'A 初始未入驻');
    assert.strictEqual(beforeA.name, '', '新用户不能看到演示农户的资料');
    const merchantBeforeA = await call('GET', '/api/mp/merchant/context', null, a.token);
    assert.strictEqual(merchantBeforeA.state, 'not_applied', '未提交入驻时商家状态必须是 not_applied');
    assert.strictEqual(merchantBeforeA.canSwitch, false, '未提交入驻时不能切换商家版');
    ok('用户 A/B 登录成功，初始均为未入驻');

    const certA = await call('POST', '/api/mp/farmer/cert/submit',
      certBody('老王蜂蜜', '13800001001', '肢体残疾', 2), a.token);
    const certB = await call('POST', '/api/mp/farmer/cert/submit',
      certBody('张宝元小女儿', '13800001002', '听力障碍', 3), b.token);
    assert.ok(certA.farmerId && certB.farmerId, '两位农户都应有 farmerId');
    assert.notStrictEqual(certA.farmerId, certB.farmerId, '两个用户不能落到同一个 farmerId');
    assert.strictEqual(certA.disabilityText, '肢体2级', '残疾展示应为「肢体2级」');
    assert.strictEqual(certB.disabilityText, '听力3级', '残疾展示应为「听力3级」');
    ok('两人分别提交：farmerId ' + certA.farmerId + ' / ' + certB.farmerId + '（互不覆盖）');

    const step1 = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
    const admin = step1;
    const pending = await call('GET', '/api/admin/farmer/list?certStatus=0&pageNum=1&pageSize=50', null, admin.token);
    const names = pending.list.map(function (f) { return f.name; });
    assert.ok(names.indexOf('老王蜂蜜') > -1 && names.indexOf('张宝元小女儿') > -1,
      '运营端待审核列表应同时出现两位申请人');
    ok('运营端待审核列表同时出现两人（共 ' + pending.total + ' 条待审核）');

    // 列表必须下发实际材料类型：前端据此只拉存在的材料，避免逐类 41001 toast
    const pendingA = pending.list.filter(function (f) { return f.name === '老王蜂蜜'; })[0];
    assert.ok(pendingA && Array.isArray(pendingA.materialTypes), '农户列表应下发 materialTypes');
    assert.deepStrictEqual(pendingA.materialTypes.slice().sort(),
      ['disability_card', 'id_card_back', 'id_card_front'].sort(),
      'materialTypes 应只包含实际上传的三类材料');
    ok('农户列表 materialTypes：' + pendingA.materialTypes.join('/') + '（不再盲拉全部类型）');

    const auditA = await call('POST', '/api/admin/farmer/audit',
      { farmerId: certA.farmerId, result: 1 }, admin.token);
    const auditB = await call('POST', '/api/admin/farmer/audit',
      { farmerId: certB.farmerId, result: 1 }, admin.token);
    assert.ok(auditA.shopId > 0 && auditB.shopId > 0, '审核通过应各自建店');
    assert.notStrictEqual(auditA.shopId, auditB.shopId, '两家店不能是同一个 shopId');
    ok('审核通过自动建店：shopId ' + auditA.shopId + ' / ' + auditB.shopId);

    const afterA = await call('GET', '/api/mp/farmer/cert', null, a.token);
    const afterB = await call('GET', '/api/mp/farmer/cert', null, b.token);
    assert.strictEqual(afterA.certStatus, 1, 'A 审核后已认证');
    assert.strictEqual(afterB.certStatus, 1, 'B 审核后已认证');
    assert.strictEqual(afterA.name, '老王蜂蜜', 'A 不能读到 B 的资料');
    assert.strictEqual(afterB.name, '张宝元小女儿', 'B 不能读到 A 的资料');
    ok('审核后各自回到自己的档案：' + afterA.name + ' / ' + afterB.name);

    /*
     * 入驻审核结果必须进消息中心：
     *   - 申请人平时看「我的 → 消息中心」（scope=user），审核时还没进商家端；
     *   - 认证通过后商家工作台（scope=merchant）也能看到同一条结果。
     */
    const certMsgUser = await call('GET', '/api/mp/message/list?scope=user&type=cert', null, a.token);
    assert.ok((certMsgUser.list || []).some(function (m) {
      return String(m.title).indexOf('入驻审核已通过') > -1;
    }), '审核通过应通知申请人的普通消息中心');
    const certMsgMerchant = await call('GET', '/api/mp/message/list?scope=merchant&type=cert', null, a.token);
    assert.ok((certMsgMerchant.list || []).some(function (m) {
      return String(m.title).indexOf('入驻审核已通过') > -1;
    }), '审核通过应同时出现在商家消息中心');
    ok('入驻审核通过 → 申请人消息中心 + 商家消息各一条');

    // 驳回分支：直接走审核结果函数，验证标题/原因/双端都写入
    const sharedAdmin = require(path.join(__dirname, '..', 'src', 'routes', 'admin', '_shared.js'));
    const rejectD = { messages: [], seq: {}, farmers: [], farmerMaterials: [], farmerSelf: {} };
    const rejectMeta = { farmerId: 99001, certStatus: 0, materials: [], auditTime: 0 };
    const rejectRow = { farmerId: 99001, userId: 99001, name: '驳回测试农户', certStatus: 0 };
    sharedAdmin.applyCertResult(rejectD, {
      row: rejectRow, isSelf: false, certStatus: 0, meta: rejectMeta, materials: [],
    }, 2, '身份证照片不清晰', { adminId: 1, name: '测试运营' });
    const rejectMsgs = (rejectD.messages || []).filter(function (m) { return Number(m.userId) === 99001; });
    assert.strictEqual(rejectMsgs.length, 2, '驳回应同时写 user / merchant 两条消息');
    assert.ok(rejectMsgs.every(function (m) {
      return String(m.title).indexOf('入驻审核未通过') > -1 &&
        String(m.content).indexOf('身份证照片不清晰') > -1;
    }), '驳回消息标题与原因应完整');
    assert.deepStrictEqual(rejectMsgs.map(function (m) { return m.scope; }).sort(), ['merchant', 'user']);
    ok('入驻审核驳回 → 双端消息带驳回原因');

    const sc = await store.readScope();
    const rowA = sc.data.farmers.filter(function (f) { return Number(f.userId) === Number(beforeA.userId || 0); })[0];
    // beforeA 不一定下发 userId；改用 farmerId 精确核对
    const dbA = sc.data.farmers.filter(function (f) { return Number(f.farmerId) === Number(certA.farmerId); })[0];
    const dbB = sc.data.farmers.filter(function (f) { return Number(f.farmerId) === Number(certB.farmerId); })[0];
    assert.ok(Number(dbA.userId) > 0 && Number(dbB.userId) > 0, '两条 farmers 都应绑定 userId');
    assert.notStrictEqual(Number(dbA.userId), Number(dbB.userId), '两条 farmers 的 userId 不能相同');
    const shopA = sc.data.shops.filter(function (s) { return Number(s.farmerId) === Number(certA.farmerId); })[0];
    const shopB = sc.data.shops.filter(function (s) { return Number(s.farmerId) === Number(certB.farmerId); })[0];
    assert.ok(shopA && shopB, '两家农户都应有对应门店');
    assert.strictEqual(Number(shopA.farmerId), Number(certA.farmerId), '门店 farmerId 必须回指农户');
    ok('库内核对：两条 farmers 各自 userId，门店 farmerId 一一对应');

    /*
     * 店名 = 入驻时填的「店铺名称」。
     * 旧规则取联系人姓名拼「X的小店」，于是「星云卖瓜 / 肖作龙」审核通过后
     * 店里挂成「肖作龙的小店」，商家自己起的名字被丢掉了。
     */
    assert.strictEqual(String(shopA.name), '老王蜂蜜', '店名应取入驻填写的店铺名称：' + shopA.name);
    assert.strictEqual(String(shopB.name), '张宝元小女儿', '店名应取入驻填写的店铺名称：' + shopB.name);
    const storeRowA = (sc.data.farmerStores || []).filter(function (s) {
      return Number(s.farmerId) === Number(certA.farmerId);
    })[0];
    assert.ok(storeRowA, '审核通过应有 farmerStores 记录');
    assert.strictEqual(String(storeRowA.storeName), '老王蜂蜜',
      '运营端店铺名应与门店一致：' + storeRowA.storeName);
    ok('店名取「店铺名称」：' + shopA.name + ' / ' + shopB.name + '（不再是「老王的小店」）');

    // 1105：关爱即自动收藏，我的页读 /farmer/following
    const cared = await call('POST', '/api/mp/care', { farmerId: certB.farmerId }, a.token);
    assert.strictEqual(cared.followed, true, '关爱应自动关注');
    const following = await call('GET', '/api/mp/farmer/following', null, a.token);
    const hit = (following.list || []).filter(function (s) {
      return Number(s.farmerId) === Number(certB.farmerId);
    })[0];
    assert.ok(hit, '关爱后店铺应出现在收藏列表');
    assert.strictEqual(hit.name, '张宝元小女儿', '收藏列表应带店铺名');
    assert.strictEqual(hit.disabilityText, '听力3级', '收藏列表应带残疾等级展示');
    ok('关爱即自动收藏：A 的收藏列表出现 B 的店铺「' + hit.name + '」');

    /* ---------------- 小程序商家版 ---------------- */
    const mctx = await call('GET', '/api/mp/merchant/context', null, a.token);
    assert.strictEqual(mctx.canSwitch, true, '认证通过后应可切换商家版');
    assert.ok(mctx.shopId > 0, '商家版应绑定店铺');
    ok('A 切换商家版：shopId ' + mctx.shopId + ' / 在售 ' + mctx.onSaleCount);

    const goods = await call('POST', '/api/mp/merchant/goods/save', {
      name: '手工竹编小篮', categoryKey: 'hand', priceFen: 3900, stock: 10,
      goodsType: 3, description: '手工编织，每一只纹理都不同',
    }, a.token);
    assert.strictEqual(Number(goods.status), 0, '新增商品默认下架');
    ok('商家版上货：' + goods.name + '（默认下架）');

    /*
     * 认证通过只是把店建出来，运费还是平台默认的 3 元：
     * 首次上架必须先确认一次店铺设置，否则买家被按默认运费收钱，商家自己也不知道。
     */
    const beforeSetup = await call('GET', '/api/mp/merchant/shop', null, a.token);
    assert.strictEqual(beforeSetup.setupDone, false, '新店应判定为未确认设置');
    const gate = await request('POST', '/api/mp/merchant/goods/status', {
      goodsId: goods.goodsId, status: 1,
    }, a.token);
    assert.strictEqual(gate.code, 40310, '未确认设置时上架应被拦：' + gate.message);
    ok('首次上架被拦 → ' + gate.message);

    const confirmed = await call('POST', '/api/mp/merchant/shop/save', {
      name: '湘西老王蜂蜜',
      phone: beforeSetup.phone || '13800001111',
      address: beforeSetup.address || '湖南省长沙市测试路 1 号',
      businessHours: beforeSetup.businessHours || '08:00-19:00',
      deliveryFeeFen: 500, freeDeliveryFen: 4900, minOrderFen: 0,
    }, a.token);
    assert.strictEqual(confirmed.setupDone, true, '保存后应确认设置');
    assert.strictEqual(confirmed.name, '湘西老王蜂蜜', '改名应生效');
    /*
     * 运营端「店铺管理」读 farmer_stores.store_name，买家端读 shops.name。
     * 商家在店铺设置里改名后两边必须同步，否则运营看到旧名、买家看到新名。
     */
    const scRenamed = await store.readScope();
    const storeRowRenamed = (scRenamed.data.farmerStores || []).filter(function (s) {
      return Number(s.farmerId) === Number(certA.farmerId);
    })[0];
    assert.strictEqual(String(storeRowRenamed.storeName), '湘西老王蜂蜜',
      '运营端店铺名应跟随商家改名：' + storeRowRenamed.storeName);
    ok('确认店铺设置：快递费 ' + (Number(confirmed.deliveryFeeFen) / 100).toFixed(2) +
      ' 元；改名同步运营端「湘西老王蜂蜜」');

    const gDetail = await call('GET', '/api/mp/merchant/goods/detail?goodsId=' + goods.goodsId, null, a.token);
    const onShelf = await call('POST', '/api/mp/merchant/goods/status', {
      goodsId: goods.goodsId, status: 1,
    }, a.token);
    assert.strictEqual(Number(onShelf.status), 1, '上架成功');
    ok('商家版上架：' + goods.name + '（SKU ' + gDetail.skus[0].skuId + '）');

    const denied = await request('GET', '/api/mp/merchant/goods/detail?goodsId=' + goods.goodsId, null, b.token);
    assert.notStrictEqual(denied.code, 0, 'B 不能看 A 的商品');
    ok('越权拦截：B 读取 A 的商品 → ' + denied.message);

    const addr = await call('POST', '/api/mp/address/save', {
      name: '测试买家', phone: '13800002222',
      region: '湖南省 长沙市 岳麓区', detail: '测试路 1 号',
    }, b.token);
    const order = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: goods.goodsId, skuId: gDetail.skus[0].skuId, qty: 1 }],
      addressId: addr.addressId, fulfillType: 2, shopId: mctx.shopId,
    }, b.token);
    await call('POST', '/api/mp/order/pay', { orderNo: order.orderNo }, b.token);

    const mOrders = await call('GET', '/api/mp/merchant/order/list?status=1&pageNum=1&pageSize=10', null, a.token);
    assert.ok((mOrders.list || []).some(function (o) { return o.orderNo === order.orderNo; }),
      '商家订单列表应出现该单');
    const shipped = await call('POST', '/api/mp/merchant/order/accept', {
      orderNo: order.orderNo, expressCompany: '中通快递', expressNo: 'ZT88888888888888',
    }, a.token);
    assert.strictEqual(Number(shipped.status), 2, '商家发货后应待收货');
    ok('商家版发货：' + order.orderNo + ' → 待收货（中通 ZT88888888888888）');

    const claimUser = await call('POST', '/api/mp/auth/login', { code: 'claim-user-code' });
    const claimCode = '654321';
    const claimFarmerId = await store.runInScope(function (d) {
      const farmer = d.farmers.filter(function (f) { return Number(f.farmerId) === 18; })[0];
      farmer.userId = 0;
      farmer.certStatus = 1;
      farmer.enrollCode = claimCode;
      return farmer.farmerId;
    });
    const claimed = await call('POST', '/api/mp/farmer/enroll', { code: claimCode }, claimUser.token);
    assert.strictEqual(Number(claimed.farmerId), Number(claimFarmerId));
    const afterClaim = await store.runInScope(function (d) {
      return d.farmers.filter(function (f) { return Number(f.farmerId) === Number(claimFarmerId); })[0];
    });
    assert.strictEqual(afterClaim.enrollCode, '', '认领成功后一次性入驻码必须清空');
    const replay = await request('POST', '/api/mp/farmer/enroll', { code: claimCode }, claimUser.token);
    assert.notStrictEqual(replay.code, 0, '已使用入驻码不能再次认领');
    ok('一次性 6 位入驻码：认领成功即失效，重复使用被拒');

    const rateUser = await call('POST', '/api/mp/auth/login', { code: 'multi:onboard-rate-limit' });
    const rateCodes = [];
    for (let i = 0; i < 6; i++) {
      const denied = await request('POST', '/api/mp/farmer/enroll', { code: '000000' }, rateUser.token);
      rateCodes.push(denied.code);
    }
    assert.deepStrictEqual(rateCodes.slice(0, 4), [40402, 40402, 40402, 40402]);
    assert.strictEqual(rateCodes[4], 40079, '第 5 次错误入驻码应立即触发 10 分钟限流');
    assert.strictEqual(rateCodes[5], 40079, '限流期内后续请求应继续返回 40079');
    ok('错误入驻码第 5 次立即限流，第 6 次继续拦截');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）
    process.exit(0);
  } catch (e) {
    console.error('\n[FAIL] ' + e.message);
    console.error(e.stack);
    await harness.close();
    process.exit(1);
  }
})();
