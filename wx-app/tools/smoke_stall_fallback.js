/**
 * 我的小摊兜底回归。
 *
 * 生产上 /distribute/me 已返回可分享商品，但货架接口偶尔会返回空结果或请求失败。
 * 页面不能因此把已有商品藏掉，更不能把临时失败显示成「暂时没有可分享的商品」。
 */

const assert = require('assert');
const path = require('path');

function setPath(target, keyPath, value) {
  const parts = keyPath.split('.');
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cursor[parts[i]] || typeof cursor[parts[i]] !== 'object') cursor[parts[i]] = {};
    cursor = cursor[parts[i]];
  }
  cursor[parts[parts.length - 1]] = value;
}

function loadDistributePage(apiStub) {
  let definition = null;
  global.Page = function (page) { definition = page; };
  global.getApp = function () { return { globalData: { navTotalHeight: 64 } }; };
  global.wx = {
    getStorageSync: function () { return 'grid'; },
    setStorageSync: function () {},
    showToast: function () {},
  };

  const root = path.join(__dirname, '..');
  const apiPath = require.resolve(path.join(root, 'api', 'mp.js'));
  const trackPath = require.resolve(path.join(root, 'utils', 'track.js'));
  const pagePath = require.resolve(path.join(root, 'pages', 'distribute', 'index.js'));
  const oldApi = require.cache[apiPath];
  const oldTrack = require.cache[trackPath];
  require.cache[apiPath] = {
    id: apiPath,
    filename: apiPath,
    loaded: true,
    exports: apiStub,
  };
  require.cache[trackPath] = {
    id: trackPath,
    filename: trackPath,
    loaded: true,
    exports: { track: function () {}, flushOnUnload: function () {} },
  };
  delete require.cache[pagePath];
  require(pagePath);
  require.cache[apiPath] = oldApi;
  require.cache[trackPath] = oldTrack;
  delete require.cache[pagePath];

  const page = Object.assign({}, definition);
  page.data = JSON.parse(JSON.stringify(definition.data));
  page.setData = function (patch) {
    Object.keys(patch).forEach(function (key) {
      setPath(page.data, key, patch[key]);
    });
  };
  return page;
}

(async function run() {
  const fallbackGoods = [{
    goodsId: 1101,
    name: '周口沙地西瓜',
    farmerName: '张大哥',
    priceText: '29.90',
    love: null,
    loveLabel: '比例待配置',
  }];
  const page = loadDistributePage({
    getShareGoods: function () {
      return Promise.resolve({
        list: [],
        total: 0,
        pageNum: 1,
        hasMore: false,
        farmers: [],
        categories: [],
      });
    },
  });
  page.data.shareGoods = fallbackGoods;
  await page.loadShelf(true);
  assert.strictEqual(page.data.shelf.list.length, 1, '货架接口为空时应显示 /me 返回的商品');
  assert.strictEqual(page.data.shelf.total, 1, '兜底商品应计入货架数量');
  assert.strictEqual(page.data.shelf.failed, false, '兜底成功后不应显示加载失败');

  const failedPage = loadDistributePage({
    getShareGoods: function () {
      return Promise.reject(new Error('network'));
    },
  });
  failedPage.data.shareGoods = fallbackGoods;
  await failedPage.loadShelf(true);
  assert.strictEqual(failedPage.data.shelf.list.length, 1, '请求失败时也应保留已拿到的商品');
  assert.strictEqual(failedPage.data.shelf.failed, false, '有兜底商品时不能显示成空列表');

  console.log('我的小摊货架兜底回归通过');
})().catch(function (error) {
  console.error(error.stack || error.message);
  process.exit(1);
});
