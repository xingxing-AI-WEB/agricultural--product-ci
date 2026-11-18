/**
 * 商品评价（C 端展示 + 买家提交 + 商家回复）
 *
 * 为什么单独一个模块：
 *   - 商品列表（briefGoods）、商品详情、农户故事商品卡三处都要展示「评价数 / 好评率」，
 *     任何一处各算各的就会在同一个商品上出现两个好评率；
 *   - JSON 驱动与 MySQL 驱动都从同一个 `reviews` 集合读，渲染天然一致；
 *   - 买家提交与商家回复都要做归属校验，放在同一处避免 C 端/商家端各写一套。
 *
 * 口径：
 *   - 只统计 status != 0 的评价（运营下架的差评不参与展示，但保留在库里）；
 *   - 好评 = 4 星及以上；好评率按四舍五入取整，0 条评价时返回 0；
 *   - 昵称在读取时统一脱敏，前端拿不到原始昵称；
 *   - 一条订单商品只允许评价一次（orderNo + goodsId + skuId）。
 */

const util = require('./util');
const { bizError } = require('./http');

const MAX_CONTENT = 200;
const MAX_REPLY = 200;

function rowsOf(d) {
  if (!d.reviews) d.reviews = [];
  return d.reviews;
}

/** 与 careValue.maskNickname / rules.maskNickname 同口径：首字 + ** + 末字 */
function maskNickname(name) {
  const n = String(name == null ? '' : name).trim() || '爱心用户';
  const chars = Array.from(n);
  if (chars.length <= 2) return chars[0] + '**';
  return chars[0] + '**' + chars[chars.length - 1];
}

function goodsOf(d, goodsId) {
  const gid = Number(goodsId) || 0;
  return (d.goods || []).filter(function (g) { return Number(g.goodsId) === gid; })[0] || null;
}

function visibleOf(d, goodsId) {
  const gid = Number(goodsId) || 0;
  if (!gid) return [];
  return rowsOf(d).filter(function (r) {
    return Number(r.goodsId) === gid && Number(r.status) !== 0;
  });
}

function summaryOf(d, goodsId) {
  const list = visibleOf(d, goodsId);
  const count = list.length;
  if (!count) {
    return { count: 0, goodCount: 0, goodRate: 0, avgRating: 0, avgText: '暂无评价' };
  }
  const total = list.reduce(function (s, r) { return s + Number(r.rating || 0); }, 0);
  const good = list.filter(function (r) { return Number(r.rating || 0) >= 4; }).length;
  const avg = total / count;
  return {
    count: count,
    goodCount: good,
    goodRate: Math.round(good * 100 / count),
    avgRating: Math.round(avg * 10) / 10,
    avgText: avg.toFixed(1),
  };
}

/** 一次请求内批量算好，列表逐件复用；避免 N 个商品各自扫一遍评价集合 */
function summaryMap(d) {
  const map = {};
  rowsOf(d).forEach(function (r) {
    if (Number(r.status) === 0) return;
    const key = String(Number(r.goodsId) || 0);
    if (!map[key]) map[key] = { count: 0, goodCount: 0, total: 0 };
    const row = map[key];
    row.count += 1;
    row.total += Number(r.rating || 0);
    if (Number(r.rating || 0) >= 4) row.goodCount += 1;
  });
  Object.keys(map).forEach(function (key) {
    const row = map[key];
    row.goodRate = row.count ? Math.round(row.goodCount * 100 / row.count) : 0;
    row.avgRating = row.count ? Math.round((row.total / row.count) * 10) / 10 : 0;
    row.avgText = row.count ? row.avgRating.toFixed(1) : '暂无评价';
    delete row.total;
  });
  return map;
}

/** 单条评价的对外展示结构（C 端 / 商家端共用） */
function reviewView(r) {
  return {
    reviewId: Number(r.id || 0),
    goodsId: Number(r.goodsId || 0),
    skuId: Number(r.skuId || 0),
    orderNo: String(r.orderNo || ''),
    shopId: Number(r.shopId || 0),
    farmerId: Number(r.farmerId || 0),
    goodsName: String(r.goodsName || ''),
    goodsImage: String(r.goodsImage || ''),
    nickname: r.nicknameMasked ? String(r.nickname || '') : maskNickname(r.nickname),
    rating: Number(r.rating || 5),
    content: String(r.content || ''),
    specText: String(r.specText || ''),
    createTimeText: String(r.createTime || '').slice(0, 10),
    replyContent: String(r.replyContent || ''),
    replyTimeText: String(r.replyTime || '').slice(0, 10),
    replyByName: String(r.replyByName || ''),
  };
}

/** C 端公开评价不得携带订单号、商户归属等内部字段。 */
function publicReviewView(r) {
  const row = reviewView(r);
  return {
    reviewId: row.reviewId,
    goodsId: row.goodsId,
    goodsName: row.goodsName,
    goodsImage: row.goodsImage,
    nickname: row.nickname,
    rating: row.rating,
    content: row.content,
    specText: row.specText,
    createTimeText: row.createTimeText,
    replyContent: row.replyContent,
    replyTimeText: row.replyTimeText,
    replyByName: row.replyByName,
  };
}

function pageOf(d, goodsId, query) {
  const q = query || {};
  const list = visibleOf(d, goodsId).slice().sort(function (a, b) {
    if (Number(a.sort || 0) !== Number(b.sort || 0)) return Number(b.sort || 0) - Number(a.sort || 0);
    return Number(b.id || 0) - Number(a.id || 0);
  });
  const pageNum = Math.max(1, Math.floor(Number(q.pageNum) || 1));
  const pageSize = Math.min(20, Math.max(1, Math.floor(Number(q.pageSize) || 10)));
  const start = (pageNum - 1) * pageSize;
  const rows = list.slice(start, start + pageSize);
  return {
    summary: summaryOf(d, goodsId),
    list: rows.map(publicReviewView),
    total: list.length,
    pageNum: pageNum,
    pageSize: pageSize,
    hasMore: start + rows.length < list.length,
  };
}

/** 某订单已评价的商品：key = goodsId:skuId */
function reviewedMapOfOrder(d, orderNo) {
  const map = {};
  rowsOf(d).forEach(function (r) {
    if (String(r.orderNo || '') !== String(orderNo || '')) return;
    map[String(Number(r.goodsId) || 0) + ':' + String(Number(r.skuId) || 0)] = reviewView(r);
  });
  return map;
}

/** 一次扫描建立多个订单的评价索引，供列表和聚合接口复用。 */
function reviewedMapsOfOrders(d, orderNos) {
  const wanted = {};
  (orderNos || []).forEach(function (orderNo) {
    const key = String(orderNo || '');
    if (key) wanted[key] = true;
  });
  if (!Object.keys(wanted).length) return {};
  const maps = {};
  rowsOf(d).forEach(function (r) {
    const orderNo = String(r.orderNo || '');
    if (!wanted[orderNo]) return;
    if (!maps[orderNo]) maps[orderNo] = {};
    maps[orderNo][String(Number(r.goodsId) || 0) + ':' + String(Number(r.skuId) || 0)] = reviewView(r);
  });
  return maps;
}

function nextReviewId(d) {
  const max = rowsOf(d).reduce(function (m, r) { return Math.max(m, Number(r.id) || 0); }, 0);
  d.seq = d.seq || {};
  d.seq.review = Math.max(Number(d.seq.review || 0), max) + 1;
  return d.seq.review;
}

/**
 * 买家提交评价。
 * @param d        数据快照
 * @param userId   当前登录用户
 * @param order    已完成订单（路由已校验归属与状态）
 * @param payload  { items: [{ goodsId, skuId, rating, content }] }
 * @param nickname 买家昵称（读取时脱敏）
 */
function createForOrder(d, userId, order, payload, nickname) {
  const input = payload || {};
  const list = Array.isArray(input.items) ? input.items : [];
  if (!list.length) throw bizError(40084, '请选择要评价的商品');

  const orderItems = order.items || [];
  const reviewed = reviewedMapOfOrder(d, order.orderNo);
  const seen = {};
  const created = [];

  list.forEach(function (row) {
    const goodsId = Number(row && row.goodsId);
    const skuId = Number(row && row.skuId);
    if (!goodsId || !skuId) throw bizError(40084, '评价商品参数不完整');
    const key = goodsId + ':' + skuId;
    if (seen[key]) return;
    seen[key] = true;

    const item = orderItems.filter(function (it) {
      return Number(it.goodsId) === goodsId && Number(it.skuId) === skuId;
    })[0];
    if (!item) throw bizError(40084, '评价的商品不属于该订单');
    if (reviewed[key]) return; // 已评价过：幂等跳过

    const rating = Number(row.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw bizError(40084, '请给商品打 1–5 星');
    }
    const content = String(row.content == null ? '' : row.content).trim().slice(0, MAX_CONTENT);
    const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
    const review = {
      id: nextReviewId(d),
      orderNo: String(order.orderNo || ''),
      goodsId: goodsId,
      skuId: skuId,
      shopId: Number(item.shopId || order.shopId || 0),
      farmerId: Number(item.farmerId || 0),
      goodsName: String(item.goodsName || ''),
      goodsImage: String(item.image || ''),
      userId: Number(userId || 0),
      nickname: String(nickname || ''),
      nicknameMasked: false,
      rating: rating,
      content: content,
      specText: String(item.spec || ''),
      status: 1,
      sort: 0,
      createTime: now,
      replyContent: '',
      replyTime: '',
      replyByName: '',
    };
    // 新评价排最前：pageOf 先按 sort 倒序
    review.sort = review.id;
    rowsOf(d).push(review);
    created.push(review);
  });

  if (!created.length) throw bizError(40084, '这些商品已经评价过了');
  return { count: created.length, reviews: created.map(reviewView) };
}

/** 商家可见评价：优先按评价上的 farmerId/shopId 归属，老数据回退到商品归属 */
function merchantReviewsOf(d, actor) {
  const kind = actor && actor.kind;
  if (kind === 'platform') return rowsOf(d).slice();
  if (kind !== 'farmer' && kind !== 'shop') return [];
  return rowsOf(d).filter(function (r) {
    const g = Number(r.farmerId) && Number(r.shopId) ? null : goodsOf(d, r.goodsId);
    const farmerId = Number(r.farmerId || (g && g.farmerId) || 0);
    const shopId = Number(r.shopId || (g && g.shopId) || 0);
    if (kind === 'farmer') return farmerId === Number(actor.farmerId || 0);
    return shopId === Number(actor.shopId || 0);
  });
}

function merchantPage(d, actor, query) {
  const q = query || {};
  const all = merchantReviewsOf(d, actor).slice().sort(function (a, b) {
    if (Number(a.sort || 0) !== Number(b.sort || 0)) return Number(b.sort || 0) - Number(a.sort || 0);
    return Number(b.id || 0) - Number(a.id || 0);
  });
  const pageNum = Math.max(1, Math.floor(Number(q.pageNum) || 1));
  const pageSize = Math.min(20, Math.max(1, Math.floor(Number(q.pageSize) || 10)));
  const start = (pageNum - 1) * pageSize;
  return {
    list: all.slice(start, start + pageSize).map(reviewView),
    total: all.length,
    pageNum: pageNum,
    pageSize: pageSize,
    hasMore: start + pageSize < all.length,
    pendingReply: all.filter(function (r) { return !String(r.replyContent || '').trim(); }).length,
  };
}

/** 商家回复 / 修改回复 */
/** 我的评价：只按 userId 过滤，包含已隐藏评价（前台标状态，不混入公开列表） */
function mineReviewsOf(d, userId) {
  return rowsOf(d).filter(function (r) {
    return Number(r.userId) === Number(userId);
  }).sort(function (a, b) {
    if (Number(a.sort || 0) !== Number(b.sort || 0)) return Number(b.sort || 0) - Number(a.sort || 0);
    return Number(b.id || 0) - Number(a.id || 0);
  });
}

function minePage(d, userId, query) {
  const q = query || {};
  const all = mineReviewsOf(d, userId);
  const pageNum = Math.max(1, Math.floor(Number(q.pageNum) || 1));
  const pageSize = Math.min(20, Math.max(1, Math.floor(Number(q.pageSize) || 10)));
  const start = (pageNum - 1) * pageSize;
  const rows = all.slice(start, start + pageSize);
  return {
    list: rows.map(function (r) {
      const v = reviewView(r);
      v.status = Number(r.status || 0);
      v.statusText = Number(r.status) === 0 ? '已隐藏' : '已发布';
      return v;
    }),
    total: all.length,
    pageNum: pageNum,
    pageSize: pageSize,
    hasMore: start + rows.length < all.length,
  };
}

function merchantReply(d, actor, reviewId, content, operatorName) {
  const id = Number(reviewId || 0);
  const review = merchantReviewsOf(d, actor).filter(function (r) { return Number(r.id) === id; })[0];
  // 越权与不存在统一按「不存在」返回，避免暴露别的商家有多少条评价
  if (!review) throw bizError(40004, '评价不存在');
  const text = String(content == null ? '' : content).trim().slice(0, MAX_REPLY);
  if (!text) throw bizError(40084, '请输入回复内容');
  review.replyContent = text;
  review.replyTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  review.replyByName = String(operatorName || '');
  return reviewView(review);
}

module.exports = {
  summaryOf: summaryOf,
  summaryMap: summaryMap,
  pageOf: pageOf,
  reviewedMapOfOrder: reviewedMapOfOrder,
  reviewedMapsOfOrders: reviewedMapsOfOrders,
  createForOrder: createForOrder,
  mineReviewsOf: mineReviewsOf,
  minePage: minePage,
  merchantReviewsOf: merchantReviewsOf,
  merchantPage: merchantPage,
  merchantReply: merchantReply,
  reviewView: reviewView,
  maskNickname: maskNickname,
  MAX_CONTENT: MAX_CONTENT,
  MAX_REPLY: MAX_REPLY,
};
