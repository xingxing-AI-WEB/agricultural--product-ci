#!/usr/bin/env node
/**
 * 商家代管人专项（plans/009）
 *
 * 验的是「D1 = 只能发货」这条业务边界，而不是「页面藏了按钮」。
 * 所有越权用例都**直接构造请求**打接口 —— 通过 UI 走一遍只能证明按钮被藏起来了，
 * 而小程序包可反编译、接口可手搓，代管人拿到自己 token 后照样能 POST。
 *
 * 17 条用例对应计划 Stage 5.1 的表，另加 2 条守卫作用域的回归（D13/D14）：
 *   1  非商家身份生成邀请码              → 40030
 *   2  正常生成 → 兑换 → 代管生效         → merchant_members 一行 status=1
 *   3  同码二次兑换                      → 40090
 *   4  过期码兑换                        → 40091
 *   5  店主自己兑自己的码                → 40092
 *   6  代管人进工作台                    → canSwitch/delegated/role=deliver，且不下发结算金额
 *   7  代管人买自家商品                  → 40036（自购拦截）
 *   8  店主解绑后代管人                  → 工作台回到 not_applied、自购拦截消失
 *   9  解绑后重新绑定                    → 成功，保留两条历史行（status 0 和 1）
 *  10  超出代管人数上限                  → 40094
 *  11  代管人改价 goods/save             → 40305
 *  12  代管人批退款 refund/approve       → 40305
 *  13  代管人看结算 settlement/summary   → 40305
 *  14  代管人改运费 shop/save            → 40305
 *  15  代管人 order/list + accept 发货   → 200，订单变已发货且有运单号
 *  16  店主本人调 11–14                  → 全部不是 40305（授权层不能误伤店主）
 *  17  解绑后代管人立刻再调 order/list   → 40030（不等 token 过期）
 *  18  代管人调普通用户接口（D13）        → 200（守卫只作用于商家端，不能把人锁在门外）
 *  19  代管人自己退出代管（D14）          → 200（D4：能自己退出，不该只能求店主踢人）
 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8815;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-merchant-delegate-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'merchant-delegate-smoke-secret-32bytes';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_PAY_MODE = 'mock';
// 关掉真实微信登录：.env 里配了 WX_APPID/WX_SECRET 时，demo code 会真打 code2session 拿 40100
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
delete process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD;

const store = require('../src/store');
const farmerProfile = require('../src/farmerProfile');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

async function api(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method: method,
    headers: Object.assign(
      { 'Content-Type': 'application/json' },
      token ? { Authorization: 'Bearer ' + token } : {}
    ),
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  return { code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token) {
  const out = await api(method, url, body, token);
  assert.strictEqual(out.code, 0, method + ' ' + url + ' 应成功：' + out.code + ' ' + out.message);
  return out.data;
}

/** 断言业务码：既看 code 也打印 message，失败时能直接看出是哪条守卫生效 */
async function expectCode(want, method, url, body, token) {
  const out = await api(method, url, body, token);
  assert.strictEqual(out.code, want,
    method + ' ' + url + ' 预期 ' + want + '，实际 ' + out.code + '（' + out.message + '）');
  return out;
}

async function waitHealthy() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/api/health');
      if (res.ok) return;
    } catch (e) {}
    await new Promise(function (resolve) { setTimeout(resolve, 200); });
  }
  throw new Error('服务启动超时');
}

function membersOf(mpUserId) {
  return store.runInScope(function (d) {
    return (d.merchantMembers || []).filter(function (m) {
      return Number(m.mpUserId) === Number(mpUserId);
    }).map(function (m) {
      return { memberId: Number(m.memberId), shopId: Number(m.shopId), role: m.role, status: Number(m.status) };
    });
  });
}

(async function run() {
  let server = null;
  try {
    console.log('商家代管人专项（plans/009 · D1 只能发货）');
    console.log('========================================================');

    await store.init();
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的会员/订单污染断言

    const fixture = await store.runInScope(function (d) {
      const farmer = d.farmers[0];
      farmer.userId = 1;
      farmer.certStatus = 1;
      const shop = farmerProfile.createShopForFarmer(d, farmer);
      shop.status = 1;
      shop.ownerUserId = 1;
      shop.freightTemplateId = 0;
      d.orders = [];
      d.paymentTransactions = [];
      d.refundTransactions = [];
      d.merchantMembers = [];
      d.merchantInvites = [];
      const goods = d.goods.filter(function (row) {
        return Number(row.farmerId) === Number(farmer.farmerId);
      })[0];
      goods.status = 1;
      goods.stock = 20;
      if (goods.skus && goods.skus[0]) goods.skus[0].stock = 20;
      return {
        farmerId: Number(farmer.farmerId),
        farmerName: farmer.name,
        shopId: Number(shop.shopId),
        shopName: shop.name,
        goodsId: Number(goods.goodsId),
      };
    });

    server = require('../src/app');
    await waitHealthy();

    // ---- 身份准备：店主（种子 userId=1）/ 代管人候选 / 第二个候选 / 买家 ----
    const owner = await call('POST', '/api/mp/auth/login', { code: 'delegate-owner' });
    const ownerToken = owner.token;
    assert.strictEqual(Number(owner.userInfo.userId), 1, '种子商户主账号应为 userId=1');

    const d1 = await call('POST', '/api/mp/auth/login', { code: 'multi:delegate-one' });
    const delegateToken = d1.token;
    const delegateId = Number(d1.userInfo.userId);

    const d2 = await call('POST', '/api/mp/auth/login', { code: 'multi:delegate-two' });
    const delegate2Token = d2.token;

    const buyer = await call('POST', '/api/mp/auth/login', { code: 'multi:delegate-buyer' });
    const buyerToken = buyer.token;

    // ---- 用例 1：非商家身份不能发邀请 ----
    const notMerchant = await expectCode(40030, 'POST', '/api/mp/merchant/delegate/invite', {}, delegateToken);
    ok('用例 1：非商家身份生成邀请码 → 40030（' + notMerchant.message + '）');

    // ---- 用例 2：店主生成 → 代管人兑换 → 绑定生效 ----
    const invite = await call('POST', '/api/mp/merchant/delegate/invite', {}, ownerToken);
    assert.strictEqual(String(invite.code).length, 32, '邀请码必须是 32 位十六进制');
    assert.ok(/^[0-9a-f]{32}$/.test(invite.code), '邀请码必须是 hex，实际：' + invite.code);
    assert.ok(invite.expireAt > Date.now() + 23 * 3600 * 1000, '邀请码有效期应为 24 小时');
    assert.ok(invite.scope && invite.scope.cannot.length > 0, '邀请码接口必须下发「不能做什么」文案');
    const accepted = await call('POST', '/api/mp/merchant/delegate/accept', { code: invite.code }, delegateToken);
    assert.strictEqual(Number(accepted.shopId), fixture.shopId);
    assert.strictEqual(accepted.role, 'deliver');
    const rows1 = await membersOf(delegateId);
    assert.strictEqual(rows1.length, 1, '应落一行代管关系');
    assert.strictEqual(rows1[0].status, 1);
    assert.strictEqual(rows1[0].role, 'deliver', 'role 必须写 deliver，写 staff 会让代管人什么都做不了');
    assert.strictEqual(rows1[0].shopId, fixture.shopId);
    ok('用例 2：生成 32 位 hex 邀请码 → 兑换成功 → merchant_members 一行 status=1 / role=deliver');

    // ---- 用例 3：同码二次兑换 ----
    const reused = await expectCode(40090, 'POST', '/api/mp/merchant/delegate/accept', { code: invite.code }, delegate2Token);
    ok('用例 3：同一个码第二次兑换 → 40090（' + reused.message + '）');

    // ---- 用例 5：店主兑自己的码 ----
    const ownInvite = await call('POST', '/api/mp/merchant/delegate/invite', {}, ownerToken);
    const selfAccept = await expectCode(40092, 'POST', '/api/mp/merchant/delegate/accept', { code: ownInvite.code }, ownerToken);
    ok('用例 5：店主兑换自己的邀请码 → 40092（' + selfAccept.message + '）');

    // ---- 用例 4：过期码 ----
    const expInvite = await call('POST', '/api/mp/merchant/delegate/invite', {}, ownerToken);
    await store.runInScope(function (d) {
      const row = (d.merchantInvites || []).filter(function (i) {
        return String(i.code) === String(expInvite.code);
      })[0];
      row.expireAt = Date.now() - 1000;
    });
    const expired = await expectCode(40091, 'POST', '/api/mp/merchant/delegate/accept', { code: expInvite.code }, delegate2Token);
    ok('用例 4：过期码兑换 → 40091（' + expired.message + '）');

    // ---- 用例 6：代管人进工作台 ----
    const ctx1 = await call('GET', '/api/mp/merchant/context', undefined, delegateToken);
    assert.strictEqual(ctx1.canSwitch, true, '代管人必须能进工作台');
    assert.strictEqual(ctx1.delegated, true, '必须标记 delegated');
    assert.strictEqual(ctx1.role, 'deliver');
    assert.strictEqual(ctx1.ownerName, fixture.farmerName);
    assert.strictEqual(ctx1.workbenchMode, 'deliver_only');
    assert.strictEqual(ctx1.settleableAmountFen, undefined,
      '代管人的 context 不能下发结算金额（否则 settlement/summary 的 40305 形同虚设）');
    assert.strictEqual(Number(ctx1.shopId), fixture.shopId);
    ok('用例 6：代管人进工作台 → canSwitch/delegated/role=deliver，且不含结算金额');

    // ---- 用例 18（D13）：守卫只作用于商家端，不能把代管人的普通用户功能也锁死 ----
    const home = await call('GET', '/api/mp/home/banner', undefined, delegateToken);
    assert.ok(home, '代管人应能正常打开首页');
    // 商品详情 / 购物车 / 订单列表也属于普通用户功能，一并验（这些最容易被人「顺手」加进守卫）
    await call('GET', '/api/mp/goods/detail?goodsId=' + fixture.goodsId, undefined, delegateToken);
    await call('GET', '/api/mp/order/list?pageNum=1&pageSize=5', undefined, delegateToken);
    ok('用例 18：代管人调普通用户接口（首页 / 商品详情 / 我的订单）→ 200（守卫不跨域误伤）');

    // ---- 用例 7：代管人买自家商品 → 40036 ----
    const delegateAddress = await call('POST', '/api/mp/address/save', {
      name: '代管人', phone: '13800009911',
      region: '湖南省 长沙市 岳麓区', detail: '测试路 9 号', isDefault: 1,
    }, delegateToken);
    const ownDetail = await call('GET', '/api/mp/goods/detail?goodsId=' + fixture.goodsId, undefined, delegateToken);
    assert.strictEqual(ownDetail.isOwnGoods, true, '代管人在商品详情上应被识别为自己店铺商品');
    const skuId = ownDetail.skus[0].skuId;
    const selfBuy = await api('POST', '/api/mp/order/create', {
      items: [{ goodsId: fixture.goodsId, skuId: skuId, qty: 1 }],
      fulfillType: 2, addressId: delegateAddress.addressId,
    }, delegateToken);
    assert.strictEqual(selfBuy.code, 40036, '代管人购买自家商品必须 40036，实际 ' + selfBuy.code + ' ' + selfBuy.message);
    ok('用例 7：代管人买自家商品 → 40036（自购拦截覆盖代管人）');

    // ---- 准备一张待发货订单（买家下单并支付）----
    const address = await call('POST', '/api/mp/address/save', {
      name: '测试买家', phone: '13800008822',
      region: '湖南省 长沙市 岳麓区', detail: '测试路 8 号', isDefault: 1,
    }, buyerToken);
    const order = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: fixture.goodsId, skuId: skuId, qty: 1 }],
      fulfillType: 2, addressId: address.addressId, shopId: fixture.shopId,
    }, buyerToken);
    await call('POST', '/api/mp/order/pay', { orderNo: order.orderNo }, buyerToken);

    // ---- 用例 15：代管人看列表 → 发货 ----
    const list = await call('GET', '/api/mp/merchant/order/list?status=1&pageNum=1&pageSize=10', undefined, delegateToken);
    assert.ok((list.list || []).some(function (o) { return o.orderNo === order.orderNo; }), '待发货列表应包含该单');
    const detail = await call('GET', '/api/mp/merchant/order/detail?orderNo=' + order.orderNo, undefined, delegateToken);
    assert.ok(detail && detail.orderNo === order.orderNo, '代管人应能看发货所需详情');
    const shipped = await call('POST', '/api/mp/merchant/order/accept', {
      orderNo: order.orderNo, expressCompany: '中通快递', expressNo: 'ZT' + Date.now(),
    }, delegateToken);
    assert.strictEqual(Number(shipped.status), 2, '发货后应待收货');
    assert.ok(shipped.express && shipped.express.no, '必须有运单号（express.no）');
    ok('用例 15：代管人 order/list + order/detail + order/accept → 200，订单 ' + order.orderNo + ' 已发货');

    // ---- 用例 11–14：越权接口全部 40305 ----
    const denyCases = [
      ['用例 11 代管人改价 goods/save', 'POST', '/api/mp/merchant/goods/save', { goodsId: fixture.goodsId, price: 1 }],
      ['用例 12 代管人批退款 refund/approve', 'POST', '/api/mp/merchant/refund/approve', { orderNo: order.orderNo }],
      ['用例 13 代管人看结算 settlement/summary', 'GET', '/api/mp/merchant/settlement/summary', undefined],
      ['用例 14 代管人改运费 shop/save', 'POST', '/api/mp/merchant/shop/save', { deliveryFeeFen: 0 }],
      ['补充 代管人上下架 goods/status', 'POST', '/api/mp/merchant/goods/status', { goodsId: fixture.goodsId, status: 0 }],
      ['补充 代管人执照提交 shop/license', 'POST', '/api/mp/merchant/shop/license', { licenseNo: 'X' }],
      ['补充 代管人回复评价 review/reply', 'POST', '/api/mp/merchant/review/reply', { reviewId: 1, content: 'x' }],
      ['补充 代管人删商品媒体 goods/media-remove', 'POST', '/api/mp/merchant/goods/media-remove', { mediaId: 1 }],
      ['补充 代管人自己发邀请 delegate/invite', 'POST', '/api/mp/merchant/delegate/invite', {}],
    ];
    for (let i = 0; i < denyCases.length; i += 1) {
      const c = denyCases[i];
      await expectCode(40305, c[1], c[2], c[3], delegateToken);
      ok(c[0] + ' → 40305');
    }

    // ---- 用例 16：同样这几条，店主本人必须全部放行（不是 40305）----
    const ownerCases = [
      ['goods/save', 'POST', '/api/mp/merchant/goods/save', { goodsId: fixture.goodsId }],
      ['refund/approve', 'POST', '/api/mp/merchant/refund/approve', { orderNo: 'NO-SUCH-ORDER' }],
      ['settlement/summary', 'GET', '/api/mp/merchant/settlement/summary', undefined],
      ['shop/save', 'POST', '/api/mp/merchant/shop/save', { intro: '本店自述' }],
      ['goods/status', 'POST', '/api/mp/merchant/goods/status', { goodsId: fixture.goodsId, status: 1 }],
    ];
    for (let i = 0; i < ownerCases.length; i += 1) {
      const c = ownerCases[i];
      const out = await api(c[1], c[2], c[3], ownerToken);
      assert.notStrictEqual(out.code, 40305,
        '授权层误伤了店主：' + c[0] + ' → ' + out.code + ' ' + out.message);
      /*
       * 40030 是商家端复用的「业务校验失败」码（如「请填写商品名称」），
       * 不能笼统断言「不是 40030」。真正要排除的是**身份判定失败**那几条文案。
       */
      const identityFailed = out.code === 40030 && /请先提交农户入驻申请|店铺尚未开通|认证审核中|认证未通过/.test(out.message || '');
      assert.ok(!identityFailed, '店主被当成非商家：' + c[0] + ' → ' + out.code + ' ' + out.message);
      ok('用例 16：店主本人调 ' + c[0] + ' → 未被授权层拦截（code=' + out.code + '）');
    }

    // ---- 用例 17：店主解绑 → 代管人立刻失效（不等 token 过期）----
    const listBefore = await call('GET', '/api/mp/merchant/delegate/list', undefined, ownerToken);
    assert.strictEqual(listBefore.memberCount, 1, '店主视角应看到 1 个有效代管人');
    const memberId = (listBefore.members[0] || {}).memberId;
    assert.ok(memberId > 0, '列表必须给出 memberId 供移除');
    await call('POST', '/api/mp/merchant/delegate/revoke', { memberId: memberId }, ownerToken);
    const afterRevoke = await expectCode(40030, 'GET', '/api/mp/merchant/order/list', undefined, delegateToken);
    ok('用例 17：解绑后代管人立刻调 order/list → 40030（' + afterRevoke.message + '，无缓存延迟）');

    // ---- 用例 8：解绑后工作台回到 not_applied，自购拦截消失 ----
    const ctx2 = await call('GET', '/api/mp/merchant/context', undefined, delegateToken);
    assert.strictEqual(ctx2.canSwitch, false, '解绑后不能再进工作台');
    assert.notStrictEqual(ctx2.state, 'approved');
    const nowBuy = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: fixture.goodsId, skuId: skuId, qty: 1 }],
      fulfillType: 2, addressId: delegateAddress.addressId,
    }, delegateToken);
    assert.ok(nowBuy.orderNo, '解绑后该用户可正常下单（40036 消失）');
    ok('用例 8：解绑后 → 工作台 ' + ctx2.state + '、自购拦截消失（可正常下单）');

    // ---- 用例 9：重新绑定 → 保留两条历史行 ----
    const invite3 = await call('POST', '/api/mp/merchant/delegate/invite', {}, ownerToken);
    await call('POST', '/api/mp/merchant/delegate/accept', { code: invite3.code }, delegateToken);
    const rows2 = await membersOf(delegateId);
    assert.strictEqual(rows2.length, 2, '解绑后重新绑定应保留两条历史行，实际 ' + rows2.length);
    assert.strictEqual(rows2.filter(function (r) { return r.status === 1; }).length, 1, '同时只能有一条有效绑定');
    assert.strictEqual(rows2.filter(function (r) { return r.status === 0; }).length, 1, '历史行应保留 status=0');
    ok('用例 9：解绑后重新绑定 → 成功，历史两条（status 0 / 1）');

    // ---- 用例 19（D4/D14）：代管人能自己退出 ----
    const quit = await call('POST', '/api/mp/merchant/delegate/revoke', {}, delegateToken);
    assert.strictEqual(Number(quit.revoked), 1, '自助退出应解绑自己');
    const rows3 = await membersOf(delegateId);
    assert.strictEqual(rows3.filter(function (r) { return r.status === 1; }).length, 0, '退出后不应再有有效绑定');
    ok('用例 19：代管人自助退出 → 200（D4 的「能自己退出」由白名单放行 delegate/revoke 实现）');

    // ---- 用例 10：超出人数上限 ----
    await store.runInScope(function (d) {
      for (let i = 0; i < 5; i += 1) {
        d.merchantMembers.push({
          memberId: 900 + i, mpUserId: 90000 + i, adminId: 0,
          shopId: fixture.shopId, farmerId: fixture.farmerId,
          role: 'deliver', status: 1, bindTime: Date.now(), unbindTime: 0, bindBy: 0,
        });
      }
    });
    const full = await expectCode(40094, 'POST', '/api/mp/merchant/delegate/invite', {}, ownerToken);
    ok('用例 10：已有 5 个代管人时再生成邀请 → 40094（' + full.message + '）');

    /*
     * ---- 用例 21（P3-3 遗留）：发新码必须作废旧码 ----
     * 否则店主点几次「生成」就同时有多张有效码，转发出哪张自己都说不清。
     */
    await store.runInScope(function (d) {
      (d.merchantMembers || []).forEach(function (m) {
        if (Number(m.shopId) === Number(fixture.shopId)) m.status = 0;
      });
    });
    const codeOld = await call('POST', '/api/mp/merchant/delegate/invite', {}, ownerToken);
    const codeNew = await call('POST', '/api/mp/merchant/delegate/invite', {}, ownerToken);
    assert.strictEqual(Number(codeNew.revokedOldCount), 1, '生成新码时应作废 1 张旧码');
    const stale = await call('POST', '/api/mp/auth/login', { code: 'multi:delegate-stale-code' });
    const staleUse = await expectCode(40091, 'POST', '/api/mp/merchant/delegate/accept',
      { code: codeOld.code }, stale.token);
    ok('用例 21：发新码后旧码立即失效 → 40091（' + staleUse.message + '）');

    /*
     * ---- 用例 22（P2-6）：兑换时复查人数上限 ----
     * 只在发码时校验的话，「先生成多张码 → 再依次兑换」可以突破 5 人上限。
     * 这里直接造 5 个有效代管人 + 一张有效邀请码，断言兑换被拦。
     */
    await store.runInScope(function (d) {
      for (let i = 0; i < 5; i += 1) {
        d.merchantMembers.push({
          memberId: 7000 + i, mpUserId: 71000 + i, adminId: 0,
          shopId: fixture.shopId, farmerId: fixture.farmerId,
          role: 'deliver', status: 1, bindTime: Date.now(), unbindTime: 0, bindBy: 0,
        });
      }
      d.merchantInvites.push({
        inviteId: 7000, code: 'feedfacecafebeef0011223344556677',
        shopId: fixture.shopId, farmerId: fixture.farmerId, adminId: 0,
        expireAt: Date.now() + 3600 * 1000, usedAt: 0, usedBy: 0,
      });
    });
    const overCap = await call('POST', '/api/mp/auth/login', { code: 'multi:delegate-over-cap' });
    const capDenied = await expectCode(40094, 'POST', '/api/mp/merchant/delegate/accept',
      { code: 'feedfacecafebeef0011223344556677' }, overCap.token);
    const capRows = await membersOf(Number(overCap.userInfo.userId));
    assert.strictEqual(capRows.length, 0, '被上限拦截时不能落代管关系');
    ok('用例 22：兑换时复查人数上限 → 40094（' + capDenied.message + '）');

    /*
     * ---- 用例 23（P2-7）：同一个码并发兑换只能成功一次 ----
     * MySQL 下 acquireRequestLock 是空实现，靠的是事务内 CAS
     * （UPDATE ... WHERE used_at = 0）。两个人同时兑同一个码，
     * 必须恰好 1 个成功、另 1 个 40090 —— 否则整店操作权被复制一份。
     */
    await store.runInScope(function (d) {
      (d.merchantMembers || []).forEach(function (m) {
        if (Number(m.shopId) === Number(fixture.shopId)) m.status = 0;
      });
    });
    const raceCode = await call('POST', '/api/mp/merchant/delegate/invite', {}, ownerToken);
    const racers = await Promise.all([
      call('POST', '/api/mp/auth/login', { code: 'multi:delegate-race-a' }),
      call('POST', '/api/mp/auth/login', { code: 'multi:delegate-race-b' }),
    ]);
    const raceResults = await Promise.all([
      api('POST', '/api/mp/merchant/delegate/accept', { code: raceCode.code }, racers[0].token),
      api('POST', '/api/mp/merchant/delegate/accept', { code: raceCode.code }, racers[1].token),
    ]);
    const okCount = raceResults.filter(function (r) { return r.code === 0; }).length;
    assert.strictEqual(okCount, 1,
      '同一邀请码并发兑换必须恰好成功 1 次，实际 ' + okCount + ' 次：' +
        JSON.stringify(raceResults.map(function (r) { return r.code + ':' + r.message; })));
    const raceRows = await store.runInScope(function (d) {
      return (d.merchantMembers || []).filter(function (m) {
        return Number(m.shopId) === Number(fixture.shopId) && Number(m.status) === 1;
      }).length;
    });
    assert.strictEqual(raceRows, 1, '并发兑换后有效代管人应恰好 1 个，实际 ' + raceRows);
    ok('用例 23：同一码并发兑换 → 恰好 1 次成功，只落 1 条代管关系');

    /*
     * ---- 用例 20（P1-3，2026-11-25）：店主同时是别店代管人，自己店不能被锁 ----
     *
     * 复现路径：A 是店铺 1 的店主，又兑换了店铺 2 的邀请码（兑换处只拦「自己店的码」），
     * 于是 merchant_members 里有一行 mpUserId=A / status=1。
     * 旧 delegateGuard.check 只看 activeMembership()，把 A 当 role=deliver 的代管人 →
     * A 在**自己店**里 goods/save、settlement/summary 全 40305（工作台能进、点啥都报错）。
     * 修法：check 改用 merchantIdentity.resolve()（店主优先），只有 delegatedFrom 非空才拦。
     */
    await store.runInScope(function (d) {
      d.merchantMembers.push({
        memberId: 990, mpUserId: 1, adminId: 0,
        // 故意指向另一个 shopId：模拟「我既是本店店主、又被别店拉去代管」
        shopId: Number(fixture.shopId) + 1000, farmerId: Number(fixture.farmerId) + 1000,
        role: 'deliver', status: 1, bindTime: Date.now(), unbindTime: 0, bindBy: 0,
      });
    });
    const ownerAsDelegate = [
      ['goods/save', 'POST', '/api/mp/merchant/goods/save', { goodsId: fixture.goodsId, status: 1 }],
      ['settlement/summary', 'GET', '/api/mp/merchant/settlement/summary'],
    ];
    for (let i = 0; i < ownerAsDelegate.length; i += 1) {
      const c = ownerAsDelegate[i];
      const out = await api(c[1], c[2], c[3], ownerToken);
      assert.notStrictEqual(out.code, 40305,
        '店主兼任别店代管人时，自己店的 ' + c[0] + ' 不能被代管守卫拦（实际 ' + out.code + ' ' + out.message + '）');
      ok('用例 20：店主兼任别店代管人 → 自己店 ' + c[0] + ' 未被 40305（code=' + out.code + '）');
    }
    // 反向确认守卫仍在生效：真正的代管人（只当代管）改价必须还是 40305
    const d3 = await call('POST', '/api/mp/auth/login', { code: 'multi:delegate-guard-probe' });
    await store.runInScope(function (d) {
      d.merchantMembers.push({
        memberId: 991, mpUserId: Number(d3.userInfo.userId), adminId: 0,
        shopId: Number(fixture.shopId), farmerId: Number(fixture.farmerId),
        role: 'deliver', status: 1, bindTime: Date.now(), unbindTime: 0, bindBy: 0,
      });
    });
    const stillGuarded = await expectCode(40305, 'POST', '/api/mp/merchant/goods/save',
      { goodsId: fixture.goodsId, status: 1 }, d3.token);
    ok('用例 20 反向：纯代管人改价 → 仍是 40305（' + stillGuarded.message + '）');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言（driver=' + (USE_MYSQL ? 'mysql' : 'json') + '）');
    server.close();
    await harness.close();
    process.exit(0);
  } catch (error) {
    console.error('\n[FAIL] ' + error.message);
    console.error(error.stack);
    if (server) server.close();
    try { await harness.close(); } catch (e) {}
    process.exit(1);
  }
})();
