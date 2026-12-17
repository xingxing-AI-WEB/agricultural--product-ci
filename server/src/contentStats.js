/**
 * 内容数据看板（S3 / C3）—— 完播 / 停留 / 进店 / 下单归因。
 *
 * 背景
 * ----
 * 首页故事流已经是唯一流量入口，但「内容好不好」一直没有度量：
 *   · `track_events` 里已有 page_view / story_skip / story_pause / story_share 等埋点，
 *     但没有任何接口把它们聚成「完播率 / 停留时长 / 进店率 / 下单转化」；
 *   · 视频加热订单只记了 viewCount / clickCount（曝光权重 ×3 后的人工计数），
 *     看不出这一档加热是否真的带来进店和成交，ROI 无从判断；
 *   · 运营端「短视频内容」页只有状态与转码，没有数据列。
 *
 * 本模块只做「读 + 聚合」：
 *   输入 = track_events（埋点，事件级）+ 订单（成交事实，order.sourceStoryVideoId 归因）
 *   输出 = 按「视频 / 农户 / 商品」三个维度的漏斗与加热档位 ROI
 *
 * 归因口径（唯一）
 * ----------------
 * 1. **曝光**：`track_events` 里 event='story_exposure'，params.storyVideoId。
 *    普通视频与加热视频同口径（加热只是权重 ×3，不会凭空多出曝光事件）。
 * 2. **起播**：event='story_play'，params.storyVideoId。
 * 3. **完播**：event='story_complete'，params.storyVideoId。≥90% 进度由客户端判定后上报。
 * 4. **停留**：event='story_play' -> 'story_leave' 的时长由客户端直接写在
 *    'story_leave' 的 params.dwellMs；本模块只求和，不重算。
 * 5. **进店**：event='story_to_store'（点击「看她的店」/进店入口）params.storyVideoId。
 *    （不再合并 `store_view`：那个事件在故事页/详情页都会打，且不带 storyVideoId，
 *      混进来会让进店数虚高、还无法归因到具体视频。）
 * 6. **下单**：订单落库时的 `sourceStoryVideoId`（下单时由 order-confirm 带上并定格）。
 *    没有该字段的历史单不计入内容归因 —— 宁可不归因，也不拿别的来源硬凑。
 * 7. **成交金额**：订单 `payAmount`（分），只统计已支付且未取消的订单。
 *
 * 加热 ROI（C3）
 * --------------
 * 一行加热订单（exposures，ad=true）对应「该农户 + 生效时间段」：
 *   - 档位 = cycle（day / week / month）；
 *   - 成本 = loveCost（爱心值个数）或 amountFen（分）；
 *   - 产出 = 该农户在该时段内成交订单的 payAmount 合计，及其中「来源视频被加热」的订单；
 *   - ROI = 成交额 / 加热成本金额（amountFen）。
 * 需要说明：加热是「该商家当前及活动期内全部视频权重 ×3」，不是单条视频投放，
 * 所以归因按「农户 × 时间段」，不假装能归到单条视频。
 */

const DAY_MS = 86400000;

/** 取事件里的 storyVideoId（兼容历史埋点字段值可能是字符串） */
function sidOf(event) {
  const p = (event && event.params) || {};
  const n = Number(p.storyVideoId || p.story_video_id || 0);
  return n > 0 ? n : 0;
}

function farmerIdOf(event) {
  const p = (event && event.params) || {};
  const n = Number(p.farmerId || p.farmer_id || 0);
  return n > 0 ? n : 0;
}

function goodsIdOf(event) {
  const p = (event && event.params) || {};
  const n = Number(p.goodsId || p.goods_id || 0);
  return n > 0 ? n : 0;
}

/** 时间窗口：range=7d/30d/today/month → [start,end]；非法值回落 30d */
function rangeWindow(range, now) {
  const t = now === undefined ? Date.now() : Number(now);
  let key = String(range || '30d');
  if (['7d', '30d', 'today', 'month'].indexOf(key) === -1) key = '30d';
  let start;
  if (key === 'today') {
    const d = new Date(t);
    start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  } else if (key === '7d') start = t - 7 * DAY_MS;
  else if (key === 'month') {
    const d = new Date(t);
    start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  } else start = t - 30 * DAY_MS;
  return { key: key, start: start, end: t };
}

/** 参与归因的订单：已付款（含待发货/待收货/已完成/售后中），不含待付款、已取消、已退款 */
function isPaidOrder(o) {
  if (!o) return false;
  if (Number(o.status) === 6) return false;
  return !!o.payTime || [1, 2, 3, 5].indexOf(Number(o.status)) > -1;
}

/**
 * 取内容相关埋点（按时间窗）。
 * MySQL 下 track_events 不进请求快照（数据量大），必须走驱动直查；
 * JSON 下直接从 d.trackEvents 过滤。两边返回同构：[{event, params, ts}]。
 */
async function loadEvents(store, d, start, end) {
  const names = ['story_exposure', 'story_play', 'story_complete', 'story_leave',
    'story_to_store', 'story_share', 'story_skip'];
  let rows = [];
  if (store && store.driverName === 'mysql') {
    const list = await store.query(
      'SELECT `event`, `params`, `ts` FROM `track_events` WHERE `ts` >= ? AND `ts` < ? ' +
      'AND `event` IN (' + names.map(function () { return '?'; }).join(',') + ') LIMIT 200000',
      [Number(start), Number(end)].concat(names)
    );
    rows = list.map(function (r) {
      let params = r.params;
      if (typeof params === 'string') {
        try { params = JSON.parse(params); } catch (e) { params = {}; }
      }
      return { event: r.event, params: params || {}, ts: Number(r.ts || 0) };
    });
  } else {
    rows = ((d && d.trackEvents) || []).filter(function (e) {
      return e && names.indexOf(e.event) > -1 &&
        Number(e.ts) >= Number(start) && Number(e.ts) < Number(end);
    }).map(function (e) { return { event: e.event, params: e.params || {}, ts: Number(e.ts || 0) }; });
  }
  return rows;
}

function emptyBucket() {
  return {
    exposure: 0,
    play: 0,
    complete: 0,
    dwellMs: 0,
    toStore: 0,
    share: 0,
    skip: 0,
    orderCount: 0,
    orderAmountFen: 0,
  };
}

function finalize(bucket) {
  const play = Number(bucket.play || 0);
  const exposure = Number(bucket.exposure || 0);
  return {
    exposure: exposure,
    play: play,
    playRate: exposure ? Math.round(play / exposure * 1000) / 10 : 0,
    complete: Number(bucket.complete || 0),
    completeRate: play ? Math.round(Number(bucket.complete || 0) / play * 1000) / 10 : 0,
    avgDwellSec: play ? Math.round(Number(bucket.dwellMs || 0) / play / 100) / 10 : 0,
    toStore: Number(bucket.toStore || 0),
    storeRate: play ? Math.round(Number(bucket.toStore || 0) / play * 1000) / 10 : 0,
    share: Number(bucket.share || 0),
    skip: Number(bucket.skip || 0),
    orderCount: Number(bucket.orderCount || 0),
    orderAmountFen: Number(bucket.orderAmountFen || 0),
    orderRate: play ? Math.round(Number(bucket.orderCount || 0) / play * 1000) / 10 : 0,
  };
}

/** 按事件累加到 bucket（口径集中在这一处，视频/农户/商品三个维度共用） */
function accumulate(bucket, ev) {
  const evName = ev.event;
  const p = ev.params || {};
  if (evName === 'story_exposure') bucket.exposure += 1;
  else if (evName === 'story_play') bucket.play += 1;
  else if (evName === 'story_complete') bucket.complete += 1;
  else if (evName === 'story_leave') bucket.dwellMs += Math.max(0, Number(p.dwellMs || p.dwell_ms || 0));
  else if (evName === 'story_to_store') bucket.toStore += 1;
  else if (evName === 'story_share') bucket.share += 1;
  else if (evName === 'story_skip') bucket.skip += 1;
  return bucket;
}

/**
 * 内容归因汇总。
 *
 * @param {object} d        请求快照（JSON 驱动用：d.trackEvents / d.orders）
 * @param {object} options  { range, now, store }
 * @returns {Promise<object>} 看板数据
 */
async function build(d, options) {
  const opts = options || {};
  const store = opts.store || require('./store');
  const w = rangeWindow(opts.range, opts.now);
  const events = await loadEvents(store, d || {}, w.start, w.end);

  const videoIds = {};
  const farmerIds = {};
  const goodsIds = {};
  const byVideo = {};
  const byFarmer = {};
  const byGoods = {};
  const ensure = function (map, id) {
    if (!map[id]) map[id] = emptyBucket();
    return map[id];
  };

  /* ① 事件维度累加：视频为主维度，同时派生农户/商品（params 带 farmerId/goodsId 时） */
  events.forEach(function (ev) {
    const sid = sidOf(ev);
    const fid = farmerIdOf(ev);
    const gid = goodsIdOf(ev);
    if (sid) {
      videoIds[sid] = true;
      accumulate(ensure(byVideo, sid), ev);
    }
    if (fid) {
      farmerIds[fid] = true;
      accumulate(ensure(byFarmer, fid), ev);
    }
    if (gid) {
      goodsIds[gid] = true;
      accumulate(ensure(byGoods, gid), ev);
    }
  });

  /* ② 订单归因：只认下单时定格的 sourceStoryVideoId */
  const orders = ((d && d.orders) || []).filter(function (o) {
    const t = Number(o.payTime || o.createTime || 0);
    return t >= w.start && t < w.end && isPaidOrder(o);
  });
  orders.forEach(function (o) {
    const sid = Number(o.sourceStoryVideoId || 0);
    if (!sid) return;
    const b = ensure(byVideo, sid);
    b.orderCount += 1;
    b.orderAmountFen += Number(o.payAmount || 0);
    // 同时给这条视频的农户/商品维度补一笔（同一个订单只补一次，避免多商品重复计）
    const vidRow = ((d && d.storyVideos) || []).filter(function (v) {
      return Number(v.storyVideoId) === sid;
    })[0];
    if (vidRow) {
      const fb = ensure(byFarmer, Number(vidRow.farmerId || 0));
      fb.orderCount += 1;
      fb.orderAmountFen += Number(o.payAmount || 0);
      const gb = ensure(byGoods, Number(vidRow.primaryGoodsId || vidRow.goodsId || 0));
      gb.orderCount += 1;
      gb.orderAmountFen += Number(o.payAmount || 0);
    }
  });

  /* ③ 维度行：补视频/农户/商品的名字，按曝光降序 */
  const videoRows = Object.keys(byVideo).map(function (id) {
    const v = ((d && d.storyVideos) || []).filter(function (x) {
      return Number(x.storyVideoId) === Number(id);
    })[0] || {};
    return Object.assign({ storyVideoId: Number(id),
      title: v.title || v.displayName || '',
      farmerId: Number(v.farmerId || 0),
      farmerName: (v.displayName || ''),
    }, finalize(byVideo[id]));
  }).sort(function (a, b) { return b.exposure - a.exposure || b.orderAmountFen - a.orderAmountFen; });

  const farmerRows = Object.keys(byFarmer).map(function (id) {
    const f = ((d && d.farmers) || []).filter(function (x) {
      return Number(x.farmerId) === Number(id);
    })[0] || {};
    return Object.assign({ farmerId: Number(id), name: f.name || '' }, finalize(byFarmer[id]));
  }).sort(function (a, b) { return b.exposure - a.exposure; });

  const goodsRows = Object.keys(byGoods).map(function (id) {
    const g = ((d && d.goods) || []).filter(function (x) {
      return Number(x.goodsId) === Number(id);
    })[0] || {};
    return Object.assign({ goodsId: Number(id), name: g.name || '' }, finalize(byGoods[id]));
  }).sort(function (a, b) { return b.exposure - a.exposure; });

  /* ④ 全站汇总：求和不重算率（率由 total bucket 再算一次） */
  const total = emptyBucket();
  Object.keys(byVideo).forEach(function (id) {
    const b = byVideo[id];
    total.exposure += b.exposure; total.play += b.play; total.complete += b.complete;
    total.dwellMs += b.dwellMs; total.toStore += b.toStore; total.share += b.share;
    total.skip += b.skip; total.orderCount += b.orderCount; total.orderAmountFen += b.orderAmountFen;
  });

  return {
    range: w.key,
    window: { start: w.start, end: w.end },
    summary: finalize(total),
    videos: videoRows,
    farmers: farmerRows,
    goods: goodsRows,
  };
}

/** 加热订单档位 ROI（C3）：按「农户 × 生效时间」归因，不假装归到单条视频 */
function boostRoi(d, options) {
  const opts = options || {};
  const store = opts.store || require('./store');
  const w = rangeWindow(opts.range, opts.now);
  const now = opts.now === undefined ? Date.now() : Number(opts.now);
  const exposures = ((d && d.exposures) || []).filter(function (x) {
    if (!x.ad) return false;
    // 只看已经生效过的订单（已支付，状态非待支付/已取消；已结束仍算，它确实投放过）
    const status = Number(x.status);
    if (status === 0 || status === 3) return false;
    const end = Number(x.endAt || 0);
    return end >= w.start && Number(x.startAt || 0) <= w.end;
  });
  const orders = ((d && d.orders) || []).filter(function (o) {
    return isPaidOrder(o) && Number(o.payTime || 0) >= w.start && Number(o.payTime || 0) < w.end;
  }).map(function (o) {
    return {
      farmerId: Number(((o.items || [])[0] || {}).farmerId || 0),
      payAmount: Number(o.payAmount || 0),
      // 必须保留 payTime：下面的 inWindow 用它判断是否落在加热生效时段内，
      // 丢了它所有订单都会被过滤掉（ROI 恒 0）。
      payTime: Number(o.payTime || 0),
    };
  });

  return exposures.map(function (x) {
    const fid = Number(x.farmerId || 0);
    const start = Number(x.startAt || 0);
    const end = Number(x.endAt || 0);
    const inWindow = orders.filter(function (o) {
      return o.farmerId === fid && Number(o.payTime || 0) >= start && Number(o.payTime || 0) <= end;
    });
    const amountFen = inWindow.reduce(function (s, o) { return s + o.payAmount; }, 0);
    const costFen = Number(x.amountFen || 0);
    return {
      id: Number(x.id),
      orderNo: x.orderNo || '',
      farmerId: fid,
      shopName: x.shopName || '',
      cycle: x.cycle || '',
      cycleText: ({ day: '1 天', week: '7 天', month: '30 天' })[x.cycle] || '',
      startAt: start, endAt: end,
      status: now > end ? 4 : Number(x.status),
      costFen: costFen,
      loveCost: Number(x.loveCost || 0),
      orderCount: inWindow.length,
      amountFen: amountFen,
      roi: costFen > 0 ? Math.round((amountFen / costFen) * 100) / 100 : null,
      windowOrders: inWindow.length,
    };
  }).sort(function (a, b) { return (b.amountFen || 0) - (a.amountFen || 0); });
}

module.exports = {
  rangeWindow: rangeWindow,
  build: build,
  boostRoi: boostRoi,
  isPaidOrder: isPaidOrder,
  _accumulate: accumulate,
  _finalize: finalize,
  _emptyBucket: emptyBucket,
};
