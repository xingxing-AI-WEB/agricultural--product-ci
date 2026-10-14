/**
 * 用户 Store
 * - profile：昵称/头像/身份标签/爱心订单数/购物券/爱心值
 * - orderBadges：我的页 4 个订单入口角标（由服务端 order/count 提供）
 * - 爱心口径（Q9）：爱心订单数 = 已完成订单数；爱心值 = 每完成 1 单 +1（只展示不抵扣）
 */

const { createStore } = require('./store');

const store = createStore(
  {
    profile: null,
    orderBadges: { pay: 0, ship: 0, receive: 0, done: 0, refund: 0, total: 0 },
    unreadMessage: 0,
  },
  { persistKey: 'xz_user_store' }
);

function getProfile() {
  return store.getState().profile;
}

function setProfile(profile) {
  store.setState({ profile: profile });
}

function patchProfile(patch) {
  store.setState(function (state) {
    return { profile: Object.assign({}, state.profile || {}, patch || {}) };
  });
}

function getOrderBadges() {
  return store.getState().orderBadges || {};
}

function setOrderBadges(badges) {
  store.setState({ orderBadges: Object.assign({}, store.getState().orderBadges, badges || {}) });
}

function getUnread() {
  return store.getState().unreadMessage || 0;
}

function setUnread(n) {
  store.setState({ unreadMessage: Math.max(0, n | 0) });
}

module.exports = {
  getProfile: getProfile,
  setProfile: setProfile,
  patchProfile: patchProfile,
  getOrderBadges: getOrderBadges,
  setOrderBadges: setOrderBadges,
  getUnread: getUnread,
  setUnread: setUnread,
  subscribe: store.subscribe,
};
