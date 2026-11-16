/**
 * 最近浏览红点：记录「用户最后一次打开最近浏览页」时看到的最新浏览时间。
 *
 * 为什么按 viewedAt 记，而不是记一个「已读」布尔：
 *   红点应该在「有新浏览」时再次出现。服务端 recent-views 每条都带 viewedAt，
 *   打开页面时把已展示条目的最大 viewedAt 存下来，之后 viewedAt 更新的店铺才算新。
 *
 * 按 userId 分开存：同一台设备切换账号时，不能把 A 的已读状态带到 B。
 */

const auth = require('./auth');

const PREFIX = 'xz_recent_views_seen_at_';

function storageKey() {
  const user = auth.getUser() || {};
  return PREFIX + (Number(user.userId) || 0);
}

function getSeenAt() {
  try {
    return Number(wx.getStorageSync(storageKey())) || 0;
  } catch (e) {
    return 0;
  }
}

/** 只前进不后退：分页/刷新拿到的最大 viewedAt 不会把已读时间改小 */
function markSeenAt(ts) {
  const at = Number(ts) || 0;
  if (at <= 0) return getSeenAt();
  const prev = getSeenAt();
  const next = Math.max(prev, at);
  if (next !== prev) {
    try {
      wx.setStorageSync(storageKey(), next);
    } catch (e) {}
  }
  return next;
}

function maxViewedAt(list) {
  return (list || []).reduce(function (max, item) {
    return Math.max(max, Number(item && item.viewedAt) || 0);
  }, 0);
}

/**
 * 红点数字：从未打开过 → 全部浏览过的店铺（沿用原口径）；
 * 打开过 → 只数 viewedAt 晚于上次已读时间的店铺。
 */
function unseenCount(res) {
  const list = (res && res.list) || [];
  const seenAt = getSeenAt();
  if (!seenAt) return Number((res && res.total) || list.length);
  return list.filter(function (item) {
    return Number(item && item.viewedAt) > seenAt;
  }).length;
}

module.exports = {
  getSeenAt: getSeenAt,
  markSeenAt: markSeenAt,
  maxViewedAt: maxViewedAt,
  unseenCount: unseenCount,
};
