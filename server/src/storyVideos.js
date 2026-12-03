/**
 * 故事视频领域逻辑。
 *
 * 首页一条内容 = 一个 PUBLISHED 的视频，明确绑定农户、门店与商品。
 * 旧的 farmers.video_url / goods.video_url 只保留兼容，不参与新故事流。
 */

const util = require('./util');
const exposureStatus = require('./exposureStatus');

/**
 * 状态机（2026-11-26，P3 修正）。
 *
 * 历史问题：`ready` 既是「转码完成」又被当作「可发布」，而「是否已上线」
 * 由另一个正交字段 `enabled` 表达。前端把两个正交概念压进同一个 Tab 和
 * 同一个 badge（`row.enabled ? '已发布' : row.statusText`），于是：
 *   · 「可发布」Tab 只按 status=ready 过滤，而发布动作把 status 又设回 ready、
 *     只改 enabled=true —— 所以「可发布」里必然混着已发布的视频；
 *   · 运营无法从状态本身判断一条视频到底是「待发布」还是「已上线」。
 *
 * 现在把 PUBLISHED 提升为显式状态：
 *   uploaded → queued → processing → ready（可发布，未上线）
 *                                        ↓ publish
 *                                   published（已发布，C 端可见）
 *                                        ↓ disable
 *                                    disabled（已停用，可再 publish）
 *   failed 为独立失败态，带 errorMessage。
 *
 * `enabled` 保留为「C 端可见性」的投影字段（feed 仍读它），但**不再参与
 * 状态判定与界面文案**：界面一律按 status 渲染，两者由 publish/disable
 * 两个动作在同一处同步写入，不会再分叉。
 */
const STATUS = {
  UPLOADED: 'uploaded',
  QUEUED: 'queued',
  PROCESSING: 'processing',
  READY: 'ready',
  PUBLISHED: 'published',
  FAILED: 'failed',
  DISABLED: 'disabled',
};

const STATUS_TEXT = {
  uploaded: '待绑定',
  queued: '等待处理',
  processing: '转码中',
  ready: '可发布',
  published: '已发布',
  failed: '处理失败',
  disabled: '已停用',
};

/**
 * 状态 → 展示色调，供前端 StatusBadge 直接使用。
 * 与 admin/src/components/StatusBadge.vue 的 tone 取值一致（g/o/r/b/n）。
 */
const STATUS_TONE = {
  uploaded: 'b',
  queued: 'o',
  processing: 'o',
  ready: 'g',
  published: 'g',
  failed: 'r',
  disabled: 'n',
};

function rowsOf(d) {
  if (!d.storyVideos) d.storyVideos = [];
  return d.storyVideos;
}

function nextId(d) {
  const max = rowsOf(d).reduce(function (m, x) {
    return Math.max(m, Number(x.storyVideoId) || 0);
  }, 0);
  if (!d.seq) d.seq = {};
  d.seq.storyVideo = Math.max(Number(d.seq.storyVideo || 0), max) + 1;
  return d.seq.storyVideo;
}

function find(d, id) {
  const n = Number(id || 0);
  return rowsOf(d).filter(function (x) { return Number(x.storyVideoId) === n; })[0] || null;
}

function farmerOf(d, farmerId) {
  return (d.farmers || []).filter(function (f) {
    return Number(f.farmerId) === Number(farmerId);
  })[0] || null;
}

function goodsOf(d, goodsId) {
  return (d.goods || []).filter(function (g) {
    return Number(g.goodsId) === Number(goodsId);
  })[0] || null;
}

function shopOf(d, shopId) {
  return (d.shops || []).filter(function (s) {
    return Number(s.shopId) === Number(shopId);
  })[0] || null;
}

function linksOf(d, storyVideoId) {
  return (d.storyVideoGoods || [])
    .filter(function (row) { return Number(row.storyVideoId) === Number(storyVideoId); })
    .sort(function (a, b) { return Number(a.sort || 0) - Number(b.sort || 0); });
}

function relatedGoodsOf(d, row) {
  const ids = linksOf(d, row.storyVideoId).map(function (link) { return Number(link.goodsId); });
  const primary = Number(row.primaryGoodsId || row.goodsId || 0);
  if (primary && ids.indexOf(primary) < 0) ids.unshift(primary);
  return ids.map(function (id) {
    return goodsOf(d, id);
  }).filter(Boolean);
}

function nextLinkId(d) {
  const max = (d.storyVideoGoods || []).reduce(function (m, row) {
    return Math.max(m, Number(row.id) || 0);
  }, 0);
  if (!d.seq) d.seq = {};
  d.seq.storyVideoGoods = Math.max(Number(d.seq.storyVideoGoods || 0), max) + 1;
  return d.seq.storyVideoGoods;
}

function setRelatedGoods(d, video, goodsIds, primaryGoodsId) {
  if (!d.storyVideoGoods) d.storyVideoGoods = [];
  d.storyVideoGoods = d.storyVideoGoods.filter(function (row) {
    return Number(row.storyVideoId) !== Number(video.storyVideoId);
  }).slice();
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  const unique = Array.from(new Set((goodsIds || []).map(Number).filter(Boolean)));
  unique.forEach(function (goodsId, index) {
    d.storyVideoGoods.push({
      id: nextLinkId(d),
      storyVideoId: Number(video.storyVideoId),
      goodsId: Number(goodsId),
      relationType: 'related',
      sort: index,
      createTime: now,
    });
  });
  const primary = Number(primaryGoodsId || unique[0] || 0);
  video.primaryGoodsId = primary;
  video.goodsId = primary;
  video.shopId = primary ? Number((goodsOf(d, primary) || {}).shopId || video.shopId || 0) : video.shopId;
}

function displayNameFor(farmer, goods) {
  const person = String(farmer && (farmer.contactName || farmer.name) || '').trim();
  const product = String(goods && goods.name || '').trim();
  return (person && product ? person + product : person ? person + '的小店' : product).slice(0, 128);
}

function view(d, row) {
  const farmer = farmerOf(d, row.farmerId) || {};
  const relatedGoods = relatedGoodsOf(d, row);
  const goods = relatedGoods[0] || goodsOf(d, row.goodsId) || {};
  return {
    storyVideoId: Number(row.storyVideoId),
    farmerId: Number(row.farmerId),
    shopId: Number(row.shopId),
    goodsId: Number(row.goodsId),
    primaryGoodsId: Number(row.primaryGoodsId || row.goodsId || 0),
    scopeType: row.scopeType || 'farmer_story',
    displayName: row.displayName || displayNameFor(farmer, goods),
    title: row.title || '',
    description: row.description || '',
    farmerName: farmer.name || '',
    merchantContactName: farmer.contactName || '',
    productName: goods.name || '',
    relatedGoods: relatedGoods.map(function (item) {
      return {
        goodsId: Number(item.goodsId),
        name: item.name || '',
        status: Number(item.status || 0),
        mainImage: item.mainImage || '',
        priceFen: Number(item.price || 0),
      };
    }),
    region: farmer.regionFull || farmer.regionText || '',
    videoUrl: row.videoUrl || '',
    posterUrl: row.posterUrl || '',
    durationSec: Number(row.durationSec || 0),
    width: Number(row.width || 0),
    height: Number(row.height || 0),
    status: row.status || STATUS.UPLOADED,
    statusText: STATUS_TEXT[row.status] || row.status || '',
    /** 前端 StatusBadge 直接用，避免各页面各写一套 tone 判断 */
    statusTone: STATUS_TONE[row.status] || 'n',
    enabled: !!row.enabled,
    errorMessage: row.errorMessage || '',
    attemptCount: Number(row.attemptCount || 0),
    uploadAdminName: row.uploadAdminName || '',
    publishTime: Number(row.publishTime || 0),
    createTime: row.createTime || '',
    updateTime: row.updateTime || '',
  };
}

/**
 * 可进入首页的视频：状态必须是 PUBLISHED（2026-11-26 起），
 * 且农户认证、门店营业、商品在售且有库存。
 * 任何一环失效都不拿图片兜底，而是直接从视频池移除。
 *
 * 兼容说明：历史数据里「已发布」是用 ready + enabled=true 表达的，
 * 这里同时接受这两种写法，避免升级瞬间首页真空。新写入一律用 PUBLISHED。
 */
function isPublished(row) {
  if (!row) return false;
  if (row.status === STATUS.PUBLISHED) return true;
  return row.status === STATUS.READY && !!row.enabled;
}

function eligible(d, now) {
  const t = now === undefined || now === null ? Date.now() : Number(now);
  return rowsOf(d).filter(function (row) {
    if (!isPublished(row) || !row.videoUrl) return false;
    const farmer = farmerOf(d, row.farmerId);
    const shop = shopOf(d, row.shopId);
    if (!farmer || Number(farmer.certStatus) !== 1) return false;
    if (!shop || Number(shop.status) !== 1) return false;
    const related = relatedGoodsOf(d, row);
    if (related.length) {
      const saleable = related.some(function (goods) {
        return Number(goods.status) === 1 && Number(goods.stock || 0) > 0;
      });
      if (!saleable) return false;
    }
    return !row.publishTime || Number(row.publishTime) <= t;
  });
}

/** 当前活跃的曝光加速：同一农户的多笔权益不叠加，仍为 3 倍。 */
function boostMap(d, now) {
  const t = now === undefined || now === null ? Date.now() : Number(now);
  const map = {};
  (d.exposures || []).forEach(function (x) {
    if (!x.ad) return;
    if (exposureStatus.effectiveStatus(x, t) !== exposureStatus.STATUS.LIVE) return;
    map[String(Number(x.farmerId || 0))] = 3;
  });
  return map;
}

function weightOf(row, boosts) {
  return Number((boosts || {})[String(row.farmerId)] || 1);
}

/** 确定性加权无放回洗牌：每个条目在当前轮最多一次，加热条目有 3 倍入选概率。 */
function weightedCycle(list, boosts, seedInput) {
  const pool = list.map(function (row) {
    return { row: row, weight: weightOf(row, boosts) };
  });
  let seed = (Number(seedInput || 0) >>> 0) || 1;
  const rand = function () {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const out = [];
  while (pool.length) {
    let total = pool.reduce(function (sum, x) { return sum + x.weight; }, 0);
    let pick = rand() * total;
    let at = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      pick -= pool[i].weight;
      if (pick <= 0) { at = i; break; }
    }
    out.push(pool.splice(at, 1)[0].row);
  }
  return out;
}

function cursorSeed(seedInput) {
  const seed = Number(seedInput || 0) >>> 0;
  return (Math.imul(seed, 1664525) + 1013904223) >>> 0;
}

function encodeCursor(state) {
  return Buffer.from(JSON.stringify(state), 'utf8')
    .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeCursor(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/') +
      '==='.slice((text.length + 3) % 4);
    const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      seed: Number(parsed.seed || 0) >>> 0,
      offset: Math.max(0, Math.floor(Number(parsed.offset || 0))),
      cycle: Math.max(0, Math.floor(Number(parsed.cycle || 0))),
      recent: Array.isArray(parsed.recent) ? parsed.recent.map(Number).filter(Boolean).slice(-10) : [],
    };
  } catch (e) {
    return null;
  }
}

/**
 * 故事流分页：一次只返回一页，不使用 total 做展示。
 *
 * cursor 自带本轮 seed、偏移和上一轮尾部 id；当前轮用尽后换 seed 开始下一轮，
 * 并排除最近 10 条。视频池小于排除窗口时允许当前条目继续出现，保证无限流不中断。
 */
function feedPage(d, input, now) {
  const opts = input || {};
  const pageSize = Math.min(10, Math.max(1, Number(opts.pageSize) || 6));
  const t = now === undefined || now === null ? Date.now() : Number(now);
  const available = eligible(d, t);
  if (!available.length) {
    return { list: [], nextCursor: '', hasMore: false };
  }

  let state = decodeCursor(opts.cursor);
  if (!state) {
    const dayKey = new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
    const base = ((Number(opts.userId || 0) + 1) * 2654435761 + Number(dayKey)) >>> 0;
    state = { seed: base, offset: 0, cycle: 0, recent: [] };
  }

  const boosts = boostMap(d, t);
  const ordered = weightedCycle(available, boosts, state.seed);
  let pool = ordered;
  if (state.offset === 0 && state.recent.length) {
    const recent = {};
    state.recent.forEach(function (id) { recent[String(id)] = true; });
    const filtered = ordered.filter(function (row) {
      return !recent[String(row.storyVideoId)];
    });
    if (filtered.length) pool = filtered;
  }

  const pageRows = pool.slice(state.offset, state.offset + pageSize);
  const list = pageRows.map(function (row) { return feedCard(d, row, boosts); });
  const nextOffset = state.offset + pageRows.length;
  let nextCursor;
  if (nextOffset >= pool.length) {
    const recent = pool.slice(-10).map(function (row) { return Number(row.storyVideoId); });
    nextCursor = encodeCursor({
      seed: cursorSeed(state.seed),
      offset: 0,
      cycle: state.cycle + 1,
      recent: recent,
    });
  } else {
    nextCursor = encodeCursor(Object.assign({}, state, { offset: nextOffset }));
  }
  return { list: list, nextCursor: nextCursor, hasMore: true };
}

function feedCard(d, row, boosts) {
  const farmer = farmerOf(d, row.farmerId) || {};
  const relatedGoods = relatedGoodsOf(d, row);
  const goods = relatedGoods[0] || goodsOf(d, row.goodsId) || {};
  const saleableGoods = relatedGoods.filter(function (item) {
    return Number(item.status) === 1 && Number(item.stock || 0) > 0;
  });
  const prices = (d.skus || [])
    .filter(function (s) {
      return saleableGoods.some(function (item) { return Number(item.goodsId) === Number(s.goodsId); }) &&
        Number(s.stock || 0) > 0;
    })
    .map(function (s) { return Number(s.price || 0); })
    .filter(function (p) { return p > 0; });
  return {
    cardType: 'story',
    storyVideoId: Number(row.storyVideoId),
    farmerId: Number(row.farmerId),
    goodsId: Number(row.primaryGoodsId || row.goodsId || 0),
    displayName: row.displayName || displayNameFor(farmer, goods),
    title: row.title || '',
    description: row.description || '',
    name: farmer.name || '',
    region: farmer.regionFull || farmer.regionText || '',
    goodsName: saleableGoods.length === 1 ? goods.name || '' : '',
    goodsCount: saleableGoods.length,
    relatedGoods: saleableGoods.map(function (item) {
      return {
        goodsId: Number(item.goodsId),
        name: item.name || '',
        mainImage: item.mainImage || '',
        priceFen: Number(item.price || 0),
      };
    }),
    minPriceFen: prices.length ? Math.min.apply(null, prices) : Number(goods.price || 0),
    // 首页便签用的主图（设计稿 M30：右侧纸片上方的小图）
    goodsImage: (saleableGoods[0] && saleableGoods[0].mainImage) || goods.mainImage || '',
    videoUrl: row.videoUrl || '',
    videoPoster: row.posterUrl || '',
    videoDurationSec: Number(row.durationSec || 0),
    weight: weightOf(row, boosts),
    boosted: weightOf(row, boosts) > 1,
  };
}

function touchBoostImpressions(d, cards, now) {
  const t = now === undefined || now === null ? Date.now() : Number(now);
  const farmerIds = {};
  cards.forEach(function (c) { farmerIds[String(c.farmerId)] = true; });
  let changed = false;
  (d.exposures || []).forEach(function (x) {
    if (!x.ad) return;
    if (exposureStatus.effectiveStatus(x, t) !== exposureStatus.STATUS.LIVE) return;
    if (!farmerIds[String(Number(x.farmerId || 0))]) return;
    x.viewCount = Number(x.viewCount || 0) + 1;
    changed = true;
  });
  return changed;
}

function touchBoostClick(d, storyVideoId, now) {
  const row = find(d, storyVideoId);
  if (!row) return false;
  const t = now === undefined || now === null ? Date.now() : Number(now);
  let changed = false;
  (d.exposures || []).forEach(function (x) {
    if (!x.ad || Number(x.farmerId) !== Number(row.farmerId)) return;
    if (exposureStatus.effectiveStatus(x, t) !== exposureStatus.STATUS.LIVE) return;
    x.clickCount = Number(x.clickCount || 0) + 1;
    changed = true;
  });
  return changed;
}

/** 下发给小程序的视频视图：故事流卡片与故事页顶部必须同构，避免两处字段名漂移 */
function videoOf(row) {
  if (!row) return null;
  return {
    storyVideoId: Number(row.storyVideoId),
    farmerId: Number(row.farmerId),
    videoUrl: row.videoUrl || '',
    posterUrl: row.posterUrl || '',
    durationSec: Number(row.durationSec || 0),
    title: row.title || '',
    description: row.description || '',
  };
}

/**
 * 农户故事页顶部媒体：取该农户最新一条「可发布」的视频。
 *
 * 与首页故事流用同一个 eligible() 判定（视频 ready + 已发布 + 农户认证 +
 * 门店营业 + 商品在售），避免出现「首页刷不到、故事页却能播」的口径分叉。
 * 没有合格视频时返回 null，故事页回退到商品主图 —— 不拿假视频占位。
 *
 * ⚠️ 这只是**兜底口径**。用户从首页某条故事点进来时必须用 publishedById 锁定那一集，
 * 否则同一农户有多条视频时会出现「首页看的是 A、点进来变成 B」（见 publishedById 注释）。
 */
function publishedForFarmer(d, farmerId, now) {
  const fid = Number(farmerId) || 0;
  if (!fid) return null;
  const rows = eligible(d, now)
    .filter(function (row) { return Number(row.farmerId) === fid; })
    .sort(function (a, b) {
      return Number(b.publishTime || 0) - Number(a.publishTime || 0) ||
        Number(b.storyVideoId || 0) - Number(a.storyVideoId || 0);
    });
  return videoOf(rows[0]);
}

/**
 * 农户故事页顶部媒体（按入口锁定）：从首页故事流某张卡片点进来时，继续播**这一条**。
 *
 * 为什么必须存在：
 *   feedPage 用 weightedCycle 把全部可发布视频加权轮播打散，同一农户有多条时，
 *   首屏露出的往往**不是**最新那条；而 publishedForFarmer 固定取最新。
 *   两者一撞就是客户反馈的「故事首页和农户故事页视频不一样」——
 *   用户看到 A 点「我来帮」进去变 B，观感像点错了人。
 *
 * 仍然过 eligible()：视频被下架/停用、农户掉认证、店铺打烊后，
 * 不能靠把一个旧 storyVideoId 挂在 URL 上复活。
 * 不满足时返回 null，调用方回退 publishedForFarmer。
 */
function publishedById(d, storyVideoId, now) {
  const id = Number(storyVideoId) || 0;
  if (!id) return null;
  const row = eligible(d, now).filter(function (x) {
    return Number(x.storyVideoId) === id;
  })[0];
  return videoOf(row);
}

/**
 * 一次性数据迁移（2026-11-26，P3）：把「ready + enabled=true」的历史表达
 * 归一成显式 status='published'。
 *
 * 为什么需要：老数据里「已发布」是靠 ready + enabled 两个字段拼出来的。
 * 若只改代码不迁数据，升级后：
 *   · 「可发布」Tab（status=ready）里仍然混着已发布的视频 —— 运营看到的问题没解决；
 *   · 「已发布」Tab（status=published）则是空的。
 * 迁移后两者彻底分开，且 eligible() 仍兼容旧写法（双保险）。
 *
 * 幂等：只处理 status===ready && enabled 的行，跑多次结果一致。
 * @returns {number} 迁移条数
 */
function migratePublishedStatus(d) {
  let n = 0;
  rowsOf(d).forEach(function (row) {
    if (row.status === STATUS.READY && row.enabled) {
      row.status = STATUS.PUBLISHED;
      n += 1;
    }
    // 反向兜底：published 但 enabled 被置 false 的脏数据，恢复可见性投影
    if (row.status === STATUS.PUBLISHED && !row.enabled) {
      row.enabled = true;
    }
  });
  return n;
}

module.exports = {
  STATUS,
  STATUS_TEXT,
  STATUS_TONE,
  isPublished,
  migratePublishedStatus,
  rowsOf,
  nextId,
  find,
  farmerOf,
  goodsOf,
  shopOf,
  displayNameFor,
  view,
  eligible,
  boostMap,
  weightOf,
  weightedCycle,
  feedPage,
  decodeCursor,
  encodeCursor,
  feedCard,
  linksOf,
  relatedGoodsOf,
  setRelatedGoods,
  touchBoostImpressions,
  touchBoostClick,
  publishedForFarmer,
  publishedById,
  videoOf,
};
