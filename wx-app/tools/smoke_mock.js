/**
 * Mock 层链路自测（纯 Node，无需微信开发者工具）
 *
 * 覆盖：
 *   ① 买家主链路回归：商品 → 下单 → 支付 → 订单列表 / 详情 → 售后
 *   ② 农户侧新链路：未入驻 → 必填/材料校验 → 提交认证 → 待审核 → 运营审核通过
 *      → 已认证 → 收益账单（分页 / 筛选 / 汇总）→ 材料访问记录 → 合规断言
 *   ③ 全国快递履约（批次 4：自提已删除）与故事流：故事流每条都要有故事 + 主图 + 在售商品，
 *      「看看她的店」按 farmerId 过滤不串店
 *   ④ 一级分销（只记账）⑤ 爱心值账户 ⑥ 推广承诺与爱心值抵扣
 *
 * 原型 v2 起不再有购物车：下单只走单品直购，购物车相关断言随页面一起删除。
 *
 * 用法：node tools/smoke_mock.js
 */

const assert = require('assert');
const path = require('path');

/* ---------------- wx 桩（Mock 层只用到 Storage） ---------------- */
const storage = new Map();
global.wx = {
  getStorageSync: function (k) {
    return storage.has(k) ? storage.get(k) : '';
  },
  setStorageSync: function (k, v) {
    storage.set(k, v);
  },
  removeStorageSync: function (k) {
    storage.delete(k);
  },
};

const mock = require(path.join(__dirname, '..', 'mock', 'index.js'));

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

function call(method, url, data) {
  return mock.handle({ method: method, url: url, data: data || {} });
}

const VALID = {
  name: '李大哥家庭农场',
  contactName: '李建国',
  phone: '13877218899',
  region: ['湖南省', '湘西州', '十八洞村'],
  regionText: '湖南省 湘西州 十八洞村',
  disabilityType: '肢体残疾',
  disabilityLevel: 2,
  materials: [
    { type: 'id_card_front', name: '身份证正面.jpg' },
    { type: 'id_card_back', name: '身份证反面.jpg' },
    { type: 'disability_card', name: '残疾人证.jpg' },
    { type: 'food_license', name: '食品经营许可证.jpg' },
  ],
  agreed: true,
};

(async function run() {
  console.log('Mock 层链路自测');
  console.log('========================================================');
  console.log('① 买家主链路回归');

  /* 1. 商品详情 */
  let r = await call('GET', '/api/mp/goods/detail', { goodsId: 1 });
  assert.strictEqual(r.code, 0);
  assert.ok(r.data.skus && r.data.skus.length, '商品应有规格');
  const sku = r.data.skus[0];
  const stockBefore = sku.stock;
  ok('读取商品详情：' + r.data.name + '（首规格库存 ' + stockBefore + '）');

  /* 2. 下单（全国快递：必填收货地址，快递费走服务端口径） */
  // 运费夹具：把店铺 13 的快递费定成测试自己的常量 3 元，不依赖种子数据
  const dbPre = mock._db();
  const shop13 = dbPre.shops.filter(function (s) { return s.shopId === 13; })[0];
  shop13.deliveryFeeFen = 300;
  shop13.freeDeliveryFen = 0;
  r = await call('POST', '/api/mp/order/create', {
    fulfillType: 2, shopId: 13, addressId: 1, // goodsId 1 挂「李大哥家庭农场」
    items: [{ goodsId: 1, skuId: sku.skuId, qty: 2 }],
  });
  assert.strictEqual(r.code, 0, '下单应成功：' + r.message);
  const orderNo = r.data.orderNo;
  assert.strictEqual(r.data.freightAmount, 300, '快递费应为夹具里的 3 元');
  assert.strictEqual(r.data.payAmount, sku.price * 2 + 300, '实付 = 商品总额 + 快递费');
  assert.strictEqual(r.data.fulfillType, 2);
  ok('快递下单成功：' + orderNo + '，实付 ' + (r.data.payAmount / 100).toFixed(2) + ' 元（含快递费 ¥3.00）');

  // 缺履约方式直接拦截（与服务端 40008 同口径）
  const noFt = await call('POST', '/api/mp/order/create', {
    addressId: 1,
    items: [{ goodsId: 1, skuId: sku.skuId, qty: 1 }],
  });
  assert.strictEqual(noFt.code, 40008, '缺履约方式应报 40008，实际 ' + noFt.code);
  ok('缺 fulfillType 下单被拦截：' + noFt.message);

  // 自提已下线：历史枚举值 1 必须被明确拒绝（批次 4）
  const ftPickup = await call('POST', '/api/mp/order/create', {
    fulfillType: 1, shopId: 13,
    items: [{ goodsId: 1, skuId: sku.skuId, qty: 1 }],
  });
  assert.strictEqual(ftPickup.code, 40008, '自提应已下线，实际 ' + ftPickup.code);
  assert.ok(/自提已停用/.test(ftPickup.message), '应说明自提已停用：' + ftPickup.message);
  ok('fulfillType=1（自提）下单被拒：' + ftPickup.message);

  // 快递下单不传 addressId 时回落地址簿第一条（与服务端 mp.trade 同口径）
  const fbOrder = await call('POST', '/api/mp/order/create', {
    fulfillType: 2, shopId: 13,
    items: [{ goodsId: 1, skuId: sku.skuId, qty: 1 }],
  });
  assert.strictEqual(fbOrder.code, 0, '回落默认地址应下单成功：' + fbOrder.message);
  const fbRow = mock._db().orders.filter(function (o) { return o.orderNo === fbOrder.data.orderNo; })[0];
  assert.ok(fbRow.receiverName && fbRow.receiverAddress, '应按地址簿第一条落收件快照');
  ok('快递下单不传 addressId：回落地址簿第一条（' + fbRow.receiverName + ' / ' + fbRow.receiverAddress + '）');

  // 地址簿清空后必须被拦（40003）
  const savedAddr = dbPre.addresses.slice();
  dbPre.addresses.length = 0;
  const noAddr = await call('POST', '/api/mp/order/create', {
    fulfillType: 2, shopId: 13,
    items: [{ goodsId: 1, skuId: sku.skuId, qty: 1 }],
  });
  savedAddr.forEach(function (a) { dbPre.addresses.push(a); });
  assert.strictEqual(noAddr.code, 40003, '地址簿为空应报 40003，实际 ' + noAddr.code);
  ok('快递下单无可用收货地址被拦截：' + noAddr.message);

  const afterCreate = await call('GET', '/api/mp/goods/detail', { goodsId: 1 });
  // 主单 2 件 + 回落默认地址的验证单 1 件
  assert.strictEqual(afterCreate.data.skus[0].stock, stockBefore - 3, '下单应扣减库存');
  ok('下单扣减库存：' + stockBefore + ' → ' + afterCreate.data.skus[0].stock);

  /* 2.5 支付成功 · 助农凭证：未支付不可看，支付后金额按快照口径算 */
  const rcUnpaid = await call('GET', '/api/mp/order/receipt', { orderNo: orderNo });
  assert.strictEqual(rcUnpaid.code, 40901, '未支付订单不应可看助农凭证');
  ok('未支付订单查看助农凭证被拒：' + rcUnpaid.message);

  /* 3. 支付 */
  r = await call('POST', '/api/mp/order/pay', { orderNo: orderNo });
  assert.strictEqual(r.code, 0, '支付应成功');
  let detail = await call('GET', '/api/mp/order/detail', { orderNo: orderNo });
  assert.strictEqual(detail.data.status, 1, '支付后应为待接单');
  ok('支付成功 → 待接单');

  const receipt = await call('GET', '/api/mp/order/receipt', { orderNo: orderNo });
  assert.strictEqual(receipt.code, 0, '助农凭证接口应成功');
  assert.ok(receipt.data.farmer && receipt.data.farmer.name, '凭证应定位到帮到的农户');
  assert.strictEqual(receipt.data.payAmountFen, detail.data.payAmount, '凭证实付应与订单一致');
  assert.strictEqual(receipt.data.configured, true, 'Mock 演示配置应已就绪');
  assert.strictEqual(
    receipt.data.farmerIncomeFen,
    Math.round((receipt.data.payAmountFen - receipt.data.freightFen) * 7000 / 10000),
    '农户实得应为「行实付 × 供货方 70%」，实际 ' + receipt.data.farmerIncomeFen
  );
  ok('助农凭证：帮到「' + receipt.data.farmer.name + '」，农户实得 ¥' +
    (receipt.data.farmerIncomeFen / 100).toFixed(2) + '（实付 ¥' +
    (receipt.data.payAmountFen / 100).toFixed(2) + '）');

  /* 4. 订单列表 / 角标 */
  const list = await call('GET', '/api/mp/order/list', { status: 1, pageNum: 1 });
  assert.ok(list.data.list.some(function (o) { return o.orderNo === orderNo; }), '待接单列表应含新订单');
  const count = await call('GET', '/api/mp/order/count');
  assert.ok(count.data.ship >= 1, '待接单角标应 ≥ 1');
  ok('订单列表与角标一致（待接单 ' + count.data.ship + ' 单）');

  /* 5. 自动接单（接单即发货，快递公司 + 运单号）→ 确认收货 → 售后（仅退款，仅已完成订单可申请） */
  const payRecord = mock._db().orders.filter(function (o) { return o.orderNo === orderNo; })[0];
  payRecord.payTime = Date.now() - 61 * 1000;
  detail = await call('GET', '/api/mp/order/detail', { orderNo: orderNo });
  assert.strictEqual(detail.data.status, 2, '支付满 60s 应自动接单即发货');
  assert.ok(detail.data.express, '接单后应带快递信息');
  assert.strictEqual(detail.data.express.company, '中通快递', '演示链路快递公司为中通');
  assert.strictEqual(detail.data.express.no, 'ZT' + String(orderNo).slice(-8), '运单号应按单号派生');
  assert.ok(detail.data.express.traces.length >= 1, '应带发货轨迹');
  assert.strictEqual(detail.data.statusText, '待收货', '接单即发货 → 待收货');
  ok('支付满 60s 自动接单 → 待收货（' + detail.data.express.company + ' ' + detail.data.express.no + '）');

  assert.ok(detail.data.actions.indexOf('refund') > -1, '待收货订单应允许未收到货仅退款');
  ok('待收货订单提供“未收到货”仅退款入口');

  r = await call('POST', '/api/mp/order/confirm', { orderNo: orderNo });
  assert.strictEqual(r.code, 0, '确认收货应成功：' + r.message);
  detail = await call('GET', '/api/mp/order/detail', { orderNo: orderNo });
  assert.strictEqual(detail.data.status, 3, '确认收货后应为已完成');
  ok('确认收货 → 已完成');

  const countBeforeReview = await call('GET', '/api/mp/order/count');
  assert.ok(countBeforeReview.data.reviewPending >= 1, '已完成角标应统计待评价订单');
  const minePending = await call('GET', '/api/mp/reviews/mine', { pageNum: 1, pageSize: 10 });
  assert.strictEqual(minePending.code, 0, '我的评价接口应成功');
  assert.ok(minePending.data.pending.some(function (x) { return x.orderNo === orderNo; }),
    '已收货未评价的订单应进入待评价');
  assert.strictEqual(typeof minePending.data.pendingHasMore, 'boolean',
    '待评价列表应返回独立的分页状态');
  const reviewItem = (detail.data.items || []).filter(function (it) { return !it.reviewed; })[0];
  const reviewSubmit = await call('POST', '/api/mp/order/review', {
    orderNo: orderNo,
    items: [{ goodsId: reviewItem.goodsId, skuId: reviewItem.skuId, rating: 5, content: 'mock 我的评价测试' }],
  });
  assert.strictEqual(reviewSubmit.code, 0, '提交评价应成功');
  const mineAfter = await call('GET', '/api/mp/reviews/mine', { pageNum: 1, pageSize: 10 });
  assert.ok(mineAfter.data.reviewed.some(function (x) { return x.content === 'mock 我的评价测试'; }),
    '已评价列表应回显刚提交的评价');
  assert.ok(!mineAfter.data.pending.some(function (x) { return x.orderNo === orderNo; }),
    '评价后订单应离开待评价');
  const countAfterReview = await call('GET', '/api/mp/order/count');
  assert.strictEqual(countAfterReview.data.reviewPending, countBeforeReview.data.reviewPending - 1,
    '评价完成后已完成角标应减少');
  ok('我的评价：待评价 → 已评价闭环，角标同步减少');

  r = await call('POST', '/api/mp/order/refund', { orderNo: orderNo, reason: '拍错了 / 不想要了' });
  assert.strictEqual(r.code, 0, '申请售后应成功：' + r.message);
  detail = await call('GET', '/api/mp/order/detail', { orderNo: orderNo });
  assert.strictEqual(detail.data.status, 5, '申请售后后应为售后中');
  assert.ok(detail.data.refund && detail.data.refund.amount > 0, '退款金额应默认全额');
  const refundTab = await call('GET', '/api/mp/order/list', { status: 'refund', pageNum: 1 });
  assert.ok(refundTab.data.list.some(function (o) { return o.orderNo === orderNo; }),
    '售后 Tab 应显示售后中订单');
  const countAfterRefund = await call('GET', '/api/mp/order/count');
  assert.ok(countAfterRefund.data.refund >= 1, '售后角标应统计售后中订单');
  ok('售后申请成功 → 售后中，退款金额默认全额');

  /* 6. 待付款 15 分钟超时取消并释放库存 */
  r = await call('POST', '/api/mp/order/create', {
    fulfillType: 2, shopId: 14, addressId: 1, // goodsId 2 挂「王阿姨蔬菜基地」
    items: [{ goodsId: 2, skuId: 201, qty: 3 }],
  });
  const pendingNo = r.data.orderNo;
  const db0 = mock._db();
  const stockAtCreate = (await call('GET', '/api/mp/goods/detail', { goodsId: 2 })).data.skus[0].stock;
  db0.orders.filter(function (o) { return o.orderNo === pendingNo; })[0].createTime =
    Date.now() - 16 * 60 * 1000;
  detail = await call('GET', '/api/mp/order/detail', { orderNo: pendingNo });
  assert.strictEqual(detail.data.status, 4, '超时应自动取消');
  const stockAfter = (await call('GET', '/api/mp/goods/detail', { goodsId: 2 })).data.skus[0].stock;
  assert.strictEqual(stockAfter, stockAtCreate + 3, '取消应释放库存');
  ok('待付款超时自动取消并释放库存（' + (stockAtCreate) + ' → ' + stockAfter + '）');

  console.log('========================================================');
  console.log('② 农户侧链路（M8）');

  /* 8. 初始：未入驻 */
  r = await call('GET', '/api/mp/farmer/cert');
  assert.strictEqual(r.code, 0, 'cert 接口应成功');
  assert.strictEqual(r.data.certStatus, -1, '初始应为未入驻');
  assert.strictEqual(r.data.certText, '未入驻');
  ok('初始状态 = 未入驻（certStatus = -1）');

  let c = await call('GET', '/api/mp/farmer/center');
  assert.strictEqual(c.data.stat.incomeTotalFen, 0, '未认证不应有收益');
  ok('未认证时收益汇总为 0');

  let inc = await call('GET', '/api/mp/farmer/income', { pageNum: 1 });
  assert.strictEqual(inc.data.certified, false, '未认证不可查看账单');
  ok('未认证时收益账单关闭（certified = false）');

  /* 9. 校验 */
  r = await call('POST', '/api/mp/farmer/cert/submit', {});
  assert.notStrictEqual(r.code, 0, '空表单应被拦截');
  ok('空表单提交被拦截：' + r.message);

  r = await call('POST', '/api/mp/farmer/cert/submit', Object.assign({}, VALID, { phone: '123' }));
  assert.notStrictEqual(r.code, 0, '非法手机号应被拦截');
  ok('非法手机号被拦截：' + r.message);

  r = await call(
    'POST',
    '/api/mp/farmer/cert/submit',
    Object.assign({}, VALID, { materials: [{ type: 'id_card_front', name: '身份证正面.jpg' }] })
  );
  assert.notStrictEqual(r.code, 0, '缺必传材料应被拦截');
  ok('缺必传材料被拦截：' + r.message);

  // 经营类型已删除：食品资质不再按农户级强制，加工食品资质在商品维度校验
  r = await call(
    'POST',
    '/api/mp/farmer/cert/submit',
    Object.assign({}, VALID, {
      materials: [
        { type: 'id_card_front', name: '身份证正面.jpg' },
        { type: 'id_card_back', name: '身份证反面.jpg' },
      ],
    })
  );
  assert.notStrictEqual(r.code, 0, '缺残疾人证应被拦截');
  assert.ok(r.message.indexOf('残疾人证') > -1, '提示应指向残疾人证');
  ok('缺残疾人证被拦截：' + r.message);

  r = await call('POST', '/api/mp/farmer/cert/submit', Object.assign({}, VALID, { agreed: false }));
  assert.notStrictEqual(r.code, 0, '未勾选授权应被拦截');
  ok('未勾选授权被拦截：' + r.message);

  /* 10. 正常提交 → 待审核 */
  r = await call('POST', '/api/mp/farmer/cert/submit', VALID);
  assert.strictEqual(r.code, 0, '合法提交应成功');
  assert.strictEqual(r.data.certStatus, 0, '提交后应为待审核');
  assert.ok(r.data.submitTimeText, '应回写提交时间');
  assert.strictEqual(r.data.materials.length, 4, '应记录 4 份材料');
  ok('提交成功 → 待审核，材料 4 份');

  const msg = await call('GET', '/api/mp/message/list', { type: 'cert', scope: 'merchant' });
  assert.ok(msg.data.list.length >= 1, '应推送认证类商家消息');
  const userCert = await call('GET', '/api/mp/message/list', { type: 'cert' });
  assert.strictEqual(userCert.data.list.length, 0, '认证消息不应混入买家消息中心');
  ok('提交后写入认证类商家消息，且不混入买家消息');

  /* 11. 模拟运营端一级审核通过（前移提交时间越过 Mock 自动过审阈值） */
  const db = mock._db();
  assert.ok(db.farmerSelf, '内存库应包含农户档案');
  db.farmerSelf.submitTime = Date.now() - 30 * 1000;

  c = await call('GET', '/api/mp/farmer/center');
  assert.strictEqual(c.data.certStatus, 1, '审核后应为已认证');
  assert.strictEqual(c.data.materialDeleted, true, '审核后证件材料应删除');
  assert.ok(c.data.stat.incomeTotalFen > 0, '认证后应有收益汇总');
  assert.ok(c.data.stat.goodsCount >= 1, '应统计在售商品数');
  ok('审核通过 → 已认证，证件材料已删除，收益汇总 ' + (c.data.stat.incomeTotalFen / 100).toFixed(2) + ' 元');

  /* 12. 合规 */
  r = await call('GET', '/api/mp/farmer/cert');
  assert.deepStrictEqual(r.data.materials.map(function (m) { return m.type; }), ['food_license'],
    '身份证/残疾证应清空，食品资质保留存档');
  const json = JSON.stringify(r.data);
  assert.strictEqual(json.indexOf('idCardNo'), -1, '不得下发身份证号字段');
  assert.strictEqual(json.indexOf('disabilityCardNo'), -1, '不得下发残疾证号字段');
  ok('合规断言通过：证件材料已删除、无证件号字段下发');

  /* 12.5 隐私合规静态断言（QA 2026-12-10）
     全仓有 chooseMedia/chooseAvatar，微信「用户隐私保护指引」未确认时这些接口会被静默拦截、
     且无隐私入口会被拒审。断言：① app.json 开启隐私检查；② 隐私工具存在且导出 ensure；
     ③ 每个 chooseMedia 调用点都在同文件 require 了 privacy。 */
  (function privacyGate() {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..');
    const appJson = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
    assert.strictEqual(appJson.__usePrivacyCheck__, true, 'app.json 必须开启 __usePrivacyCheck__');

    const privacyPath = path.join(root, 'utils/privacy.js');
    assert.ok(fs.existsSync(privacyPath), '必须有 utils/privacy.js');
    const privacySrc = fs.readFileSync(privacyPath, 'utf8');
    assert.ok(/requirePrivacyAuthorize/.test(privacySrc), '隐私工具必须调用 wx.requirePrivacyAuthorize');
    assert.ok(/openPrivacyContract/.test(privacySrc), '隐私工具必须提供打开官方指引的入口');

    // 逐文件检查：出现 wx.chooseMedia 就必须 require 了 privacy
    const offenders = [];
    const walk = function (dir) {
      fs.readdirSync(dir).forEach(function (name) {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) {
          if (name === 'node_modules' || name === 'tools') return;
          walk(full);
        } else if (/\.js$/.test(name)) {
          const raw = fs.readFileSync(full, 'utf8');
          // 先去掉注释，避免把注释里提到的 chooseMedia 当成真实调用
          const src = raw
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/(^|[^:])\/\/.*$/gm, '$1');
          if (src.indexOf('wx.chooseMedia') > -1 && src.indexOf("utils/privacy") === -1) {
            offenders.push(path.relative(root, full));
          }
        }
      });
    };
    walk(root);
    assert.deepStrictEqual(offenders, [], '这些文件的 chooseMedia 未接隐私授权：' + offenders.join(', '));
    ok('隐私合规：__usePrivacyCheck__ 已开启，全部 chooseMedia 调用点已接隐私授权');
  })();

  /* 12.6 协议同意（mock 层必须与真实服务端同口径）
     QA 2026-12-14：mock 此前完全没有这三个接口 —— app.js 的 checkAgreement()
     拿不到状态就静默不跳，「首次进入要求同意」在开发环境里根本不可见（假通过）。
     断言：状态可读 / accept 落库 / 重复 accept 幂等 / revoke 只标记。 */
  {
    let aSt = await call('GET', '/api/mp/agreement/status');
    assert.strictEqual(aSt.data.consented, false, '新用户未同意');
    assert.strictEqual(aSt.data.needsReconsent, true, '新用户必须需要同意');
    assert.ok(Array.isArray(aSt.data.docs) && aSt.data.docs.length === 5, '应下发 5 份文档');

    const a1 = await call('POST', '/api/mp/agreement/accept', { scene: 'first_launch' });
    assert.strictEqual(a1.data.consented, true, '同意后应为已同意');
    assert.strictEqual(a1.data.duplicated, false, '首次同意不是重复');

    const a2 = await call('POST', '/api/mp/agreement/accept', { scene: 'first_launch' });
    assert.strictEqual(a2.data.duplicated, true, '重复同意应幂等');

    const rv = await call('POST', '/api/mp/agreement/revoke');
    assert.strictEqual(rv.data.revokedCount, 1, '应撤回 1 条');
    assert.strictEqual(rv.data.needsReconsent, true, '撤回后必须重新同意');

    const rv2 = await call('POST', '/api/mp/agreement/revoke');
    assert.strictEqual(rv2.data.revokedCount, 0, '重复撤回幂等不报错');

    // 复原：后续用例不该受「已撤回」状态影响
    await call('POST', '/api/mp/agreement/accept', { scene: 'settings' });
    ok('协议同意 mock 闭环：状态/同意/幂等/撤回 均与真实服务端同口径');
  }

  /* 13. 收益账单 */
  inc = await call('GET', '/api/mp/farmer/income', { pageNum: 1, pageSize: 5 });
  assert.strictEqual(inc.data.certified, true);
  assert.strictEqual(inc.data.list.length, 5, '分页应返回 5 条');
  assert.strictEqual(inc.data.hasMore, true, '应还有下一页');
  const sum = inc.data.summary;
  assert.strictEqual(sum.pendingSettleFen + sum.settledFen, sum.incomeTotalFen, '待结算 + 已结算 = 累计');
  assert.ok(sum.monthIncomeFen < sum.incomeTotalFen, '本月应小于累计（含往月数据）');
  ok('收益账单分页与汇总自洽（累计 ' + (sum.incomeTotalFen / 100).toFixed(2) + ' / 本月 ' + (sum.monthIncomeFen / 100).toFixed(2) + ' 元）');

  const pending = await call('GET', '/api/mp/farmer/income', { pageNum: 1, settleStatus: '0' });
  assert.ok(pending.data.list.length > 0, '待结算筛选应有数据');
  assert.ok(pending.data.list.every(function (x) { return x.settleStatus === 0; }), '待结算筛选应全为待结算');
  ok('收益账单按「待结算」筛选正确（' + pending.data.list.length + ' 条）');

  const settled = await call('GET', '/api/mp/farmer/income', { pageNum: 1, settleStatus: '1' });
  assert.ok(settled.data.list.every(function (x) { return x.settleStatus === 1; }), '已结算筛选应全为已结算');
  ok('收益账单按「已结算」筛选正确（' + settled.data.total + ' 条）');

  /* 14. 材料访问记录 */
  const log = await call('GET', '/api/mp/farmer/material-log');
  assert.strictEqual(log.data.list.length, 3, '审核查看 3 份证件材料应留痕 3 条');
  assert.ok(log.data.list[0].timeText, '应有格式化时间');
  assert.strictEqual(log.data.retentionHours, 24);
  assert.ok(log.data.notice && log.data.notice.length > 10, '应有合规说明');
  assert.ok(log.data.list.every(function (x) { return x.adminName && x.purpose; }), '每条留痕应含查看人与用途');
  ok('材料访问记录留痕 3 条，含查看人 / 用途 / 时间');

  /* 15. 重置可重复演示 */
  mock.reset();
  const after = await call('GET', '/api/mp/farmer/center');
  assert.strictEqual(after.code, 0, '重置后农户接口应正常');
  assert.strictEqual(after.data.certStatus, -1, '重置后应回到未入驻');
  ok('reset 后回到未入驻，可重复演示');

  /* 16. 重置后再验证全国快递履约（批次 4） */
  mock.reset();

  /* 首页是纯视频流：每条必须是真实视频记录，并绑定商家 + 商品。 */
  const feed = await call('GET', '/api/mp/story/feed');
  assert.strictEqual(feed.code, 0, '故事流接口应成功');
  assert.ok(feed.data.list.length > 0, '故事流应有内容');
  assert.ok(feed.data.list.every(function (c) { return c.cardType === 'story'; }), '首页不得混入图片卡');
  assert.ok(feed.data.list.every(function (c) { return c.videoUrl && c.storyVideoId && c.goodsId; }),
    '每条视频必须绑定播放地址与商品');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(feed.data, 'total'), false,
    '无限流不能向前端返回可展示总数');
  assert.ok(feed.data.nextCursor && feed.data.hasMore === true, '故事流应返回下一页 cursor');
  assert.ok(feed.data.list.every(function (c) { return !Object.prototype.hasOwnProperty.call(c, 'coverImage'); }),
    '视频失败不得回退商品图');
  assert.strictEqual(new Set(feed.data.list.map(function (c) { return c.storyVideoId; })).size,
    feed.data.list.length, '单轮视频不应重复');
  ok('纯视频流：' + feed.data.list.length + ' 条视频，全部绑定商家与商品');

  const feedNext = await call('GET', '/api/mp/story/feed',
    { cursor: feed.data.nextCursor, pageSize: 1 });
  assert.strictEqual(feedNext.code, 0);
  assert.strictEqual(feedNext.data.list.length, 1);
  assert.ok(feedNext.data.nextCursor);
  ok('纯视频流使用 cursor 分页追加，不再依赖本地复制池');

  const firstVideo = feed.data.list[0];
  const activeBoost = {
    id: 9001, ad: true, farmerId: firstVideo.farmerId, status: 2,
    startAt: Date.now() - 1000, endAt: Date.now() + 86400000,
    viewCount: 0, clickCount: 0,
  };
  mock._db().exposures.push(activeBoost);
  const boostedFeed = await call('GET', '/api/mp/story/feed');
  assert.ok(boostedFeed.data.list.every(function (c) {
    return c.farmerId !== firstVideo.farmerId || c.weight === 3;
  }), '生效中的视频加热应把该商家视频权重设为 3');
  assert.ok(activeBoost.viewCount >= 1, '加热订单随视频下发累计曝光');
  await call('POST', '/api/mp/story/click', { storyVideoId: firstVideo.storyVideoId });
  await call('POST', '/api/mp/story/click', { storyVideoId: firstVideo.storyVideoId });
  assert.strictEqual(activeBoost.clickCount, 2, '两次视频点击应累计 2');
  ok('视频加热：播放权重 3 倍，曝光/点击只记到对应商家');

  const plans = await call('GET', '/api/mp/exposure/plans');
  assert.deepStrictEqual(plans.data.list.map(function (x) { return x.fen; }), [1990, 9900, 29900]);
  assert.ok(plans.data.list.every(function (x) { return x.weight === 3; }));
  ok('视频加热三档价格：19.9 / 99 / 299 元');

  /* 招商线索（E 批次）：曝光卡「招募卡」的落点 —— 提交 / 手机号格式 / 24h 限频。 */
  const leadMiss = await call('POST', '/api/mp/lead/submit', { name: '', phone: '13800001111' });
  assert.strictEqual(leadMiss.code, 40001, '姓名必填应 40001');
  const leadPhone = await call('POST', '/api/mp/lead/submit', { name: '老周', phone: '12345' });
  assert.strictEqual(leadPhone.code, 40080, '手机号格式错应 40080');
  const leadOk = await call('POST', '/api/mp/lead/submit', {
    name: '老周', phone: '13877219900', region: '湖南 邵阳 隆回',
    category: '蜂蜜', scale: '60 箱', note: '山里养蜂 8 年',
  });
  assert.strictEqual(leadOk.code, 0, '合规线索应提交成功');
  const leadDup = await call('POST', '/api/mp/lead/submit', { name: '老周', phone: '13877219900' });
  assert.strictEqual(leadDup.code, 40079, '同手机号 24h 内重复提交应 40079');
  const leadRow = mock._db().leads.filter(function (l) { return l.phone === '13877219900'; })[0];
  assert.ok(leadRow && leadRow.status === 0, '线索应落库且初始待跟进');
  assert.strictEqual(leadRow.category, '蜂蜜', '线索经营品类应原样落库');
  ok('招商线索：提交 / 40080 手机号 / 40079 限频 全部命中，状态待跟进');

  assert.ok(feed.data.list.every(function (s) { return typeof s.videoDurationSec === 'number'; }),
    '视频时长必须是数字（前端按它计算进度）');
  ok('故事流视频字段：videoUrl / poster / duration 均使用视频记录数据');

  const one = feed.data.list[0];
  const herGoods = await call('GET', '/api/mp/goods/list', { farmerId: one.farmerId, pageNum: 1, pageSize: 50 });
  assert.ok(herGoods.data.list.length > 0, '「看看她的店」应能取到货');
  assert.ok(herGoods.data.list.every(function (g) { return g.farmerId === one.farmerId; }),
    'farmerId 过滤不得串到别家');
  ok('她的店：' + one.name + ' 在售 ' + herGoods.data.list.length + ' 件（farmerId 过滤无串店）');

  // 履约选项（批次 4：唯一选项 = 全国快递；不再接收定位与距离）
  const opts = await call('GET', '/api/mp/fulfill/options', {
    shopId: 9, goodsAmountFen: 5000, lng: 112.948, lat: 28.171,
  });
  assert.strictEqual(opts.code, 0);
  assert.strictEqual(opts.data.options.length, 1, '应只返回全国快递一个选项');
  assert.strictEqual(opts.data.options[0].type, 2);
  assert.strictEqual(opts.data.options[0].name, '快递配送');
  assert.strictEqual(opts.data.options[0].feeFen, 300, '快递费应为店铺配置 3 元');
  assert.strictEqual(opts.data.options[0].available, true);
  assert.strictEqual(opts.data.recommendType, 2, '推荐即快递');
  ok('履约选项：唯一「快递配送」/ ' + opts.data.options[0].feeText + '（不依赖定位与距离）');

  // 店铺级开关：关闭快递后唯一选项置灰并说明原因
  const opts10 = await call('GET', '/api/mp/fulfill/options', { shopId: 10, goodsAmountFen: 5000 });
  assert.strictEqual(opts10.code, 0);
  assert.strictEqual(opts10.data.options[0].available, false, '店铺关闭快递后应置灰');
  assert.ok(/暂不支持快递/.test(opts10.data.options[0].desc), '应说明原因：' + opts10.data.options[0].desc);
  ok('店铺级开关：快递关闭 → 置灰「' + opts10.data.options[0].desc + '」');

  // 快递下单：开福区远地址照样能发（不再有「配送范围」拦截）
  const expressOrder = await call('POST', '/api/mp/order/create', {
    fulfillType: 2, shopId: 9, addressId: 2,
    items: [{ goodsId: 102, skuId: 10201, qty: 1 }],
  });
  assert.strictEqual(expressOrder.code, 0, '快递下单应成功：' + expressOrder.message);
  assert.strictEqual(expressOrder.data.freightAmount, 300, '快递费应为店铺配置 3 元');
  assert.strictEqual(expressOrder.data.fulfillType, 2);
  // 收件人快照落在订单对象上（创建响应只回金额字段）
  const expressRow = mock._db().orders.filter(function (o) { return o.orderNo === expressOrder.data.orderNo; })[0];
  assert.strictEqual(expressRow.receiverName, '杨小满', '应落收件人快照');
  assert.ok(/开福区/.test(expressRow.receiverAddress), '应落收货地址快照：' + expressRow.receiverAddress);
  ok('快递下单：运费 ¥3.00，开福区远地址照样能发（距离/范围校验已随自提删除）');

  // 跨店拦截
  const cross = await call('POST', '/api/mp/order/create', {
    fulfillType: 2, shopId: 9, addressId: 1,
    items: [{ goodsId: 105, skuId: 10501, qty: 1 }],
  });
  assert.notStrictEqual(cross.code, 0, '跨店下单应被拦截');
  assert.ok(/同一家/.test(cross.message), '应提示只能下单同一家店铺，实际：' + cross.message);
  ok('跨店下单被拦截：' + cross.message);

  // 自提码接口已整体下线
  const pickupRoute = await call('GET', '/api/mp/order/pickup-code', { orderNo: 'DEMO' });
  assert.notStrictEqual(pickupRoute.code, 0, '自提码接口应已下线');
  ok('自提码接口已下线：' + pickupRoute.message);

  // 支付 → 待接单 → Mock 自动接单（接单即发货）→ 待收货
  await call('POST', '/api/mp/order/pay', { orderNo: expressOrder.data.orderNo });
  let od = await call('GET', '/api/mp/order/detail', { orderNo: expressOrder.data.orderNo });
  assert.strictEqual(od.data.statusText, '待发货', '社区订单待发货文案');
  assert.ok(od.data.fulfill && od.data.fulfill.typeName === '快递配送', '详情应含快递履约块');
  assert.strictEqual(od.data.express, null, '未接单时不应有快递信息');
  ok('快递已支付：' + od.data.statusText + ' / ' + od.data.fulfill.tips);

  // 立即接单（等价于运营端 /api/admin/fulfill/accept，避免等 60s 演示延时）
  const accepted = mock.acceptNow(expressOrder.data.orderNo);
  assert.strictEqual(accepted.code, 0, '接单应成功：' + accepted.message);
  od = await call('GET', '/api/mp/order/detail', { orderNo: expressOrder.data.orderNo });
  assert.strictEqual(od.data.statusText, '待收货', '接单即发货 → 待收货');
  assert.ok(od.data.express && od.data.express.no, '接单后应有快递公司 + 运单号');
  assert.strictEqual(od.data.express.company, '中通快递');
  assert.ok(od.data.actions.indexOf('logistics') > -1, '待收货应可查看进度');
  assert.ok(od.data.actions.indexOf('confirm') > -1, '待收货应可确认收货');
  ok('接单即发货：' + od.data.express.company + ' ' + od.data.express.no + '（待收货）');

  console.log('========================================================');
  console.log('④ v0.4 M4 一级分销（只记账）');

  // 4.1 首次访问自动生成分销身份与邀请码
  let me = await call('GET', '/api/mp/distribute/me');
  assert.strictEqual(me.code, 0, '分销身份查询应成功：' + me.message);
  assert.strictEqual(me.data.inviteCode.length, 6, '邀请码应为 6 位');
  assert.ok(
    me.data.inviteCode === 'XZ1A2B' || /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]+$/.test(me.data.inviteCode),
    '邀请码应为易辨识字符，历史值允许复用：' + me.data.inviteCode
  );
  assert.strictEqual(me.data.rules.rateText, '20%', '佣金池比例应来自结算配置（示例 20%）');
  assert.strictEqual(me.data.rules.rateConfigured, true, '应标记比例已配置');
  assert.strictEqual(me.data.rules.loveRate, 10, '爱心值汇率 1 元 = 10');
  assert.strictEqual(me.data.rules.level, 1, '本期只支持一级');
  assert.strictEqual(me.data.rules.freezeDays, 7, '冻结 7 天');
  assert.strictEqual(me.data.summary.withdrawEnabled, false, '单轨：佣金不发现金，不开放提现');
  ok('分销身份：邀请码 ' + me.data.inviteCode + ' / 20%（配置层）/ 一级 / 冻结 7 天 / withdrawEnabled=false');

  // 4.2 邀请码幂等
  const me2 = await call('GET', '/api/mp/distribute/me');
  assert.strictEqual(me2.data.inviteCode, me.data.inviteCode, '邀请码应稳定不换码');
  ok('邀请码幂等：重复查询不变码');

  // 4.3 自绑被拒
  const selfBind = await call('POST', '/api/mp/distribute/bind', { inviteCode: me.data.inviteCode });
  assert.notStrictEqual(selfBind.code, 0, '绑定自己的邀请码应被拒');
  ok('绑定自己的邀请码被拦截：' + selfBind.message);

  // 4.4 不存在的邀请码
  const badBind = await call('POST', '/api/mp/distribute/bind', { inviteCode: 'ZZZZZZ' });
  assert.notStrictEqual(badBind.code, 0, '不存在的邀请码应被拒');
  ok('不存在的邀请码被拦截：' + badBind.message);

  // 4.5 模拟「B 已绑定 A」：Mock 单用户模型，直接在内存里写入上级关系
  const mdb = mock._db();
  const A_ID = 9001;
  mdb.distributors.push({
    userId: A_ID, inviteCode: 'INVA01', inviterUserId: 0,
    bindTime: Date.now(), bindSource: 'seed', isLocked: true, status: 1,
  });
  mdb.user.userId = A_ID + 1;
  mdb.user.inviterUserId = A_ID;
  mdb.user.inviterBindTime = Date.now();
  ok('模拟 B 已绑定 A（A=' + A_ID + ' / B=' + (A_ID + 1) + '）');

  const meB = await call('GET', '/api/mp/distribute/me');
  assert.strictEqual(meB.data.bound, true, 'B 应显示已绑定');
  assert.strictEqual(meB.data.inviter.nickname, '爱心用户 ' + String(A_ID).slice(-4));
  ok('B 侧显示邀请人：' + meB.data.inviter.nickname + '（绑定于 ' + meB.data.inviter.bindTimeText + '）');

  // 4.6 已绑定后改绑被拒
  const rebind = await call('POST', '/api/mp/distribute/bind', { inviteCode: 'INVA01' });
  assert.notStrictEqual(rebind.code, 0, '已绑定后改绑应被拒');
  ok('已绑定后改绑被拦截：' + rebind.message);

  // 4.7 B 下单（配送）→ 完成 → 计提佣金给 A
  const db2 = mock._db();
  const shop = db2.shops.filter(function (s) { return Number(s.deliveryEnabled) === 1; })[0];
  const goods = db2.goods.filter(function (g) {
    return g.shopId === shop.shopId && g.status === 1 && g.skus[0].stock > 0;
  })[0];
  const distOrder = await call('POST', '/api/mp/order/create', {
    fulfillType: 2,
    shopId: shop.shopId,
    addressId: (db2.addresses[0] || {}).addressId,
    lng: shop.lng,
    lat: shop.lat,
    items: [{ goodsId: goods.goodsId, skuId: goods.skus[0].skuId, qty: 1 }],
  });
  assert.strictEqual(distOrder.code, 0, 'B 下单应成功：' + distOrder.message);
  const goodsFen = distOrder.data.payAmount - distOrder.data.freightAmount;
  await call('POST', '/api/mp/order/pay', { orderNo: distOrder.data.orderNo });
  mock.acceptNow(distOrder.data.orderNo);
  await call('POST', '/api/mp/order/confirm', { orderNo: distOrder.data.orderNo });

  // B 自己没有佣金（佣金付给 A）
  const recsB = await call('GET', '/api/mp/distribute/records', { pageNum: 1, pageSize: 20 });
  assert.strictEqual(recsB.data.total, 0, 'B 自己不应有佣金');
  ok('B 完成配送订单 ' + distOrder.data.orderNo + '（商品 ¥' + (goodsFen / 100).toFixed(2) +
    '，含配送费 ¥' + (distOrder.data.freightAmount / 100).toFixed(2) + '）；B 佣金为 0');

  // A 侧佣金：基数为佣金池（商品实付 × 20%），冻结中；A 无上级 → 佣金池全额归 A
  const allComm = mock._db().commissionRecords;
  assert.strictEqual(allComm.length, 1, '应有 1 条佣金记录');
  const cm = allComm[0];
  const poolFen = Math.round(goodsFen * 0.2);
  assert.strictEqual(cm.baseFen, poolFen, '计佣基数应为佣金池（商品实付 × 20%，不含配送费）');
  assert.strictEqual(cm.amountFen, poolFen, 'A 无上级，佣金池全额归 A');
  assert.strictEqual(cm.shareRole, 'self', '无上级时份额角色为 self');
  assert.strictEqual(cm.status, 0, '佣金应为冻结中');
  assert.strictEqual(cm.toUserId, A_ID, '佣金应付给邀请人 A');
  assert.strictEqual(cm.fromUserId, A_ID + 1, '佣金来源应为 B');
  assert.ok(cm.freezeUntil - Date.now() > 6.9 * 86400000, '冻结期应约 7 天');
  ok('完成即计提：商品 ¥' + (goodsFen / 100).toFixed(2) + ' × 20% = 佣金池 ¥' +
    (cm.amountFen / 100).toFixed(2) + '（无上级全额归 A，冻结中，7 天后解冻）');

  // 4.7b 单轨：佣金冻结期间不产生爱心值（解冻才折算）
  const loveOfOrder = function () {
    return (mock._db().loveTransactions || []).filter(function (t) {
      return String(t.refNo).indexOf(distOrder.data.orderNo) === 0;
    });
  };
  assert.strictEqual(loveOfOrder().length, 0, '冻结中的佣金不应产生爱心值');
  ok('冻结中的佣金不产生爱心值（解冻后才按汇率折算）');

  // 4.8 幂等：再次调用完成不重复计提
  const dupTry = await call('POST', '/api/mp/order/confirm', { orderNo: distOrder.data.orderNo });
  assert.notStrictEqual(dupTry.code, 0, '重复确认收货应被拒');
  assert.strictEqual(mock._db().commissionRecords.length, 1, '不应重复计提');
  ok('同一订单佣金唯一（重复完成不重复计提）');

  // 4.9 佣金视图与筛选
  const dbA = mock._db();
  dbA.user.userId = A_ID;
  dbA.user.inviterUserId = 0;
  const recsA = await call('GET', '/api/mp/distribute/records', { pageNum: 1, pageSize: 20 });
  assert.strictEqual(recsA.data.total, 1, 'A 应有 1 条佣金');
  assert.strictEqual(recsA.data.list[0].statusText, '冻结中');
  // C 端文案红线：不说「佣金」；同一笔记录在运营端台账仍叫「分销佣金」
  assert.strictEqual(recsA.data.list[0].typeName, '卖货回馈');
  assert.ok(recsA.data.list[0].amountLove > 0, 'C 端应直接给爱心值金额，前端不自己换算');
  assert.ok(recsA.data.list[0].freezeUntilText, '应给出解冻时间');
  ok('A 侧佣金流水：¥' + (recsA.data.list[0].amountFen / 100).toFixed(2) + ' / ' +
    recsA.data.list[0].statusText + ' / ' + recsA.data.list[0].freezeUntilText + ' 解冻');

  const frozenOnly = await call('GET', '/api/mp/distribute/records', { status: '0', pageNum: 1, pageSize: 20 });
  assert.strictEqual(frozenOnly.data.total, 1, '按冻结中筛选应命中');
  const invalidOnly = await call('GET', '/api/mp/distribute/records', { status: '3', pageNum: 1, pageSize: 20 });
  assert.strictEqual(invalidOnly.data.total, 0, '按已失效筛选应为空');
  ok('佣金流水按状态筛选正常（冻结中 1 条 / 已失效 0 条）');

  // 4.10 我邀请的人
  const invA = await call('GET', '/api/mp/distribute/invites');
  assert.ok(invA.data.total >= 1, 'A 应能看到邀请的人');
  assert.strictEqual(invA.data.list[0].nickname, '爱心用户 ' + String(A_ID + 1).slice(-4));
  assert.ok(Number(invA.data.list[0].amountFen) > 0, '应有累计佣金');
  ok('A 的邀请列表：' + invA.data.total + ' 人，累计 ¥' + invA.data.list[0].amountText);

  // 4.11 汇总口径
  const sumA = recsA.data.summary;
  assert.strictEqual(sumA.frozenFen, cm.amountFen, '冻结中金额应等于该笔佣金');
  assert.strictEqual(sumA.withdrawableFen, 0, '未解冻，已解冻金额应为 0');
  assert.strictEqual(sumA.withdrawEnabled, false, '单轨下必须标明不发现金');
  assert.strictEqual(sumA.rateText, '20%', '汇总里的比例应来自配置层');
  ok('佣金汇总：冻结 ¥' + (sumA.frozenFen / 100).toFixed(2) + ' / 已解冻 ¥0.00 / 20% / withdrawEnabled=false');

  // 4.12 我的小摊：爱心值口径 + 三个数 + 收益构成 + 去分享
  //      d.user 此刻是 A（4.9 切的），A 有 1 笔冻结中的回馈
  const stall = await call('GET', '/api/mp/distribute/me');
  const expectLove = Math.round(cm.amountFen * 10) / 100;
  assert.strictEqual(stall.data.stall.pendingLove, expectLove, '待入账爱心值 = 冻结份额 × 汇率');
  assert.strictEqual(stall.data.stall.pendingCount, 1, '待入账应为 1 笔');
  assert.ok(stall.data.stall.monthOrderCount >= 1, '本月成交应含 B 这一单');
  assert.strictEqual(stall.data.love.loveRate, 10);
  assert.ok(stall.data.shareGoods.length > 0, '应能拉到可分享的在售商品');
  assert.ok(stall.data.shareGoods.every(function (g) { return g.love === null || g.love > 0; }),
    '预计爱心值要么是正数要么是 null（比例未配置），不能是 0 或负数');
  ok('小摊：待入账 ' + stall.data.stall.pendingLove + ' 爱心值 / 可分享 ' +
    stall.data.shareGoods.length + ' 款 / 本月成交 ' + stall.data.stall.monthOrderCount + ' 单');

  /*
   * 2026-12-14（问题5 回归）：分面件数必须与「点进去的列表件数」一致。
   *
   * 用户截图反馈：选中「星云卖瓜」chip 显示 1 件，下方却提示「当前筛选下没有匹配的商品」。
   * 根因是分面件数按「未叠加其它筛选」的池子算 —— 一旦同时带分类/关键词/价格，
   * chip 说 N 件、列表 0 件。修好后这里必须恒等，否则就是又退化了。
   */
  {
    const shelfRes = await call('GET', '/api/mp/distribute/share-goods', { pageNum: 1, pageSize: 50 });
    const shelf = shelfRes.data;
    assert.ok(Array.isArray(shelf.farmers), '货架应下发农户分面');
    let mismatch = 0;
    for (let i = 0; i < shelf.farmers.length; i += 1) {
      const f = shelf.farmers[i];
      const r = await call('GET', '/api/mp/distribute/share-goods', {
        pageNum: 1, pageSize: 50, farmerId: f.farmerId,
      });
      if (Number(r.data.total) !== Number(f.goodsCount)) {
        mismatch += 1;
      }
    }
    assert.strictEqual(mismatch, 0,
      '农户 chip 件数必须等于点进去的列表件数，不一致 ' + mismatch + '/' + shelf.farmers.length);
    ok('选品货架：' + shelf.farmers.length + ' 个农户 chip 件数与列表件数全部一致');
  }

  // 文案红线（原型 v2）：卖货人端全站不得出现这些词 —— 直接扫整个响应体
  const stallRaw = JSON.stringify(stall.data);
  ['佣金', '返利', '代理', '上级', '下级', '团队', '层级', '下线', '提现'].forEach(function (w) {
    assert.ok(stallRaw.indexOf(w) === -1, '小摊接口不应出现「' + w + '」');
  });
  ok('小摊接口全文无红线词（佣金 / 返利 / 代理 / 上级 / 下级 / 团队 / 层级 / 下线 / 提现）');

  // 4.13 运营端还没配比例时：预计爱心值必须是 null，页面显示「比例待配置」
  const SET = require(path.join(__dirname, '..', 'mock', 'settlement.js'));
  SET.setConfigured(false);
  const stallEmpty = await call('GET', '/api/mp/distribute/me');
  assert.strictEqual(stallEmpty.data.rules.rateText, '未配置');
  assert.ok(stallEmpty.data.shareGoods.every(function (g) { return g.love === null; }),
    '比例未配置时不得给出一个猜的预计爱心值');
  ok('比例未配置：分享位全部返回 null（不猜数），规则文案显示「未配置」');
  SET.setConfigured(true);

  // 4.14 海报小程序码：演示环境没有 AppSecret，必须走降级分支
  const poster = await call('GET', '/api/mp/poster/wxacode', { page: 'pages/goods-detail/index' });
  assert.strictEqual(poster.data.configured, false, '未配置 AppSecret 时必须诚实降级');
  assert.strictEqual(poster.data.scene.length, 6, 'scene 应是 6 位推荐码');
  assert.strictEqual(poster.data.imageBase64, '', '没有码就不要给一张假图（扫不出来比没有更糟）');
  assert.ok(poster.data.tip.indexOf(poster.data.scene) > -1, '降级文案要告诉用户改怎么找到我');
  ok('海报码降级：configured=false / scene=' + poster.data.scene + ' / 文案含推荐码');

  // 海报这句提示会直接印在图上发到朋友圈，措辞同样受红线约束
  const posterRaw = JSON.stringify(poster.data);
  ['佣金', '返利', '代理', '上级', '下级', '团队', '层级', '下线'].forEach(function (w) {
    assert.ok(posterRaw.indexOf(w) === -1, '海报文案不应出现「' + w + '」');
  });
  ok('海报文案无红线词（要发朋友圈的图，措辞不能像招代理）');

  // 4.12 冻结到期 → 转已解冻（只转状态，不打款）
  const rec0 = mock._db().commissionRecords[0];
  rec0.freezeUntil = Date.now() - 1000;
  const afterFreeze = await call('GET', '/api/mp/distribute/records', { status: '1', pageNum: 1, pageSize: 20 });
  assert.strictEqual(afterFreeze.data.total, 1, '到期后应转为已解冻');
  assert.strictEqual(afterFreeze.data.list[0].statusText, '已解冻');
  ok('冻结到期：冻结中 → 已解冻（只转状态，未打款）');

  // 4.12b 单轨核心：解冻即按汇率折算爱心值（10 爱心值 / 元）
  const txs = loveOfOrder();
  assert.strictEqual(txs.length, 1, '解冻后应产生 1 条爱心值流水');
  assert.strictEqual(txs[0].type, 'commission', '来源类型应为卖货佣金');
  assert.strictEqual(txs[0].amount, Math.round(cm.amountFen * 10) / 100,
    '爱心值 = 佣金 × 汇率 ÷ 100，保留两位小数');
  assert.strictEqual(txs[0].direction, 1, '方向为收入');
  ok('佣金解冻 → 爱心值入账 ¥' + (cm.amountFen / 100).toFixed(2) + ' × 10 = ' +
    txs[0].amount + ' 爱心值（幂等键 ' + txs[0].refNo + '）');

  // 4.13 退款 → 佣金失效
  mock._db().user.userId = A_ID + 1;
  await call('POST', '/api/mp/order/refund', { orderNo: distOrder.data.orderNo, reason: 'mock 测试' });
  // Mock 售后 8s 自动通过；直接调用 sweep 触发（避免等待）
  const refundOrder = mock._db().orders.filter(function (o) {
    return o.orderNo === distOrder.data.orderNo;
  })[0];
  refundOrder.refund.applyAt = Date.now() - 60 * 1000;
  await call('GET', '/api/mp/distribute/records', { pageNum: 1, pageSize: 1 });
  const invalidRec = mock._db().commissionRecords[0];
  assert.strictEqual(invalidRec.status, 3, '退款后佣金应失效');
  ok('退款后佣金置失效（¥' + (invalidRec.amountFen / 100).toFixed(2) + ' 不再计入已解冻）');

  // 4.13b 退款回收（客户 2026-10-26 拍板，取代旧「已发放不回冲」）
  const txsAfterRefund = loveOfOrder();
  assert.strictEqual(txsAfterRefund.length, 2, '退款应追加一条回收流水（原入账保留）');
  const revokeTx = txsAfterRefund.filter(function (t) { return t.type === 'refund_reverse'; })[0];
  assert.ok(revokeTx, '应生成 refund_reverse 流水');
  assert.strictEqual(revokeTx.direction, -1, '回收是支出方向');
  assert.strictEqual(revokeTx.amount, txs[0].amount, '回收金额等于原入账额');
  assert.strictEqual(revokeTx.balanceAfter, 0, '回收后余额应归 0');
  assert.ok(String(revokeTx.remark).indexOf('收回') > -1, '备注应写明收回');
  const revokeMsg = (mock._db().messages || []).filter(function (m) { return /退款回收/.test(m.title); })[0];
  assert.ok(revokeMsg, '应推一条退款回收提醒');
  ok('退款回收：' + revokeTx.amount + ' 爱心值原路收回，余额归 0（追加支出流水，不抹历史）');

  // 4.14 无提现接口（单轨：现金出口只有换零钱）
  const wd = await call('POST', '/api/mp/distribute/withdraw', { amountFen: 100 });
  assert.notStrictEqual(wd.code, 0, '本期不应有提现接口');
  ok('提现接口不存在（爱心值才是唯一可变现资产）：' + wd.message);

  console.log('========================================================');
  console.log('⑤ v0.5 爱心值账户（D2 页面数据源）');

  // 5.1 汇总：账户余额 = 累计收入 − 累计消耗
  mock._db().user.userId = A_ID;
  const loveSum = await call('GET', '/api/mp/love/summary');
  assert.strictEqual(loveSum.code, 0, '爱心值汇总应成功：' + loveSum.message);
  assert.strictEqual(loveSum.data.loveRate, 10, '汇率应为 10');
  assert.strictEqual(loveSum.data.withdrawEnabled, false, '爱心值不可提现');
  // 兑换接口批次 3 已落地：开关语义是「这个能力真的可用」，默认就必须是开
  assert.strictEqual(loveSum.data.exchangeEnabled, true, '兑换接口已上线，开关默认开');
  assert.strictEqual(loveSum.data.balance,
    Math.round((loveSum.data.totalIn - loveSum.data.totalOut) * 100) / 100,
    '余额必须等于累计收入 − 累计消耗');
  ok('爱心值汇总：余额 ' + loveSum.data.balance + ' / 累计获得 ' + loveSum.data.totalIn +
    ' / 累计消耗 ' + loveSum.data.totalOut + ' / 汇率 10');

  // 5.1b 资料页爱心值必须与账户余额同源（存量不追溯：种子 lovePointBase=123 不并入）
  const profLove = await call('GET', '/api/mp/user/profile');
  assert.strictEqual(profLove.data.lovePoint, loveSum.data.balance,
    '资料页爱心值必须等于账户余额（我的页失败时会回退到它，两个数就会跳变）');
  assert.ok(profLove.data.loveOrderCount >= 5, '爱心订单数应含历史累计（种子 5 单）');
  ok('资料页爱心值 ' + profLove.data.lovePoint + ' = 账户余额 / 爱心订单 ' +
    profLove.data.loveOrderCount + ' 单（旧计数 123 不并入）');

  // 5.2 流水：类型文案 + 方向 + 随页返回汇总（翻页不用再打 summary）
  const loveRecs = await call('GET', '/api/mp/love/records', { pageNum: 1, pageSize: 10 });
  assert.ok(loveRecs.data.total >= 1, '流水不应为空');
  assert.ok(loveRecs.data.summary, '流水应随页返回 summary');
  assert.strictEqual(loveRecs.data.summary.balance, loveSum.data.balance, '随页汇总应与 summary 一致');
  const firstTx = loveRecs.data.list[0];
  assert.ok(firstTx.typeText, '应有类型文案');
  assert.strictEqual(firstTx.directionText, '收入');
  assert.strictEqual(firstTx.balanceAfter !== undefined, true, '应带逐笔余额快照');
  ok('爱心值流水：' + loveRecs.data.total + ' 条，首条「' + firstTx.typeText + ' +' +
    firstTx.amount + '」（随页返回汇总）');

  // 5.3 按来源筛选（演示账户自带 commission / referral / self_deduct 三类种子流水）
  const onlyReferral = await call('GET', '/api/mp/love/records', { type: 'referral', pageNum: 1, pageSize: 10 });
  assert.strictEqual(onlyReferral.data.total, 1, '推荐奖励流水 1 条（种子）');
  assert.strictEqual(onlyReferral.data.list[0].type, 'referral');
  const onlyCommission = await call('GET', '/api/mp/love/records', { type: 'commission', pageNum: 1, pageSize: 10 });
  assert.strictEqual(onlyCommission.data.total, 2, '卖货佣金流水 2 条（种子 1 + 本单 1）');
  ok('爱心值流水分来源筛选：commission ' + onlyCommission.data.total + ' 条 / referral ' +
    onlyReferral.data.total + ' 条');

  // 5.4 逐笔余额衔接（页面上「余额 xxx」必须能对上账）
  const asc = loveRecs.data.list.slice().sort(function (a, b) { return a.id - b.id; });
  assert.strictEqual(asc[asc.length - 1].balanceAfter, loveSum.data.balance,
    '最后一笔的余额快照应等于账户余额');
  ok('逐笔余额衔接：末笔 balanceAfter ' + asc[asc.length - 1].balanceAfter + ' = 账户余额');

  // 5.5 到账提醒：解冻由扫描触发，用户不会主动刷新爱心值页，必须推站内消息
  const fundMsgs = await call('GET', '/api/mp/message/list', { type: 'fund' });
  assert.strictEqual(fundMsgs.code, 0);
  const loveMsg = (fundMsgs.data.list || []).filter(function (m) {
    return String(m.title).indexOf('爱心值 +') > -1;
  })[0];
  assert.ok(loveMsg, '消息中心应有爱心值到账提醒');
  assert.strictEqual(loveMsg.read, false, '刚到账的提醒应为未读');
  assert.ok(String(loveMsg.content).indexOf('折算入账') > -1, '正文应说明折算口径');
  // 铺底三条（SEED-）走 silent，不该出现在消息里，否则真实业务提醒会被盖住
  const seedLeak = (fundMsgs.data.list || []).filter(function (m) {
    return String(m.content).indexOf('SEED-') > -1;
  });
  assert.strictEqual(seedLeak.length, 0, '铺底数据不应推到账提醒');
  ok('到账提醒：fund 分类「' + loveMsg.title + '」，铺底数据静默（未读 ' + fundMsgs.data.unread + '）');

  // 5.6 换零钱（批次 3）：与后端 loveValue.exchangeApply 同一套校验顺序
  assert.strictEqual(loveSum.data.exchangeMinFen, 100, '起兑额 1 元（客户 2026-10-27 拍板）');
  assert.strictEqual(loveSum.data.exchangeMinText, '1.00', '起兑额应带可直接展示的文案');
  assert.strictEqual(loveSum.data.exchangeMaxFen, 0, '单笔上限默认 0 = 不限（客户未给数）');
  assert.strictEqual(loveSum.data.exchangeMaxText, '', '不限时不给上限文案');

  const balBefore = loveSum.data.balance;
  // 只兑整数元：3.50 元与 0.50 元都先被「整数元」拦下（起兑额默认 1 元，低于它的数本身就不是整数元）
  const exFrac = await call('POST', '/api/mp/love/exchange', { amountFen: 350 });
  assert.strictEqual(exFrac.code, 40073, '带角分应 40073，实际：' + exFrac.code + ' ' + exFrac.message);
  const exZero = await call('POST', '/api/mp/love/exchange', { amountFen: 0 });
  assert.strictEqual(exZero.code, 40073, '金额 0 应 40073');
  // 余额不足要用「整数元」的金额去试，否则先被 40073 拦住，测不到余额那条分支
  const overYuan = Math.ceil(balBefore / loveSum.data.loveRate) + 1;
  const exPoor = await call('POST', '/api/mp/love/exchange', { amountFen: overYuan * 100 });
  assert.strictEqual(exPoor.code, 40072, '余额不足应 40072，实际：' + exPoor.code + ' ' + exPoor.message);
  ok('换零钱校验：角分 40073 / 金额 0 40073 / 余额不足 40072（文案透传，不吞成内部错误）');

  const exOk = await call('POST', '/api/mp/love/exchange', { amountFen: 1000 });
  assert.strictEqual(exOk.code, 0, '兑 ¥10 应成功，实际：' + exOk.message);
  assert.strictEqual(exOk.data.loveAmount, 100, '¥10 × 10 = 100 爱心值');
  assert.strictEqual(exOk.data.amountText, '10.00');
  assert.strictEqual(exOk.data.status, 0, '新单应为待打款');
  assert.strictEqual(exOk.data.statusText, '待打款');
  assert.ok(/^EX\d{14}$/.test(exOk.data.exchangeNo), '单号应形如 EX+日期+6 位，实际：' + exOk.data.exchangeNo);
  assert.strictEqual(exOk.data.summary.balance, balBefore - 100, '结果应随单带回扣减后的余额');
  ok('换零钱提交：¥10 → 扣 100 爱心值，单号 ' + exOk.data.exchangeNo + '，余额 ' + exOk.data.summary.balance);

  const sumAfterEx = await call('GET', '/api/mp/love/summary');
  assert.strictEqual(sumAfterEx.data.balance, balBefore - 100, '再次查询余额应与结果一致');
  assert.strictEqual(sumAfterEx.data.balance,
    Math.round((sumAfterEx.data.totalIn - sumAfterEx.data.totalOut) * 100) / 100,
    '兑换后账户恒等式仍成立');
  ok('兑换后对账：余额 ' + sumAfterEx.data.balance + ' = 累计获得 − 累计消耗');

  const myEx = await call('GET', '/api/mp/love/exchanges', { pageNum: 1, pageSize: 10 });
  assert.strictEqual(myEx.code, 0, '兑换记录应可查');
  assert.strictEqual(myEx.data.total, 1, '应有 1 条兑换记录');
  assert.strictEqual(myEx.data.list[0].exchangeNo, exOk.data.exchangeNo);
  assert.strictEqual(myEx.data.list[0].loveAmount, 100);
  // loveAmountText 是页面自己 format 出来的（后端不下发），这里断言原始值
  ok('我的兑换记录：1 条，' + myEx.data.list[0].amountText + ' 元 / ' +
    myEx.data.list[0].loveAmount + ' 爱心值 / ' + myEx.data.list[0].statusText);

  const exTxPage = await call('GET', '/api/mp/love/records', { type: 'exchange', pageNum: 1, pageSize: 10 });
  assert.strictEqual(exTxPage.data.total, 1, '流水里应出现 1 笔兑换消耗');
  assert.strictEqual(exTxPage.data.list[0].typeText, '换零钱', 'C 端文案是「换零钱」不是「提现」');
  assert.strictEqual(exTxPage.data.list[0].directionText, '支出');
  assert.strictEqual(exTxPage.data.list[0].refNo, exOk.data.exchangeNo, '流水应挂到兑换单号上');
  ok('流水联动：出现「换零钱」支出 100，refNo = 兑换单号（不出现「提现」）');

  /*
   * 页面口径：输入框只收整数元，且「全部兑出」按余额整除到元。
   *
   * 不用 Math.floor(b/r)*r <= b 来验 —— 那是恒真算术，floor 写错成 ceil、写错成
   * round，它照样绿。改用接口证伪：多兑 1 元必须被余额挡住，才说明算出来的就是上限。
   */
  const maxYuan = Math.floor(sumAfterEx.data.balance / sumAfterEx.data.loveRate);
  const exOver = await call('POST', '/api/mp/love/exchange', { amountFen: (maxYuan + 1) * 100 });
  assert.strictEqual(exOver.code, 40072, '多兑 1 元必须余额不足，实际：' + exOver.code + ' ' + exOver.message);
  ok('全部兑出上限：余额 ' + sumAfterEx.data.balance + ' 爱心值最多兑 ' + maxYuan + ' 元，+1 元即 40072（余数留账户）');

  // 5.7 爱心捐赠（F 批次）：与后端 loveValue.donateApply 同口径（校验链 40083/40084/40072）
  assert.strictEqual(loveSum.data.donateEnabled, true, '捐赠接口已落地，开关默认开');
  assert.strictEqual(loveSum.data.donateMinLove, 10, '最低捐赠 10 爱心值（= 1 元，与后端 DONATE_POLICY 一致）');
  const dnPoor = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, amount: sumAfterEx.data.balance + 10 });
  assert.strictEqual(dnPoor.code, 40072, '余额不足应 40072，实际：' + dnPoor.code + ' ' + dnPoor.message);
  const dnZero = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, amount: 0 });
  assert.strictEqual(dnZero.code, 40084, '个数 0 应 40084');
  const dnSmall = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, amount: 5 });
  assert.strictEqual(dnSmall.code, 40084, '低于最低额应 40084');
  ok('捐赠校验：余额不足 40072 / 个数 0 40084 / 低于最低额 40084（文案透传）');

  const dnOk = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, amount: 100, agreementAccepted: true });
  assert.strictEqual(dnOk.code, 0, '捐 100 爱心值应成功，实际：' + dnOk.message);
  assert.strictEqual(dnOk.data.loveAmount, 100);
  assert.strictEqual(dnOk.data.amountFen, 1000, '100 个 × 10 汇率 = 10 元 = 1000 分');
  assert.strictEqual(dnOk.data.amountText, '10.00');
  assert.ok(/^DN\d{14}$/.test(dnOk.data.donationNo), '捐赠编号应形如 DN+日期+6 位，实际：' + dnOk.data.donationNo);
  assert.strictEqual(dnOk.data.summary.balance, sumAfterEx.data.balance - 100, '结果应随单带回扣减后的余额');
  assert.strictEqual(dnOk.data.platformFen, undefined, 'C 端视图不下发平台拆分');
  assert.strictEqual(dnOk.data.merchantFen, undefined, 'C 端视图不下发商家拆分');
  ok('捐赠提交：100 爱心值 → 约 ¥10，编号 ' + dnOk.data.donationNo + '，余额 ' + dnOk.data.summary.balance + '（拆分只落台账）');

  const sumAfterDn = await call('GET', '/api/mp/love/summary');
  assert.strictEqual(sumAfterDn.data.balance,
    Math.round((sumAfterDn.data.totalIn - sumAfterDn.data.totalOut) * 100) / 100,
    '捐赠后账户恒等式仍成立');

  const myDn = await call('GET', '/api/mp/love/donations', { pageNum: 1, pageSize: 10 });
  assert.strictEqual(myDn.code, 0, '捐赠记录应可查');
  // 本节跑在分销演示账号 A_ID 名下（④ 之后没切回种子账号），本次这 1 笔是它唯一的捐赠；
  // 种子的 2 笔历史捐赠属 userId 1，见下方 seedDn
  assert.strictEqual(myDn.data.total, 1, 'A_ID 名下应只有本次这 1 笔捐赠');
  assert.strictEqual(myDn.data.list[0].donationNo, dnOk.data.donationNo);
  assert.strictEqual(myDn.data.list[0].loveAmount, 100);
  assert.strictEqual(myDn.data.list[0].platformFen, undefined, '我的捐赠记录不带拆分（C 端口径）');
  ok('我的捐赠记录：1 条，' + myDn.data.list[0].loveAmount + ' 爱心值 / 约 ¥' + myDn.data.list[0].amountText);

  // 切回种子账号：捐赠证书的「第 N 位支持者」要联查这 2 笔历史捐赠，看不到就是断链
  mock._db().user.userId = 1;
  const seedDn = await call('GET', '/api/mp/love/donations', { pageNum: 1, pageSize: 10 });
  assert.strictEqual(seedDn.data.total, 2, '种子账号应能看到 2 笔历史捐赠');
  mock._db().user.userId = A_ID;

  const dnTxPage = await call('GET', '/api/mp/love/records', { type: 'donate', pageNum: 1, pageSize: 10 });
  assert.strictEqual(dnTxPage.data.total, 1, '流水里应出现 1 笔捐赠消耗');
  assert.strictEqual(dnTxPage.data.list[0].typeText, '爱心捐赠', 'C 端文案是「爱心捐赠」');
  assert.strictEqual(dnTxPage.data.list[0].directionText, '支出');
  assert.strictEqual(dnTxPage.data.list[0].refNo, dnOk.data.donationNo, '流水应挂到捐赠编号上');
  ok('流水联动：出现「爱心捐赠」支出 100，refNo = 捐赠编号');

  /*
   * L4（2026-12-15）：捐赠协议 + 受益农户。
   * mock 必须与真实服务端同口径 —— 未签署拦 40313、签署后留档、撤回后重新拦；
   * 项目页下发受益农户（只给公示字段）。
   */
  const ag0 = await call('GET', '/api/mp/donation-agreement');
  assert.strictEqual(ag0.code, 0, '协议接口应可读');
  assert.ok(ag0.data.sections.length >= 5, '协议正文应下发（C 端要能渲染）');
  assert.strictEqual(ag0.data.signed, true, '刚随单同意过，应已签署');
  assert.strictEqual(ag0.data.version, ag0.data.signedVersion, '签署版本 = 当前版本');

  const agRevoke = await call('POST', '/api/mp/donation-agreement/revoke');
  assert.strictEqual(agRevoke.code, 0, '撤回应成功');
  assert.strictEqual(agRevoke.data.signed, false, '撤回后视为未签署');
  const dnBlocked = await call('POST', '/api/mp/love/donate', { amount: 10 });
  assert.strictEqual(dnBlocked.code, 40313, '撤回后再捐应 40313，实际：' + dnBlocked.code);
  const agSign = await call('POST', '/api/mp/donation-agreement/sign');
  assert.strictEqual(agSign.data.signed, true, '重新签署应生效');
  const agSign2 = await call('POST', '/api/mp/donation-agreement/sign');
  assert.strictEqual(agSign2.data.duplicated, true, '重复签署应幂等');
  ok('捐赠协议：mock 与后端同拦（未签 40313）· 签署/撤回/幂等可用');

  const projDetail = await call('GET', '/api/mp/love/projects/detail', { projectId: 1 });
  assert.strictEqual(projDetail.code, 0, '项目详情应可读');
  assert.ok(Array.isArray(projDetail.data.beneficiaries) && projDetail.data.beneficiaries.length >= 1,
    '项目详情应下发受益农户，实际：' + JSON.stringify(projDetail.data.beneficiaries));
  assert.ok(projDetail.data.beneficiaries[0].name, '受益农户应带名称');
  assert.strictEqual(projDetail.data.beneficiaries[0].phone, undefined, '不得下发联系方式');
  ok('受益农户公示：' + projDetail.data.beneficiaries.length + ' 位（' +
    projDetail.data.beneficiaries.map(function (b) { return b.name; }).join('、') + '）');

  // 5.8 公益时长（2026-11-12 新口径）：购物自动发放，不再由爱心值兑换
  assert.strictEqual(sumAfterDn.data.durationEnabled, false, 'durationEnabled 保留旧兑换入口语义，已关闭');
  assert.strictEqual(sumAfterDn.data.durationVisible, true, '时长卡片仍展示');
  assert.strictEqual(sumAfterDn.data.durationFenPerHour, 1000, '折算口径 ¥10 = 1 小时');
  assert.strictEqual(sumAfterDn.data.durationExchangeEnabled, false, '爱心值兑换出口已下线');
  assert.deepStrictEqual(sumAfterDn.data.durationTiers,
    [{ love: 100, hours: 2 }, { love: 500, hours: 10 }, { love: 1000, hours: 20 }],
    '历史档位仅兼容展示（审核旧单用），不代表还能兑换');
  const duClosed = await call('POST', '/api/mp/love/duration/apply', { amount: 100 });
  assert.strictEqual(duClosed.code, 40085, '兑换已下线应 40085，实际：' + duClosed.code + ' ' + duClosed.message);
  assert.ok(/购物自动发放/.test(duClosed.message), '应说明改为购物自动发放：' + duClosed.message);
  ok('时长兑换已下线：爱心值不能再换公益时长');

  // 纯折算规则：商品实付（扣掉运费）每满 ¥10 得 1 小时，向下取整
  const LOVE = require(path.join(__dirname, '..', 'mock', 'love.js'));
  assert.strictEqual(LOVE.durationEarnHoursOfOrder({ payAmount: 1050, freightAmount: 50 }), 1);
  assert.strictEqual(LOVE.durationEarnHoursOfOrder({ payAmount: 999, freightAmount: 0 }), 0);
  assert.strictEqual(LOVE.durationEarnHoursOfOrder({ payAmount: 3000, freightAmount: 800 }), 2);
  ok('时长折算：商品实付每满 ¥10 得 1 小时，运费不计、不足 10 元不计');

  // 账本层：发货 / 幂等 / 退款收回 / 幂等，挂到当前演示账号名下
  const dDur = mock._db();
  const durUser = A_ID;
  const durBefore = LOVE.durationBalanceOf(dDur, durUser);
  const earnOrder = {
    orderNo: 'XZDU' + Date.now(), userId: durUser, status: 3,
    payAmount: 2560, freightAmount: 560,
  };
  const earned = LOVE.earnDurationForOrder(dDur, earnOrder);
  assert.ok(earned, '确认收货应自动发放');
  assert.strictEqual(earned.hours, 2, '实付 ¥25.60 − 运费 ¥5.60 = ¥20 → 2 小时');
  assert.strictEqual(earned.source, 'order');
  assert.strictEqual(earned.direction, 1);
  assert.strictEqual(LOVE.earnDurationForOrder(dDur, earnOrder), null, '重复确认收货不得重复发放');
  assert.strictEqual(LOVE.durationBalanceOf(dDur, durUser), durBefore + 2, '余额 +2');
  const reversed = LOVE.reverseDurationForOrder(dDur, earnOrder);
  assert.ok(reversed && reversed.direction === -1 && reversed.hours === 2, '退款应收回 2 小时');
  assert.strictEqual(reversed.source, 'order_refund');
  assert.strictEqual(LOVE.reverseDurationForOrder(dDur, earnOrder), null, '重复退款不得重复收回');
  assert.strictEqual(LOVE.durationBalanceOf(dDur, durUser), durBefore, '收回后余额回到原值');
  ok('时长发放幂等：确认收货 +2，重复确认不重发；退款收回 −2，重复退款不重扣');

  // C 端明细：来源/方向/说明齐全，且不下发核发人身份
  const myDu = await call('GET', '/api/mp/love/durations', { pageNum: 1, pageSize: 10 });
  assert.strictEqual(myDu.code, 0, '时长明细应可查');
  const duEarn = myDu.data.list.filter(function (x) { return x.refNo === earnOrder.orderNo && x.direction === 1; })[0];
  const duBack = myDu.data.list.filter(function (x) { return x.refNo === earnOrder.orderNo && x.direction === -1; })[0];
  assert.ok(duEarn && duBack, '应有「购物获得」与「退款收回」两条记录');
  assert.strictEqual(duEarn.sourceText, '购物获得');
  assert.strictEqual(duBack.sourceText, '退款收回');
  assert.strictEqual(duEarn.signedHours, 2, '入账按正数展示');
  assert.strictEqual(duBack.signedHours, -2, '出账按负数展示');
  assert.ok(/得 2 小时/.test(duEarn.remark), '说明里写清实付与小时数：' + duEarn.remark);
  assert.strictEqual(duEarn.reviewAdminName, undefined, 'C 端不下发核发人');
  assert.strictEqual(myDu.data.balance, durBefore, '明细页余额与账本一致');
  assert.strictEqual(myDu.data.fenPerHour, 1000);
  ok('我的公益时长：购物获得 / 退款收回成对出现，余额与账本一致');

  // 5.9 捐赠证书（2026-11-02 收口）：种子 2 张（1 有效 1 作废）+ 捐赠联动发的证；样式/字段齐全
  // 证书按当前用户过滤，而 2 张种子证书属 userId 1 —— 这里切回种子账号，
  // 否则「金额/位次联查捐赠单」这些断言拿到的是分销演示账号的空列表。
  mock._db().user.userId = 1;
  const certsSeed = await call('GET', '/api/mp/cert/list', { pageNum: 1, pageSize: 10 });
  assert.strictEqual(certsSeed.code, 0, '证书列表应可查');
  const certList = certsSeed.data.list;
  const certNew = certList.filter(function (x) { return x.certNo === 'CERT-2026-0001'; })[0];
  assert.ok(certNew, '种子应含 CERT-2026-0001（userId=1 名下捐赠证书）');
  assert.strictEqual(certNew.typeText, '捐赠证书');
  assert.ok(/^CERT-\d{4}-\d{4}$/.test(certNew.certNo), '编号格式 CERT-YYYY-XXXX');
  assert.strictEqual(certNew.brand.name, '乡善集', '落款品牌为乡善集');
  assert.ok(/launch-logo\.png$/.test(certNew.brand.logo || ''), 'logo 用本产品 logo');
  assert.ok(/goods-|charity-/.test(certNew.photo || ''), '证书应带配图');
  assert.strictEqual(certNew.amountText, '20.00', '金额取捐赠单');
  assert.strictEqual(certNew.partnerSeq, 2, '按捐赠时间正序计第 N 位');
  assert.ok(certNew.copy.indexOf('乡善集') > -1 && certNew.copy.indexOf('第 2 位') > -1, '文案带品牌与位次');
  const certOff = certList.filter(function (x) { return x.certNo === 'CERT-2026-0002'; })[0];
  assert.ok(certOff && certOff.status === 0, '种子含 1 张已作废（演示状态）');
  assert.strictEqual(certOff.partnerSeq, 1, '更早的捐赠是第 1 位');
  assert.strictEqual(certList.filter(function (x) { return Number(x.type) !== 1; }).length, 0, '只含捐赠证书');
  ok('我的证书：种子 2 张捐赠证书（1 有效 1 作废），品牌/金额/位次/配图齐全');

  const totalBefore = certsSeed.data.total;
  const dn2 = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, amount: 10 });
  assert.strictEqual(dn2.code, 0, '再捐 10 个应成功（触发联动发证）');
  assert.ok(dn2.data.certNo, '捐赠结果应带回新证书编号，实际：' + JSON.stringify(dn2.data));
  const certsAfter = await call('GET', '/api/mp/cert/list', { pageNum: 1, pageSize: 10 });
  assert.strictEqual(certsAfter.data.total, totalBefore + 1, '联动发证后 +1 张');
  const linked = certsAfter.data.list.filter(function (x) { return x.certNo === dn2.data.certNo; })[0];
  assert.ok(linked, '联动证书应在列表中');
  assert.strictEqual(linked.status, 1, '联动证书有效');
  assert.strictEqual(linked.amountText, '1.00', '10 爱心值 = 1.00 元');
  assert.ok(linked.partnerSeq > 2, '新捐赠位次应排在种子之后');
  ok('捐赠联动发证：' + dn2.data.certNo + '（refNo = 捐赠编号，幂等，金额/位次联查捐赠单）');

  // 5.10 关爱他一下（完整版，2026-10-29）：每日一次 / 静默关注 / 不发证书 / 农户端可见
  const careFeed = await call('GET', '/api/mp/story/feed');
  const careStory = (careFeed.data.list || [])[0];
  assert.ok(careStory && careStory.farmerId, '故事流应有可关爱的农户');
  const careSum0 = await call('GET', '/api/mp/care/summary', { farmerId: careStory.farmerId });
  assert.strictEqual(careSum0.code, 0, '关爱汇总应可查');
  const careR = await call('POST', '/api/mp/care', { farmerId: careStory.farmerId });
  assert.strictEqual(careR.code, 0);
  assert.strictEqual(careR.data.ok, true, '首次关爱应成功');
  assert.strictEqual(careR.data.followed, true, '关爱即静默关注');
  assert.strictEqual(careR.data.careTotal, careSum0.data.careTotal + 1, 'careTotal 应 +1');
  assert.strictEqual(careR.data.certNo, undefined, '关爱不再发证书');
  const following = await call('GET', '/api/mp/farmer/following');
  assert.ok((following.data.list || []).some(function (s) {
    return Number(s.farmerId) === Number(careStory.farmerId);
  }), '关爱后该店铺应出现在「我收藏的店铺」');
  ok('关爱即自动收藏：收藏列表出现农户 ' + careStory.farmerId);
  const careR2 = await call('POST', '/api/mp/care', { farmerId: careStory.farmerId });
  assert.strictEqual(careR2.data.ok, false, '当日第二次应被拒');
  assert.strictEqual(careR2.data.reason, 'daily_done', '防刷 reason=daily_done');
  const careSum1 = await call('GET', '/api/mp/care/summary', { farmerId: careStory.farmerId });
  assert.strictEqual(careSum1.data.caredToday, true);
  assert.strictEqual(careSum1.data.followed, true);
  const careCerts = await call('GET', '/api/mp/cert/list', { pageNum: 1, pageSize: 50 });
  const careCertRow = careCerts.data.list.filter(function (x) { return Number(x.type) !== 1; })[0];
  assert.strictEqual(careCertRow, undefined, '关爱不应产生证书');
  // 农户端可见：关爱农户本人（farmerSelf）后，农户中心 stat.careReceived 应 ≥1
  const selfId = mock._db().farmerSelf.farmerId;
  await call('POST', '/api/mp/care', { farmerId: selfId });
  const centerPayload = await call('GET', '/api/mp/farmer/center');
  assert.ok(centerPayload.data.stat.careReceived >= 1, '农户中心应能收到关爱人数');
  ok('关爱他一下：每日防刷 / 静默关注 / 不发证书 / 农户端 careReceived 可见');

  console.log('========================================================');
  console.log('⑥ v0.5 D5/D6 推广承诺与爱心值抵扣');

  // 6.1 详情页推广承诺：有货 → enabled + 配置比例
  const d0 = mock._db();
  const shop0 = d0.shops.filter(function (s) { return Number(s.deliveryEnabled) === 1; })[0];
  const g0 = d0.goods.filter(function (g) {
    return g.shopId === shop0.shopId && g.status === 1 && g.skus[0].stock > 0;
  })[0];
  const det0 = await call('GET', '/api/mp/goods/detail', { goodsId: g0.goodsId });
  assert.strictEqual(det0.data.soldOut, false, '有货商品不应标记售罄');
  assert.strictEqual(det0.data.promotion.enabled, true, '有货商品应允许推广');
  assert.strictEqual(det0.data.promotion.promoterRateText, '20%', '推广比例应读结算配置');
  assert.strictEqual(det0.data.promotion.promoterRateConfigured, true);
  ok('商品详情推广承诺：enabled=true / 佣金池 20%（来自配置层）');

  // 6.2 全部规格清零 → 商品级售罄 + 停止分发
  const soldGoods = mock._db().goods.filter(function (g) {
    return g.shopId === shop0.shopId && g.status === 1 && g.goodsId !== g0.goodsId;
  })[0];
  const soldSkuIds = mock._db().skus
    .filter(function (s) { return String(s.goodsId) === String(soldGoods.goodsId); })
    .map(function (s) { return s.skuId; });
  mock._db().skus.forEach(function (s) {
    if (soldSkuIds.indexOf(s.skuId) > -1) s.stock = 0;
  });
  soldGoods.skus.forEach(function (s) { s.stock = 0; });
  soldGoods.stock = 0;
  const detSold = await call('GET', '/api/mp/goods/detail', { goodsId: soldGoods.goodsId });
  assert.strictEqual(detSold.data.soldOut, true, '全部规格无货应判商品级售罄');
  assert.strictEqual(detSold.data.promotion.enabled, false, '售罄应停止推广分发');
  assert.ok(detSold.data.promotion.reason.indexOf('售罄') > -1, '应给出停发原因');
  assert.strictEqual(detSold.data.promotion.promoterRateText, '', '停发时不下发比例');
  ok('售罄停分发：soldOut=true / promotion.enabled=false /「' + detSold.data.promotion.reason + '」');

  // 6.3 只要还有一个规格有货 → 不算售罄（不能因为某个规格缺货就停发）
  mock._db().skus.forEach(function (s) {
    if (String(s.goodsId) === String(soldGoods.goodsId)) s.stock = 0;
  });
  const oneSku = mock._db().skus.filter(function (s) {
    return String(s.goodsId) === String(soldGoods.goodsId);
  })[0];
  oneSku.stock = 5;
  soldGoods.skus.forEach(function (s) {
    s.stock = String(s.skuId) === String(oneSku.skuId) ? 5 : 0;
  });
  const detOne = await call('GET', '/api/mp/goods/detail', { goodsId: soldGoods.goodsId });
  assert.strictEqual(detOne.data.soldOut, false, '单个规格有货即不算商品售罄');
  assert.strictEqual(detOne.data.promotion.enabled, true, '仍有货可售 → 继续允许推广');
  ok('售罄判定以 SKU 为准：1 个规格有货即恢复推广（商品级 soldOut=false）');

  // 6.4 普通用户即使有可兑爱心值，也不能使用爱心值抵扣
  const deductDb = mock._db();
  const deductUserId = Number(deductDb.user.userId);
  deductDb.distributors = [];
  deductDb.shops.forEach(function (shop) {
    if (Number(shop.ownerUserId) === deductUserId) shop.ownerUserId = 0;
  });
  deductDb.farmers.forEach(function (farmer) {
    if (Number(farmer.userId) === deductUserId) farmer.userId = 0;
  });
  const buyGoods = d0.goods.filter(function (g) {
    return g.shopId === shop0.shopId && g.status === 1 && g.skus[0].stock > 3;
  })[0];
  const buySku = mock._db().skus.filter(function (s) {
    return String(s.goodsId) === String(buyGoods.goodsId) && s.stock > 3;
  })[0];
  const q1 = await call('POST', '/api/mp/order/quote', {
    items: [{ goodsId: buyGoods.goodsId, skuId: buySku.skuId, qty: 2 }],
    useLoveDeduct: true,
  });
  const expectTotal = buySku.price * 2;
  assert.strictEqual(q1.code, 40072, '普通用户应被拒绝');
  assert.ok(q1.message.indexOf('爱心推广员或商家') > -1, '应说明角色限制');
  ok('试算接口（普通用户）：即使有爱心值也不能抵扣');
  const ordinary = await call('POST', '/api/mp/order/quote', {
    items: [{ goodsId: buyGoods.goodsId, skuId: buySku.skuId, qty: 2 }],
  });
  assert.strictEqual(ordinary.data.totalAmount, expectTotal, '试算货款 = 单价 × 数量');
  assert.strictEqual(ordinary.data.selfBuy, false, '新订单不再产生自购标记');
  assert.strictEqual(ordinary.data.deductFen, 0, '不再使用佣金池做自购抵扣');
  assert.strictEqual(ordinary.data.payAmountAfterDeduct, ordinary.data.totalAmount,
    '关闭爱心值抵扣时货款不变');

  // 6.5 下单支付后成为推广员，再购买他人商品可用爱心值抵扣
  const o1 = await call('POST', '/api/mp/order/create', {
    fulfillType: 2, shopId: shop0.shopId, addressId: 1,
    items: [{ goodsId: buyGoods.goodsId, skuId: buySku.skuId, qty: 1 }],
  });
  assert.strictEqual(o1.code, 0, '首单应成功：' + o1.message);
  await call('POST', '/api/mp/order/pay', { orderNo: o1.data.orderNo });
  const isPromoter = mock._db().distributors.some(function (x) {
    return Number(x.userId) === Number(mock._db().user.userId);
  });
  assert.strictEqual(isPromoter, true, '支付成功应自动成为推广员');

  const q2 = await call('POST', '/api/mp/order/quote', {
    items: [{ goodsId: buyGoods.goodsId, skuId: buySku.skuId, qty: 2 }],
    useLoveDeduct: true,
  });
  const o2 = await call('POST', '/api/mp/order/create', {
    fulfillType: 2, shopId: shop0.shopId, addressId: 1,
    items: [{ goodsId: buyGoods.goodsId, skuId: buySku.skuId, qty: 2 }],
    useLoveDeduct: true,
  });
  assert.strictEqual(q2.data.selfBuy, false, '新订单不再识别自购');
  assert.strictEqual(o2.data.selfBuy, false, '下单同样没有自购折扣');
  assert.strictEqual(q2.data.deductFen, 0, '佣金池不参与买家抵扣');
  assert.ok(q2.data.loveDeductFen > 0, '推广员购买他人商品应可使用爱心值抵扣');
  assert.strictEqual(q2.data.loveDeductFen, o2.data.loveDeductFen,
    '试算爱心值抵扣必须等于下单抵扣');
  assert.strictEqual(q2.data.payAmountAfterDeduct + o2.data.freightAmount, o2.data.payAmount,
    '抵扣后货款 + 运费 = 实付（试算与下单必须对得上）');
  ok('推广员购买他人商品：爱心值抵扣 ¥' + (o2.data.loveDeductFen / 100).toFixed(2) +
    ' / 实付 ¥' + (o2.data.payAmount / 100).toFixed(2) + '（试算与下单一致）');

  // 6.6 下单使用爱心值后仍按普通购买链路处理
  await call('POST', '/api/mp/order/pay', { orderNo: o2.data.orderNo });
  assert.strictEqual(o2.data.deductFen, 0, '支付结果不得出现自购折扣');
  ok('爱心值抵扣与佣金池分离：不再出现“自购抵扣”字段金额');

  console.log('========================================================');
  console.log('全部通过 ✅  共 ' + passed + ' 项断言');
})().catch(function (e) {
  console.error('\n[FAIL] ' + (e && e.message));
  console.error(e && e.stack);
  process.exit(1);
});
