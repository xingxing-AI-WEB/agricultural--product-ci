/** 商家版关键点击回归：平台下架重提审、订单列表/详情去发货。 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

let capturedPage = null;
let actionSheetCount = 0;
let modalCount = 0;
let navigateToUrl = '';
let acceptedOrder = null;
let statusCalls = 0;

global.Page = function (definition) {
  capturedPage = definition;
};

global.wx = {
  showActionSheet: function (options) {
    assert.ok(options.itemList.length <= 6, '微信 showActionSheet 最多只能传入 6 项');
    actionSheetCount += 1;
    options.success({ tapIndex: 0 });
  },
  showModal: function (options) {
    modalCount += 1;
    options.success({ confirm: true, content: 'ZT1234567890' });
  },
  showToast: function () {},
  navigateTo: function (options) {
    navigateToUrl = options.url;
  },
  stopPullDownRefresh: function () {},
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeContext(definition, dataOverride) {
  return {
    data: Object.assign(clone(definition.data), dataOverride || {}),
    setData: function (patch) {
      const data = this.data;
      Object.keys(patch).forEach(function (key) {
        if (key.indexOf('.') === -1) {
          data[key] = patch[key];
          return;
        }
        const parts = key.split('.');
        let target = data;
        parts.slice(0, -1).forEach(function (part) {
          if (!target[part]) target[part] = {};
          target = target[part];
        });
        target[parts[parts.length - 1]] = patch[key];
      });
    },
  };
}

function loadPage(relativePage, apiStub) {
  const pagePath = path.join(__dirname, '..', 'pages', relativePage);
  const apiPath = path.join(__dirname, '..', 'api', 'mp.js');
  const oldApi = require.cache[apiPath];
  require.cache[apiPath] = {
    id: apiPath,
    filename: apiPath,
    loaded: true,
    exports: apiStub,
  };
  capturedPage = null;
  delete require.cache[pagePath];
  require(pagePath);
  delete require.cache[pagePath];
  if (oldApi) require.cache[apiPath] = oldApi;
  else delete require.cache[apiPath];
  assert.ok(capturedPage, relativePage + ' 应注册 Page');
  return capturedPage;
}

function flushAsync() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

(async function run() {
  const goodsWxml = fs.readFileSync(
    path.join(__dirname, '..', 'pages', 'merchant', 'goods-list', 'index.wxml'),
    'utf8'
  );
  assert.ok(goodsWxml.indexOf('bindtap="onToggle"') > -1, '平台下架按钮必须绑定 onToggle');

  const goodsPage = loadPage('merchant/goods-list/index.js', {
    setMerchantGoodsStatus: function () {
      statusCalls += 1;
      return Promise.resolve({});
    },
  });
  const goodsCtx = makeContext(goodsPage, {
    list: [{
      goodsId: 101,
      status: 2,
      reviewStatus: 'platform_off',
      statusText: '平台下架',
    }],
  });
  goodsPage.onToggle.call(goodsCtx, { currentTarget: { dataset: { id: 101, status: 2 } } });
  assert.strictEqual(statusCalls, 0, '平台下架商品不得直接调用上下架接口');
  assert.ok(navigateToUrl.indexOf('goods-edit/index?id=101') > -1, '平台下架商品应进入修改页');
  assert.ok(navigateToUrl.indexOf('resubmit=1') > -1, '平台下架商品应进入重新提审流程');
  console.log('  [PASS] 平台下架商品按钮进入“修改并重新提审”，不会直接上架');

  const orderListWxml = fs.readFileSync(
    path.join(__dirname, '..', 'pages', 'merchant', 'order-list', 'index.wxml'),
    'utf8'
  );
  assert.ok(orderListWxml.indexOf('catchtap="onShip"') > -1,
    '列表“去发货”必须用 catchtap 防止被卡片点击吞掉');
  const orderListPage = loadPage('merchant/order-list/index.js', {
    getMerchantOrders: function () {
      return Promise.resolve({ list: [], hasMore: false });
    },
    acceptMerchantOrder: function (payload) {
      acceptedOrder = payload;
      return Promise.resolve({ status: 2 });
    },
  });
  const listCtx = makeContext(orderListPage, { shipping: '' });
  orderListPage.onShip.call(listCtx, { currentTarget: { dataset: { no: 'XZ-SHIP-001' } } });
  await flushAsync();
  assert.strictEqual(actionSheetCount, 1, '列表“去发货”应打开快递公司选择');
  assert.ok(modalCount >= 1, '选择快递公司后应打开运单号输入框');
  assert.ok(acceptedOrder, '填写有效运单号后应调用商家发货接口');
  assert.strictEqual(acceptedOrder.orderNo, 'XZ-SHIP-001');
  assert.strictEqual(acceptedOrder.expressCompany, '中通快递');
  console.log('  [PASS] 订单列表“去发货”可完成任务');

  const detailWxml = fs.readFileSync(
    path.join(__dirname, '..', 'pages', 'merchant', 'order-detail', 'index.wxml'),
    'utf8'
  );
  assert.ok(detailWxml.indexOf('bindtap="onShip"') > -1, '订单详情发货按钮必须绑定 onShip');
  actionSheetCount = 0;
  modalCount = 0;
  acceptedOrder = null;
  const detailPage = loadPage('merchant/order-detail/index.js', {
    acceptMerchantOrder: function (payload) {
      acceptedOrder = payload;
      return Promise.resolve({ status: 2 });
    },
  });
  const detailCtx = makeContext(detailPage, {
    orderNo: 'XZ-SHIP-002',
    order: {
      orderNo: 'XZ-SHIP-002',
      canShip: true,
      refundAmountText: '0.00',
      statusLogs: [],
    },
    shipping: false,
  });
  detailCtx.load = function () { return Promise.resolve(null); };
  detailPage.onShip.call(detailCtx);
  await flushAsync();
  assert.strictEqual(actionSheetCount, 1, '详情“去发货”应打开快递公司选择');
  assert.ok(modalCount >= 1, '详情选择快递公司后应打开运单号输入框');
  assert.ok(acceptedOrder, '详情填写有效运单号后应调用商家发货接口');
  assert.strictEqual(acceptedOrder.orderNo, 'XZ-SHIP-002');
  console.log('  [PASS] 订单详情“去发货”可完成任务');

  console.log('全部通过');
})().catch(function (error) {
  console.error('[FAIL] ' + error.message);
  console.error(error.stack);
  process.exit(1);
});
