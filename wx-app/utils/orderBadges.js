/**
 * 订单入口角标「看过即消」状态。
 *
 * 背景（2026-11-13 客户反馈）：从「我的」进入待发货/已完成订单，返回后入口角标还在，
 * 用户把它当成未处理提示。付款/收货/售后是需要动作的待办，继续显示实时数量；
 * 待发货（等商家发货，买家无事可做）与已完成是信息型提示，看过就清，
 * 有新订单/新完成单时再按增量出现。
 *
 * 存储按状态记录「已看到的数量」：
 *   - 服务端数量 < 已看数量（订单往前推进了）→ 基线跟着下调，避免以后漏报；
 *   - 服务端数量 > 已看数量（有新单）→ 角标显示差值。
 */

const KEY = 'xz_order_badge_seen';

function read() {
  try {
    const raw = wx.getStorageSync(KEY);
    return raw && typeof raw === 'object' ? raw : {};
  } catch (e) {
    return {};
  }
}

function write(map) {
  try {
    wx.setStorageSync(KEY, map);
  } catch (e) {
    /* 存储失败不阻断页面 */
  }
}

/** 未读数量；同时比较数量和最新订单号，避免旧单离开、同数量新单进入时漏报 */
function unseen(status, count, latestOrderNo) {
  const key = String(status || '');
  if (!key) return Math.max(0, Number(count) || 0);
  const n = Math.max(0, Number(count) || 0);
  const latest = String(latestOrderNo || '');
  const map = read();
  const saved = map[key];
  const oldShape = typeof saved === 'number';
  let seenCount = Math.max(0, Number(oldShape ? saved : (saved && saved.count) || 0));
  let seenLatest = oldShape ? '' : String((saved && saved.latest) || '');
  const latestIsNew = !!(latest && seenLatest && latest > seenLatest);
  let changed = false;
  if (n < seenCount) {
    seenCount = n;
    // 有新单时保留旧基线，确保新增提示不会被“数量下降”一并吞掉。
    if (!latestIsNew) seenLatest = latest;
    changed = true;
  } else if (!seenLatest && latest) {
    // 旧版只有数量基线：首次升级时补入当前订单号，不凭空制造未读。
    seenLatest = latest;
    changed = true;
  }
  if (changed) {
    map[key] = { count: seenCount, latest: seenLatest };
    write(map);
  }
  const countDelta = Math.max(0, n - seenCount);
  return latestIsNew ? Math.max(1, countDelta) : countDelta;
}

/** 标记某状态已看到当前数量 */
function markSeen(status, count, latestOrderNo) {
  const key = String(status || '');
  if (!key) return;
  const map = read();
  map[key] = {
    count: Math.max(0, Number(count) || 0),
    latest: String(latestOrderNo || ''),
  };
  write(map);
}

/** 退出登录时清空，避免换账号继承上一个账号的「已看」基线 */
function reset() {
  try {
    wx.removeStorageSync(KEY);
  } catch (e) {}
}

module.exports = { unseen, markSeen, reset };
