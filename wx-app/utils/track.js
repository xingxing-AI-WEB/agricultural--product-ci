/**
 * 埋点上报
 * 要求：异步、失败不阻塞主流程、页面卸载前补发
 * Mock 环境下仅本地缓冲 + console，便于自测核对
 */

const config = require('../config/index');

const MAX_BUFFER = 100;
const TOKEN_KEY = 'xz_token';
let buffer = [];

/** 上报单条：{ event, params, ts, page } */
function track(event, params, page) {
  if (!event) return;
  const item = {
    event: event,
    params: params || {},
    page: page || '',
    ts: Date.now(),
  };
  buffer.push(item);
  if (buffer.length > MAX_BUFFER) buffer.shift();

  if (config.mock.enable) {
    // 开发期可核对埋点
    console.log('[track]', item.event, item.params);
    // 分享类埋点点亮「举手之劳」勋章（批次 G，mock 分支与后端 track/batch 同口径）
    try {
      require('../mock/index').onTrackEvent(item.event);
    } catch (e) { /* 勋章失败不影响埋点 */ }
  }
  flush();
}

/** 批量发送（Mock 下直接清空缓冲） */
function flush() {
  if (!buffer.length) return;
  if (config.mock.enable) {
    buffer = [];
    return;
  }
  /*
   * 必须带登录态：后端按 userId 归属埋点。
   * 之前这里直接 wx.request、没带 Authorization，所有 track_events 都落到 user_id=0，
   * 于是「最近浏览」按当前用户查不到任何记录（2026-11-16 反馈）。
   */
  let token = '';
  try { token = wx.getStorageSync(TOKEN_KEY) || ''; } catch (e) { token = ''; }
  // 登录完成前先不发送，保留在缓冲区；登录后的下一次 track 会带着 token 一起补发，
  // 否则「进店 → 登录」这一小段足迹会永久丢失。
  if (!token) return;
  const batch = buffer.slice();
  buffer = [];
  wx.request({
    url: config.baseUrl + '/api/mp/track/batch',
    method: 'POST',
    header: { Authorization: 'Bearer ' + token },
    data: { list: batch },
    fail: function () {
      // 失败不重试、不阻塞
    },
  });
}

/** 页面卸载前补发 */
function flushOnUnload() {
  flush();
}

module.exports = {
  track: track,
  flush: flush,
  flushOnUnload: flushOnUnload,
};
