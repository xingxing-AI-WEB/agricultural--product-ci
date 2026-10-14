/**
 * 极简发布订阅 Store 基座
 * - 全局态只有「购物车」与「用户」，无需引入 mobx
 * - persistKey 存在时自动写 Storage，冷启动恢复
 */

function createStore(initialState, options) {
  const opts = options || {};
  let state = Object.assign({}, initialState);

  if (opts.persistKey) {
    try {
      const cached = wx.getStorageSync(opts.persistKey);
      if (cached && typeof cached === 'object') {
        state = Object.assign(state, cached);
      }
    } catch (e) {}
  }

  const listeners = [];

  function persist() {
    if (!opts.persistKey) return;
    try {
      wx.setStorageSync(opts.persistKey, state);
    } catch (e) {}
  }

  function emit() {
    listeners.slice().forEach(function (fn) {
      try {
        fn(state);
      } catch (e) {
        console.error('[store listener error]', e);
      }
    });
  }

  return {
    getState: function () {
      return state;
    },
    /** patch 支持对象或 (state) => patch */
    setState: function (patch) {
      const next = typeof patch === 'function' ? patch(state) : patch;
      state = Object.assign({}, state, next || {});
      persist();
      emit();
      return state;
    },
    subscribe: function (fn) {
      listeners.push(fn);
      return function () {
        const i = listeners.indexOf(fn);
        if (i > -1) listeners.splice(i, 1);
      };
    },
  };
}

module.exports = { createStore: createStore };
