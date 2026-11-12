/**
 * 地址编辑页回归：保存成功后必须先解除「未保存离开」守卫，再返回列表。
 * 历史 bug：已提示“已保存”，navigateBack 又被 enableAlertBeforeUnload 拦下，
 * 弹出“地址还没保存，确定要离开吗？”，用户误以为保存失败。
 */

const assert = require('assert');
const path = require('path');

let capturedPage = null;
const calls = [];
let backCount = 0;

global.Page = function (definition) {
  capturedPage = definition;
};

global.wx = {
  enableAlertBeforeUnload: function () {
    calls.push('enable-guard');
  },
  disableAlertBeforeUnload: function () {
    calls.push('disable-guard');
  },
  showToast: function (options) {
    calls.push('toast:' + options.title);
  },
  navigateBack: function () {
    backCount += 1;
    calls.push('navigateBack');
  },
  showModal: function () {
    throw new Error('保存成功后不应再弹出未保存确认框');
  },
};

// 保存成功后代码用 setTimeout 延迟返回；测试里同步执行，避免等待
const realSetTimeout = global.setTimeout;
global.setTimeout = function (fn) {
  fn();
  return 0;
};

function loadPage(apiStub) {
  const pagePath = path.join(__dirname, '..', 'pages', 'address-edit', 'index.js');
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
  assert.ok(capturedPage, 'address-edit 应注册 Page');
  return capturedPage;
}

function makeContext(definition) {
  const ctx = {
    data: JSON.parse(JSON.stringify(definition.data)),
    setData: function (patch, cb) {
      const self = this;
      Object.keys(patch).forEach(function (key) {
        self.data[key] = patch[key];
      });
      if (typeof cb === 'function') cb();
    },
  };
  Object.keys(definition).forEach(function (key) {
    if (typeof definition[key] === 'function') ctx[key] = definition[key].bind(ctx);
  });
  return ctx;
}

function run() {
  const page = loadPage({
    saveAddress: function (payload) {
      calls.push('save');
      assert.strictEqual(payload.name, '张三');
      assert.strictEqual(payload.phone, '13800000000');
      return Promise.resolve({ addressId: 9 });
    },
    getAddressList: function () {
      return Promise.resolve([]);
    },
  });

  const ctx = makeContext(page);
  // 新增态：进入页面时快照为空表单
  ctx.takeSnapshot();
  // 用户填写 → 守卫开启
  ctx.setData({
    name: '张三',
    phone: '13800000000',
    regionText: '湖南省 长沙市 岳麓区',
    detail: '麓谷街道 1 号',
  });
  ctx.updateDirtyGuard();
  assert.ok(calls.indexOf('enable-guard') > -1, '表单有修改时应开启离开确认');

  ctx.onSave();
  return Promise.resolve().then(function () {
    assert.strictEqual(backCount, 1, '保存成功后应只返回一次');
    const saveIdx = calls.indexOf('save');
    const disableIdx = calls.indexOf('disable-guard', saveIdx);
    const backIdx = calls.indexOf('navigateBack', saveIdx);
    assert.ok(disableIdx > saveIdx, '保存成功后应调用 disableAlertBeforeUnload');
    assert.ok(backIdx > disableIdx, '必须先解除守卫再 navigateBack');
    assert.deepStrictEqual(calls, [
      'disable-guard', // 进页建立空表单快照：未修改，先确保守卫关闭
      'enable-guard',
      'save',
      'disable-guard',
      'toast:已保存',
      'navigateBack',
    ]);
  });
}

run()
  .then(function () {
    console.log('========================================================');
    console.log('地址编辑保存后守卫回归通过：' + calls.join(' -> '));
    global.setTimeout = realSetTimeout;
  })
  .catch(function (err) {
    global.setTimeout = realSetTimeout;
    console.error(err && err.stack || err);
    process.exit(1);
  });
