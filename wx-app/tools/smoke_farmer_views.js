const assert = require('assert');
const path = require('path');

let capturedPage = null;
let calls = 0;
let navigated = '';

global.Page = function (definition) {
  capturedPage = definition;
};

global.wx = {
  navigateTo: function (options) { navigated = options.url; },
  stopPullDownRefresh: function () {},
};

const apiPath = path.join(__dirname, '..', 'api', 'mp.js');
const pagePath = path.join(__dirname, '..', 'pages', 'farmer-views', 'index.js');
const previousApi = require.cache[apiPath];
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: {
    getRecentStoreViews: function () {
      calls += 1;
      return Promise.resolve({
        list: [{
          farmerId: 9,
          name: '测试农户',
          minPriceFen: 1200,
          viewCount: 2,
        }],
        total: 1,
        hasMore: false,
      });
    },
  },
};
delete require.cache[pagePath];
require(pagePath);
delete require.cache[pagePath];
if (previousApi) require.cache[apiPath] = previousApi;
else delete require.cache[apiPath];

assert.ok(capturedPage, 'farmer views page should register');
const context = Object.assign({}, capturedPage, {
  data: JSON.parse(JSON.stringify(capturedPage.data)),
  setData: function (patch) {
    Object.keys(patch).forEach(function (key) { this.data[key] = patch[key]; }, this);
  },
});

function flush() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

(async function run() {
  capturedPage.onShow.call(context);
  await flush();
  assert.strictEqual(calls, 1, 'first onShow must request recent views');
  assert.strictEqual(context.data.loading, false);
  assert.strictEqual(context.data.firstLoading, false);
  assert.strictEqual(context.data.list.length, 1);
  assert.strictEqual(context.data.list[0].priceText, '12.00');

  capturedPage.onShow.call(context);
  await flush();
  assert.strictEqual(calls, 2, 'returning to the page must refresh recent views');

  capturedPage.onOpen.call(context, {
    currentTarget: { dataset: { id: 9, name: '测试农户' } },
  });
  assert.ok(navigated.indexOf('farmerId=9') > -1);
  assert.ok(navigated.indexOf(encodeURIComponent('测试农户')) > -1);
  console.log('[PASS] 最近浏览首次加载、返回刷新与卡片跳转');
})().catch(function (error) {
  console.error(error.stack || error.message);
  process.exit(1);
});
