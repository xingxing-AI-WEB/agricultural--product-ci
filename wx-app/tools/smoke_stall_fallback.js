/**
 * 我的小摊货架回归。
 *
 * 2026-11-13 客户反馈：货架接口失败/为空时，页面把「我的小摊」顶部那 4 个精选商品
 * 冒充成货架商品，用户误以为全平台只有 4 件，点农户小店又全空。
 * 现在口径：
 *   - 接口成功但为空 → 如实显示空态，不拿 4 个精选顶替；
 *   - 首屏请求失败且有 /me 精选 → 展示精选并明确标注 fallback（不能只剩空白），
 *     页面同时提供重新加载入口；
 *   - 首屏失败且没有精选 → 显示失败态并允许重试；
 *   - 已有列表后追加失败 → 保留已有列表，不打断浏览。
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

  // 1) 接口成功但为空：如实显示空态，不拿 /me 的 4 个精选顶替
  const emptyPage = loadDistributePage({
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
  emptyPage.data.shareGoods = fallbackGoods;
  await emptyPage.loadShelf(true);
  assert.strictEqual(emptyPage.data.shelf.list.length, 0, '接口为空时不能拿精选商品冒充货架');
  assert.strictEqual(emptyPage.data.shelf.total, 0, '数量必须是接口返回的真实数量');
  assert.strictEqual(emptyPage.data.shelf.failed, false, '接口成功（只是为空）不应显示加载失败');
  assert.strictEqual(emptyPage.data.shelf.fallback, false, '接口成功时不能标记为精选兜底');

  // 2) 首屏请求失败且有精选：展示精选并明确标记 fallback，页面提示可重新加载
  const failedPage = loadDistributePage({
    getShareGoods: function () {
      return Promise.reject(new Error('network'));
    },
  });
  failedPage.data.shareGoods = fallbackGoods;
  await failedPage.loadShelf(true);
  assert.strictEqual(failedPage.data.shelf.list.length, 1, '首屏失败时应展示精选商品，不能空白');
  assert.strictEqual(failedPage.data.shelf.fallback, true, '精选兜底必须标记 fallback，页面要明确提示');
  assert.strictEqual(failedPage.data.shelf.failed, false, '有精选兜底时不显示整页失败态');
  assert.strictEqual(failedPage.data.shelf.inited, true, '有兜底内容时标记已初始化');

  // 3) 已有列表后追加失败：保留已有列表，不打断浏览
  const morePage = loadDistributePage({
    getShareGoods: function () {
      return Promise.reject(new Error('network'));
    },
  });
  morePage.data.shelf.inited = true;
  morePage.data.shelf.list = fallbackGoods;
  await morePage.loadShelf(false);
  assert.strictEqual(morePage.data.shelf.list.length, 1, '追加失败应保留已加载的商品');
  assert.strictEqual(morePage.data.shelf.failed, false, '已有内容时不显示整页失败态');

  console.log('我的小摊货架回归通过');
})().catch(function (error) {
  console.error(error.stack || error.message);
  process.exit(1);
});
