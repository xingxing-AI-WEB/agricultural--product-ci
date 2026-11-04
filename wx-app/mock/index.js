/**
 * Mock 服务端
 * - 内存数据库 + Storage 持久化（冷启动不丢）
 * - 下单/支付/取消/退款会真实改状态、扣/放库存、生成门店配送轨迹
 * - sweep()：① 待付款 15 分钟超时自动取消并释放库存；② 支付满 60s 模拟运营接单；
 *   ③ 售后满 8s 模拟审核通过；④ 农户认证提交满 20s 模拟运营端一级审核通过
 * - Mock 行为可通过 config.mock 调整；真实联调时把 config.mock.enable 置为 false
 */

const config = require('../config/index');
const D = require('./data');
const S = require('./shops');
const G = require('./geo');
const DIST = require('./distribute');
const SET = require('./settlement');
const LOVE = require('./love');
const MEDAL = require('./medal');
const util = require('../utils/util');

/** v3：2026-11-02 证书收口为捐赠证书（旧缓存里的爱心关爱/农户荣誉证书作废，需整体重建） */
const DB_KEY = 'xz_mock_db_v3';
const DB_KEY_LEGACY = 'xz_mock_db_v1';
const DB_KEY_V2 = 'xz_mock_db_v2';

/** 接单/审核模拟时间（演示用，便于走完整链路） */
const AUTO_ACCEPT_AFTER_MS = 60 * 1000;
const AUTO_REFUND_APPROVE_AFTER_MS = 8 * 1000;
/** 农户认证：提交满 20s 模拟运营端「一级审核通过」（真实环境由 admin-web 审核） */
const AUTO_CERT_APPROVE_AFTER_MS = 20 * 1000;

let db = null;

/**
 * 关爱演示用户：昵称虚构、无头像（前端用首字圆形兜底）。
 * 与 server/tools/seed_care_demo.js 保持同一套人设，演示环境切 mock / 切后端看到的是同一批人。
 */
const CARE_DEMO_USERS = [
  { userId: 2, nickname: '阿岚' }, { userId: 3, nickname: '小满' },
  { userId: 4, nickname: '林间' }, { userId: 5, nickname: '苏禾' },
  { userId: 6, nickname: '柒月' }, { userId: 7, nickname: '沉舟' },
  { userId: 8, nickname: '白露' }, { userId: 9, nickname: '一诺' },
  { userId: 10, nickname: '南山' },
];

/** mock 版关爱流水：给前 3 位农户各生成 6 条，时间跨两天，列表才有「今天/昨天」两种文案 */
function buildDemoCareLogs(farmers) {
  const out = [];
  const now = Date.now();
  let id = 0;
  (farmers || []).slice(0, 3).forEach(function (f, fi) {
    for (let i = 0; i < 6; i++) {
      id += 1;
      const ts = now - (((6 - i) * 4 - 1) * 3600 + fi * 60) * 1000;
      out.push({
        id: id,
        userId: CARE_DEMO_USERS[(fi + i) % CARE_DEMO_USERS.length].userId,
        farmerId: f.farmerId,
        careDate: util.formatTime(ts, 'YYYY-MM-DD'),
        careNo: 'CARE-' + String(id).padStart(6, '0'),
        createTime: util.formatTime(ts, 'YYYY-MM-DD HH:mm:ss'),
      });
    }
  });
  return out;
}

function buildDb() {
  return {
    // 老农产商品（挂社区直供点） + v0.4 门店自营商品
    goods: D.GOODS.concat(S.buildShopGoods()),
    skus: D.GOODS_SKU.concat(S.buildShopSkus()),
    categories: D.CATEGORIES,
    farmers: D.FARMERS,
    banners: D.BANNERS,
    charityZone: D.CHARITY_ZONE,
    platformStat: D.PLATFORM_STAT,
    addresses: util.clone(D.ADDRESSES),
    messages: util.clone(D.MESSAGES),
    orders: D.buildInitialOrders(),
    user: util.clone(D.USER),
    // 农户侧
    farmerSelf: util.clone(D.FARMER_SELF),
    farmerIncome: util.clone(D.FARMER_INCOME),
    farmerMaterialLogs: util.clone(D.FARMER_MATERIAL_LOGS),
    // v0.4 社区电商：门店 / 门店商品 / 履约台账
    shops: util.clone(S.SHOPS),
    // v0.4 M4 一级分销（只记账）
    distributors: [],
    commissionRecords: [],
    // v0.5 爱心值：账户 + 全量流水（与后端 love_accounts / love_transactions 同构）
    loveAccounts: [],
    loveTransactions: [],
    // 兑换单（换零钱）：主表，流水只是它的账务投影
    loveExchanges: [],
    // 捐赠单（F 批次）：不可撤回，台账平台 20% / 商家 80% 拆分；种子铺 2 笔，证书联查用
    donations: util.clone(D.DONATIONS),
    // 公益时长申请单（F 批次）：人工审核，通过时才扣爱心值
    durationOrders: [],
    // E 批次 内容与荣誉：故事流穿插的运营卡 + 招商线索（与 server seed 同口径）
    exposures: util.clone(D.EXPOSURES),
    leads: util.clone(D.LEADS),
    // F 批次 证书：只保留捐赠证书（捐赠联动发证，与 server seed 同口径）
    certificates: util.clone(D.CERTIFICATES),
    // 关爱他一下（2026-10-29）：关爱流水 + 静默关注
    // 演示数据：mock 下没有真实用户，空表会让「谁关爱了他」永远是 0 人
    careLogs: buildDemoCareLogs(D.FARMERS),
    follows: [],
    // 勋章（批次 G）：点亮记录
    medals: [],
    seq: {
      address: 100, order: 100, message: 100, materialLog: 100,
      commission: 0, loveTx: 0,
    },
  };
}

function load() {
  if (db) return db;
  try {
    // 清理旧版缓存（v1 为快递物流时代的数据结构，含旧快递订单；v2 含已下线的非捐赠证书）
    if (wx.removeStorageSync) {
      wx.removeStorageSync(DB_KEY_LEGACY);
      wx.removeStorageSync(DB_KEY_V2);
    }
    const cached = wx.getStorageSync(DB_KEY);
    if (cached && cached.orders && cached.goods) {
      db = cached;
      // 兼容旧版缓存：补齐农户侧字段（不破坏已有订单/购物车数据）
      if (!db.farmerSelf) db.farmerSelf = util.clone(D.FARMER_SELF);
      if (!db.farmerIncome) db.farmerIncome = util.clone(D.FARMER_INCOME);
      if (!db.farmerMaterialLogs) db.farmerMaterialLogs = util.clone(D.FARMER_MATERIAL_LOGS);
      if (!db.seq) db.seq = { address: 100, order: 100, message: 100, materialLog: 100 };
      if (!db.seq.materialLog) db.seq.materialLog = 100;
      // v0.4 兼容旧缓存
      if (!db.shops) db.shops = util.clone(S.SHOPS);
      // 批次 4：自提已删除，清掉旧缓存里的自提台账与序号段
      if (db.pickupRecords) delete db.pickupRecords;
      if (db.seq && db.seq.pickup !== undefined) delete db.seq.pickup;
      if (db.seq.commission === undefined) db.seq.commission = 0;
      if (!db.distributors) db.distributors = [];
      if (!db.commissionRecords) db.commissionRecords = [];
      // v0.5 爱心值：旧缓存补齐（不破坏已有订单/购物车数据）
      if (!db.loveAccounts) db.loveAccounts = [];
      if (!db.loveTransactions) db.loveTransactions = [];
      if (!db.loveExchanges) db.loveExchanges = [];
      if (!db.donations) db.donations = [];
      if (!db.durationOrders) db.durationOrders = [];
      if (!db.certificates) db.certificates = [];
      // 勋章（批次 G）：旧缓存补齐
      if (!db.medals) db.medals = [];
      if (db.seq.loveTx === undefined) db.seq.loveTx = 0;
      if (db.user) {
        if (db.user.inviteCode === undefined) db.user.inviteCode = '';
        if (db.user.inviterUserId === undefined) db.user.inviterUserId = 0;
      }
      // E 批次 内容与荣誉：旧缓存补齐（不破坏已有数据）
      if (!db.exposures) db.exposures = util.clone(D.EXPOSURES);
      if (!db.leads) db.leads = util.clone(D.LEADS);
      db.goods = db.goods || [];
      db.skus = db.skus || [];
      S.SHOP_GOODS.forEach(function (g) {
        if (!db.goods.filter(function (x) { return x.goodsId === g.goodsId; })[0]) {
          db.goods.push(util.clone(g));
          g.skus.forEach(function (sk) { db.skus.push(util.clone(sk)); });
        }
      });
      return db;
    }
  } catch (e) {}
  db = buildDb();
  save();
  return db;
}

function save() {
  try {
    wx.setStorageSync(DB_KEY, db);
  } catch (e) {}
}

function reset() {
  db = buildDb();
  save();
}

/* ------------------------------------------------------------------ *
 * 工具
 * ------------------------------------------------------------------ */

function ok(data) {
  return { code: 0, message: 'ok', data: data === undefined ? null : data, traceId: 'mock-' + Date.now() };
}

function fail(code, message) {
  return { code: code, message: message, data: null, traceId: 'mock-' + Date.now() };
}

function findGoods(goodsId) {
  return load().goods.filter(function (g) { return String(g.goodsId) === String(goodsId); })[0];
}

function findSku(skuId) {
  return load().skus.filter(function (s) { return String(s.skuId) === String(skuId); })[0];
}

function findOrder(orderNo) {
  return load().orders.filter(function (o) { return String(o.orderNo) === String(orderNo); })[0];
}

/**
 * 商品级售罄：全部 SKU 无货（与后端 rules.isSoldOut 同口径）
 * 只要有任一个规格还有货，就不算售罄 —— 前端据此区分「商品卖完了」和「这个规格缺货」
 */
function isSoldOut(g) {
  if (!g) return false;
  const d = load();
  const list = (d.skus || []).filter(function (s) { return String(s.goodsId) === String(g.goodsId); });
  if (!list.length) return Number(g.stock || 0) <= 0;
  return list.every(function (s) { return Number(s.stock) <= 0; });
}

/** 推广承诺：售罄即停分发，比例读结算配置（与后端 mp.goods.promotionOf 同构） */
function promotionOf(g) {
  const soldOut = isSoldOut(g);
  if (soldOut) {
    return {
      enabled: false,
      soldOut: true,
      reason: '该商品已售罄，已停止推广分发',
      promoterRateText: '',
      promoterRateConfigured: false,
    };
  }
  return {
    enabled: true,
    soldOut: false,
    reason: '',
    promoterRateText: SET.promoterRateText(),
    promoterRateConfigured: SET.isConfigured(),
  };
}

function paginate(list, pageNum, pageSize) {
  const pn = Math.max(1, parseInt(pageNum, 10) || 1);
  const ps = Math.min(config.request.maxPageSize, Math.max(1, parseInt(pageSize, 10) || config.request.pageSize));
  const start = (pn - 1) * ps;
  const slice = list.slice(start, start + ps);
  return {
    list: slice,
    total: list.length,
    pageNum: pn,
    pageSize: ps,
    hasMore: start + ps < list.length,
  };
}

/** 精简商品字段（列表用） */
function briefGoods(g) {
  return {
    goodsId: g.goodsId,
    // 卡片要能跳回「她的店」：用 farmerId，别用 farmerName 反查（同名会串）
    farmerId: Number(g.farmerId || 0),
    name: g.name,
    categoryKey: g.categoryKey,
    price: g.price,
    originPrice: g.originPrice,
    mainImage: g.mainImage,
    soldText: g.soldText,
    soldCount: g.soldCount,
    stock: g.stock,
    // 商品级售罄（SKU 全无货）：卡片据此显示「已售罄」并拦截快捷加购
    soldOut: isSoldOut(g),
    tag: g.isHandmade ? '助残手作' : '助残直供',
    isHandmade: g.isHandmade,
    farmerName: g.farmerName,
    farmerRegion: g.farmerRegion,
    status: g.status,
    // v0.4 社区电商：卡片快捷加购需要门店归属，结算页据此分流履约方式
    shopId: Number(g.shopId || 0),
    isCommunity: Number(g.shopId || 0) > 0,
    fulfillTypes: g.fulfillTypes || [],
    // 卡片快捷加购用：默认取第一个规格
    defaultSku: g.skus && g.skus.length
      ? { skuId: g.skus[0].skuId, spec: g.skus[0].specName, price: g.skus[0].price, stock: g.skus[0].stock }
      : null,
  };
}

/** 库存扣减 / 释放（传负数即释放） */
function changeStock(items, direction) {
  items.forEach(function (it) {
    const sku = findSku(it.skuId);
    if (!sku) return;
    const delta = direction * it.qty;
    sku.stock = Math.max(0, sku.stock - delta);
    const g = findGoods(it.goodsId);
    if (g) {
      g.stock = Math.max(0, g.stock - delta);
      // 商品内嵌的 skus 也要同步：详情页读的是 g.skus，不同步会出现「刚下单库存还没变」
      const inG = (g.skus || []).filter(function (x) { return String(x.skuId) === String(it.skuId); })[0];
      if (inG) inG.stock = sku.stock;
    }
  });
}

/** 定时扫描：超时取消 / 自动接单 / 售后退款 */
function sweep() {
  const d = load();
  const now = Date.now();
  let changed = false;
  d.orders.forEach(function (o) {
    if (o.status === 0 && now - o.createTime >= config.const.ORDER_TIMEOUT_MS) {
      o.status = 4;
      o.cancelTime = o.createTime + config.const.ORDER_TIMEOUT_MS;
      changeStock(o.items, -1); // 释放库存
      o._cancelReason = 'timeout';
      changed = true;
      return;
    }
    if (o.status === 1 && o.payTime && now - o.payTime >= AUTO_ACCEPT_AFTER_MS) {
      // 批次 4：支付后自动「接单即发货」（演示链路；真实链路由运营端填真实单号）
      o.deliverTime = now;
      o.shipTime = now;
      o.express = {
        company: '中通快递',
        no: 'ZT' + String(o.orderNo).slice(-8),
        traces: [{ time: util.formatTime(now, 'YYYY-MM-DD HH:mm'), text: '【已发货】包裹已交中通快递揽收' }],
      };
      o.status = 2;
      changed = true;
      return;
    }
    if (o.status === 5 && o.refund && o.refund.status === 1 && now - (o.refund.applyAt || now) >= AUTO_REFUND_APPROVE_AFTER_MS) {
      o.refund.status = 3;
      o.refund.finishTime = util.formatTime(now);
      o.status = 6;
      // v0.4 一级分销：退款 → 该单佣金置失效，避免「下单返佣再退款」套利
      DIST.invalidateByOrder(d, o.orderNo);
      // 客户 2026-10-26 拍板：退款要回收已发放的爱心值（未解冻的无流水，回收 0 笔）
      LOVE.revokeByOrder(d, o.orderNo);
      changed = true;
    }
  });
  if (sweepFarmerCert(d, now)) changed = true;
  if (DIST.sweepFreeze(d)) changed = true;
  // 佣金解冻（0→1）后按汇率折算爱心值；幂等键含订单号+角色，重复扫描不会重复入账
  if (LOVE.runDue(d, now)) changed = true;
  if (changed) save();
  return d;
}

/**
 * 农户认证自动过审（Mock 专用）
 * 真实链路由运营端 admin-web 完成一级审核；此处仅用于演示「提交 → 待审核 → 已认证」。
 * 通过时同步：① 按合规 C-1 删除证件材料；② 写入材料访问记录；③ 推送认证类站内信。
 */
function sweepFarmerCert(d, now) {
  const f = d.farmerSelf;
  if (!f || f.certStatus !== 0) return false;
  if (!f.submitTime || now - f.submitTime < AUTO_CERT_APPROVE_AFTER_MS) return false;

  f.certStatus = 1;
  f.certTime = now;
  f.rejectReason = '';
  // 合规：身份证/残疾证审核后删除；食品/生鲜资质作为类目凭证保留存档
  f.materialDeleted = true;
  const keep = function (m) { return m.type === 'farm_photo' || m.type === 'food_license'; };
  const kept = f.materials.filter(keep);
  const removed = f.materials.filter(function (m) { return !keep(m); });
  f.materials = kept;

  const auditorName = '农户审核员';
  removed.forEach(function (m, i) {
    d.seq.materialLog += 1;
    d.farmerMaterialLogs.unshift({
      logId: d.seq.materialLog,
      adminName: auditorName,
      action: '查看认证材料',
      materialType: m.type,
      materialName: materialTypeMeta(m.type).name + '.jpg',
      purpose: '助残农户认证一级审核',
      time: now - i * 60 * 1000,
    });
  });

  d.seq.message += 1;
  d.messages.unshift({
    msgId: d.seq.message,
    type: 'cert',
    title: '农户认证已通过',
    content: '「' + (f.name || '您的农场') + '」的助残农户认证已通过审核，证件材料已按合规要求删除。',
    time: util.formatTime(now),
    read: false,
  });
  return true;
}

/* ------------------------------------------------------------------ *
 * 路由
 * ------------------------------------------------------------------ */

const routes = {
  /* ---------------- 首页 ---------------- */
  'GET /api/mp/home/banner': function () {
    return ok(load().banners);
  },
  'GET /api/mp/home/nav': function () {
    return ok(
      config.CATEGORIES.map(function (c, i) {
        return { categoryKey: c.categoryKey, name: c.name, icon: c.icon, iconColor: c.iconColor, bg: c.bg, sort: i + 1 };
      }).concat([{ categoryKey: '', name: '更多', icon: 'cat-more', iconColor: 'ink3', bg: '#EFEBE0', sort: 8 }])
    );
  },
  'GET /api/mp/home/platform-stat': function () {
    return ok(load().platformStat);
  },
  'GET /api/mp/home/charity-zone': function () {
    return ok(load().charityZone);
  },
  'GET /api/mp/home/recommend': function (q) {
    const list = load().goods.filter(function (g) { return g.status === 1; }).map(briefGoods);
    return ok(paginate(list, q.pageNum, q.pageSize || 6));
  },
  /**
   * 故事流：只收「有在售商品」的农户，一条故事对应一个农户（与后端同口径）。
   * E 批次：每 3 张故事卡穿插 1 张启用中的曝光位（sort 小在前，剩余追加尾部），
   * 下发即计一次曝光（viewCount），点击走 POST /api/mp/exposure/click 单独上报。
   */
  'GET /api/mp/story/feed': function () {
    const d = load();
    const list = d.farmers
      .filter(function (f) { return f.certStatus === 1; })
      .map(function (f) {
        const goods = d.goods.filter(function (g) {
          return g.farmerId === f.farmerId && g.status === 1;
        });
        const prices = goods.map(function (g) { return g.price || 0; }).filter(function (p) { return p > 0; });
        const cover = goods[0] ? goods[0].mainImage : '';
        return {
          cardType: 'story',
          farmerId: f.farmerId,
          name: f.name,
          region: f.region || '',
          disabilityType: f.disabilityType || '',
          businessType: f.businessType || '',
          story: f.story || '',
          coverImage: cover,
          goodsCount: goods.length,
          minPriceFen: prices.length ? Math.min.apply(null, prices) : 0,
          // 视频通道与后端同口径：种子数据没有视频 → 空串 / 0，
          // 页面据此走图片分支（config.STORY_VIDEO.enabled 也默认关着）
          videoUrl: f.videoUrl || '',
          videoPoster: f.videoPoster || cover,
          videoDurationSec: Number(f.videoDurationSec) || 0,
          careTotal: _careStats(d, f.farmerId).careTotal,
        };
      })
      .filter(function (s) { return s.goodsCount > 0; });

    const now = Date.now();
    const cards = (d.exposures || [])
      .filter(function (e) {
        return e.enabled && (!e.startAt || e.startAt <= now) && (!e.endAt || e.endAt >= now);
      })
      .sort(function (a, b) { return a.sort - b.sort; });
    const FEED_INTERVAL = 3;
    const mixed = [];
    let ci = 0;
    list.forEach(function (item, idx) {
      mixed.push(item);
      while (ci < cards.length && idx + 1 === (ci + 1) * FEED_INTERVAL) {
        const c = cards[ci];
        mixed.push({
          cardType: 'exposure',
          exposureId: c.id,
          title: c.title,
          image: c.image,
          linkType: c.linkType,
          linkValue: c.linkValue,
        });
        c.viewCount = (Number(c.viewCount) || 0) + 1; // 下发即计一次曝光
        ci++;
      }
    });
    while (ci < cards.length) {
      const c = cards[ci];
      mixed.push({
        cardType: 'exposure',
        exposureId: c.id,
        title: c.title,
        image: c.image,
        linkType: c.linkType,
        linkValue: c.linkValue,
      });
      c.viewCount = (Number(c.viewCount) || 0) + 1;
      ci++;
    }
    save();
    return ok({ list: mixed, total: list.length });
  },

  /** 曝光卡点击上报（跳转前打点，供运营端看转化漏斗）；不存在的 id 也返回 ok，不拦跳转 */
  'POST /api/mp/exposure/click': function (q) {
    const d = load();
    const c = (d.exposures || []).filter(function (x) { return x.id === Number(q.id); })[0];
    if (c) {
      c.clickCount = (Number(c.clickCount) || 0) + 1;
      save();
    }
    return ok({ ok: true });
  },

  /**
   * 提交供货/入驻线索（招商表单）。校验与 server 同口径：
   * name 必填（40001）→ 手机号格式（40080）→ 同手机号 24h 限频（40079）。
   * 提交成功同时给运营端发一条站内通知（线索池跟进的入口）。
   */
  'POST /api/mp/lead/submit': function (q) {
    const d = load();
    const name = String(q.name || '').trim();
    const phone = String(q.phone || '').trim();
    if (!name) return fail(40001, '请填写姓名');
    if (!/^1\d{10}$/.test(phone)) return fail(40080, '请填写正确的手机号');
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    const dup = (d.leads || []).some(function (l) {
      return l.phone === phone && Number(l.createTimeMs || 0) > dayAgo;
    });
    if (dup) return fail(40079, '您已提交过，请等待平台联系（24 小时内勿重复提交）');
    const maxId = (d.leads || []).reduce(function (m, l) { return Math.max(m, Number(l.id) || 0); }, 0);
    const nowText = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm');
    const row = {
      id: maxId + 1,
      name: name,
      phone: phone,
      region: String(q.region || '').trim(),
      category: String(q.category || '').trim(),
      scale: String(q.scale || '').trim(),
      note: String(q.note || '').trim(),
      status: 0,
      followNote: '',
      followTime: '',
      followAdminName: '',
      fromUserId: (d.user && d.user.userId) || 0,
      createTimeMs: Date.now(),
      createTime: nowText,
      updateTime: nowText,
    };
    d.leads.push(row);
    save();
    // 运营端「新线索」通知由真实 server 的 pushAdminMessage 负责；
    // wx-app 的 mock 没有运营端消息中心（d.messages 是 C 端用户消息），不模拟
    return ok({ ok: true });
  },

  /* ---------------- 商品 ---------------- */
  'GET /api/mp/category/list': function () {
    return ok(load().categories.slice().sort(function (a, b) { return a.sort - b.sort; }));
  },
  'GET /api/mp/goods/list': function (q) {
    let list = load().goods.filter(function (g) { return g.status === 1; });
    if (q.farmerId) list = list.filter(function (g) { return String(g.farmerId) === String(q.farmerId); });
    if (q.categoryKey) list = list.filter(function (g) { return g.categoryKey === q.categoryKey; });
    if (q.keyword) {
      const kw = String(q.keyword).trim().toLowerCase();
      list = list.filter(function (g) { return g.name.toLowerCase().indexOf(kw) > -1; });
    }
    if (q.sort === 'sales') list = list.slice().sort(function (a, b) { return b.soldCount - a.soldCount; });
    else if (q.sort === 'price_asc') list = list.slice().sort(function (a, b) { return a.price - b.price; });
    else if (q.sort === 'price_desc') list = list.slice().sort(function (a, b) { return b.price - a.price; });
    else list = list.slice().sort(function (a, b) { return b.sort - a.sort; });
    return ok(paginate(list.map(briefGoods), q.pageNum, q.pageSize));
  },
  'GET /api/mp/goods/detail': function (q) {
    const g = findGoods(q.goodsId);
    if (!g) return fail(40401, '商品不存在或已删除');
    const farmer = load().farmers.filter(function (f) { return f.farmerId === g.farmerId; })[0] || {};
    return ok({
      goodsId: g.goodsId,
      name: g.name,
      price: g.price,
      originPrice: g.originPrice,
      soldText: g.soldText,
      images: g.images,
      tags: g.tags,
      services: g.services,
      stock: g.stock,
      status: g.status,
      desc: g.desc,
      categoryKey: g.categoryKey,
      // 商品级售罄 + 推广承诺（售罄即 enabled=false）
      soldOut: isSoldOut(g),
      promotion: promotionOf(g),
      skus: g.skus.map(function (s) {
        return { skuId: s.skuId, spec: s.specName, price: s.price, stock: s.stock };
      }),
      farmer: {
        farmerId: farmer.farmerId,
        name: farmer.name,
        region: farmer.regionFull,
        disabilityType: farmer.disabilityType,
        businessType: farmer.businessType,
        desc: '助残农户直供 · 收益直达农户',
        storyEntry: !!farmer.story,
      },
      // v0.4 社区电商：门店与履约能力（结算页据此分流）
      shopId: Number(g.shopId || 0),
      isCommunity: Number(g.shopId || 0) > 0,
      fulfillTypes: g.fulfillTypes || [],
      shop: (function () {
        const sh = findShop(load(), g.shopId);
        if (!sh) return null;
        return {
          shopId: sh.shopId,
          name: sh.name,
          address: sh.address || '',
          lng: sh.lng,
          lat: sh.lat,
          businessHours: sh.businessHours || '',
          avgPrepareMin: sh.avgPrepareMin || 15,
          deliveryEnabled: Number(sh.deliveryEnabled) === 1,
          deliveryFeeFen: sh.deliveryFeeFen || 0,
        };
      })(),
    });
  },

  /* ---------------- 商品批量（购物车刷新用） ---------------- */
  'GET /api/mp/goods/batch': function (q) {
    const ids = String(q.goodsIds || '').split(',').filter(Boolean);
    const map = {};
    ids.forEach(function (id) {
      const g = findGoods(id);
      if (!g) return;
      map[g.goodsId] = {
        goodsId: g.goodsId,
        name: g.name,
        mainImage: g.mainImage,
        stock: g.stock,
        status: g.status,
        // v0.4 社区电商：购物车刷新时保留门店归属
        shopId: Number(g.shopId || 0),
        fulfillTypes: g.fulfillTypes || [],
        skus: g.skus.map(function (s) {
          return { skuId: s.skuId, spec: s.specName, price: s.price, stock: s.stock };
        }),
      };
    });
    return ok(map);
  },

  /** 热搜词（搜索页空态） */
  'GET /api/mp/search/hot': function () {
    return ok(D.HOT_KEYWORDS || []);
  },

  /* ---------------- 助残专区 ---------------- */
  'GET /api/mp/farmer/list': function (q) {
    let list = load().farmers.filter(function (f) { return f.certStatus === 1; });
    if (q.disabilityType) list = list.filter(function (f) { return f.disabilityType === q.disabilityType; });
    const mapped = list.map(function (f) {
      return {
        farmerId: f.farmerId,
        name: f.name,
        region: f.regionFull,
        disabilityType: f.disabilityType,
        businessType: f.businessType,
        incomeTotal: f.incomeTotal,
        storyBrief: f.story.slice(0, 48) + '…',
      };
    });
    return ok(paginate(mapped, q.pageNum, q.pageSize || 20));
  },
  'GET /api/mp/farmer/detail': function (q) {
    const f = load().farmers.filter(function (x) { return String(x.farmerId) === String(q.farmerId); })[0];
    if (!f) return fail(40402, '农户不存在');
    const d = load();
    // 合规：仅返回脱敏字段
    const out = {
      farmerId: f.farmerId,
      name: f.name,
      region: f.regionFull,
      disabilityType: f.disabilityType,
      businessType: f.businessType,
      incomeTotal: f.incomeTotal,
      story: f.story,
      authNote: '本故事已取得农户本人书面授权后发布',
    };
    // 「谁支持了我」（二期 · 定向捐赠公示，脱敏）：店铺主页展示最近 10 位
    out.supporters = LOVE.farmerSupportersOf(d, f.farmerId, 10);
    return ok(out);
  },

  /* ---------------- 用户 ---------------- */
  'POST /api/mp/auth/login': function (q) {
    if (!q || !q.code) return fail(40001, '缺少 code');
    const d = load();
    d.user.isLogin = true;
    save();
    return ok({ token: 'mock_token_' + util.randInt(100000, 999999), userInfo: profilePayload() });
  },
  'GET /api/mp/user/profile': function () {
    return ok(profilePayload());
  },
  'POST /api/mp/user/profile': function (q) {
    const d = load();
    if (q.nickname) d.user.nickname = q.nickname;
    if (q.avatar) d.user.avatar = q.avatar;
    d.user.isLogin = true;
    save();
    return ok(profilePayload());
  },
  /* 离线演示不做真实落盘，用内联占位头像代替（与后端 /uploads 相对路径等价地位） */
  'POST /api/mp/user/avatar': function (q) {
    if (!q || !q.data) return fail(40008, '缺少图片内容');
    const d = load();
    d.user.avatar =
      'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMjAiIGhlaWdodD0iMTIwIj48cmVjdCB3aWR0aD0iMTIwIiBoZWlnaHQ9IjEyMCIgZmlsbD0iIzJFNkI0QSIvPjxjaXJjbGUgY3g9IjYwIiBjeT0iNDYiIHI9IjIwIiBmaWxsPSIjZmZmIi8+PHBhdGggZD0iTTIyIDEwOGM2LTIwIDIwLTMwIDM4LTMwczMyIDEwIDM4IDMweiIgZmlsbD0iI2ZmZiIvPjwvc3ZnPg==';
    d.user.isLogin = true;
    save();
    return ok(profilePayload());
  },

  /* ---------------- 订单 ---------------- */
  'GET /api/mp/order/list': function (q) {
    sweep();
    const status = q.status === '' || q.status === undefined || q.status === null ? null : parseInt(q.status, 10);
    let list = load().orders.slice();
    if (status !== null && !isNaN(status)) list = list.filter(function (o) { return o.status === status; });
    list.sort(function (a, b) { return b.createTime - a.createTime; });
    return ok(paginate(list.map(orderBrief), q.pageNum, q.pageSize || 5));
  },
  'GET /api/mp/order/detail': function (q) {
    sweep();
    const o = findOrder(q.orderNo);
    if (!o) return fail(40403, '订单不存在');
    return ok(orderDetail(o));
  },
  /**
   * 支付成功 · 助农凭证（与 server/src/routes/mp.trade.js 同口径）
   * Mock 只有一层比例，因此按整单实付折算；服务端按行算（L2/L3 各行比例可能不同），
   * 单层配置下两者结果一致。
   */
  'GET /api/mp/order/receipt': function (q) {
    sweep();
    const d = load();
    const o = findOrder(q.orderNo);
    if (!o) return fail(40403, '订单不存在');
    if (o.status === 0) return fail(40901, '订单还未支付');

    const baseFen = Math.max(0, Number(o.payAmount || 0) - Number(o.freightAmount || 0));
    const configured = SET.isConfigured();
    const loveRate = SET.loveRate();

    const firstGoodsId = (o.items && o.items[0] ? o.items[0].goodsId : 0);
    const g = (d.goods || []).filter(function (x) { return x.goodsId === firstGoodsId; })[0];
    const f = g ? (d.farmers || []).filter(function (x) { return x.farmerId === g.farmerId; })[0] : null;

    // 分享者佣金：与 DIST.createCommissionOnDone 同一套拆分（单级，上级取推荐奖励比）
    let selfFen = 0;
    let upFen = 0;
    const inviterUserId = Number(o.inviterUserId || 0);
    const poolBp = SET.poolRateBp();
    if (configured && poolBp && inviterUserId && inviterUserId !== Number(o.userId)) {
      const inviter = (d.distributors || []).filter(function (x) { return Number(x.userId) === inviterUserId; })[0];
      if (inviter && Number(inviter.status) === 1 && inviter.isLocked !== false) {
        const poolFen = Math.round(baseFen * poolBp / 10000);
        const upId = Number(inviter.inviterUserId || 0);
        const up = upId && upId !== inviterUserId
          ? (d.distributors || []).filter(function (x) { return Number(x.userId) === upId; })[0]
          : null;
        const hasUp = !!up && Number(up.status) === 1 && up.isLocked !== false;
        const upRate = Number(SET.cfg().referrerRateBp || 2000);
        upFen = hasUp ? Math.round(poolFen * upRate / 10000) : 0;
        selfFen = poolFen - upFen;
      }
    }
    const loveOf = function (fen) {
      if (!loveRate || !(fen > 0)) return null;
      return Math.round(fen * loveRate / 100);
    };
    const supplierBp = SET.supplierRateBp();

    return ok({
      orderNo: o.orderNo,
      status: o.status,
      payAmountFen: o.payAmount,
      freightFen: o.freightAmount || 0,
      deductFen: o.deductFen || 0,
      payTimeText: o.payTime ? util.formatTime(o.payTime, 'YYYY-MM-DD HH:mm') : '',
      farmer: f ? { farmerId: f.farmerId, name: f.name, region: f.regionFull || f.region || '' } : null,
      configured: configured,
      farmerIncomeFen: configured && supplierBp ? Math.round(baseFen * supplierBp / 10000) : null,
      promoterLove: configured ? loveOf(selfFen) : null,
      uplineLove: configured ? loveOf(upFen) : null,
      hasPromoter: selfFen > 0,
      loveRate: loveRate,
      settleDays: SET.settleDays(),
    });
  },
  /* ---------------- v0.4 M2 社区电商：门店 / LBS ---------------- */

  'GET /api/mp/home/nearby': function (q) {
    const d = load();
    const loc = G.resolveLocation(q.lng, q.lat);
    const radius = Number(q.radius || 20000);
    const sorted = G.sortByDistance(d.shops || [], loc.lng, loc.lat, radius);
    return ok({
      loc: { lng: loc.lng, lat: loc.lat, fallback: loc.fallback },
      nearCount: sorted.filter(function (s) { return s.tier === 1; }).length,
      midCount: sorted.filter(function (s) { return s.tier === 2; }).length,
      list: sorted.slice(0, 10),
    });
  },


  /**
   * 门店列表：支持 tier / shopType / keyword / radius 筛选。
   * 注意 tier 在页面/组件里是 0 基（0=1km内、1=1-2km），而 mock geo 是 1 基，
   * 这里统一转换，避免「1km 内」被渲染成「1-2km」。
   */
  'GET /api/mp/shop/list': function (q) {
    const d = load();
    const loc = G.resolveLocation(q.lng, q.lat);
    const radius = Math.min(Math.max(parseInt(q.radius, 10) || 2000, 100), 50000);
    let shops = (d.shops || []).filter(function (s) {
      return s.status === 1 && Number(s.lng) !== 0 && Number(s.lat) !== 0;
    });
    if (q.shopType) {
      const t = parseInt(q.shopType, 10);
      shops = shops.filter(function (s) { return Number(s.shopType) === t; });
    }
    if (q.keyword) {
      const kw = String(q.keyword).trim();
      shops = shops.filter(function (s) {
        return (s.name || '').indexOf(kw) > -1 ||
          (s.address || '').indexOf(kw) > -1 ||
          (s.district || '').indexOf(kw) > -1;
      });
    }
    const sorted = G.sortByDistance(shops, loc.lng, loc.lat, radius);
    const tiers = {
      near: sorted.filter(function (s) { return s.tier === 1; }).length,
      mid: sorted.filter(function (s) { return s.tier === 2; }).length,
    };
    let list = sorted;
    if (q.tier !== undefined && q.tier !== '') {
      const want = parseInt(q.tier, 10);
      list = list.filter(function (s) { return s.tier - 1 === want; });
    }
    return ok({
      location: { lng: loc.lng, lat: loc.lat, fallback: loc.fallback },
      tiers: tiers,
      total: sorted.length,
      list: list.map(function (s) {
        const v = shopView(s, loc);
        const tier = Math.max(0, Number(v.tier) - 1);
        return Object.assign({}, v, {
          shopTypeLabel: v.shopTypeName,
          freeDeliveryFen: s.freeDeliveryFen === undefined ? 4900 : s.freeDeliveryFen,
          tier: tier,
          tierLabel: G.TIER_LABEL[v.tier],
        });
      }),
    });
  },

  'GET /api/mp/shop/detail': function (q) {
    const d = load();
    const shop = findShop(d, q.shopId);
    if (!shop) return fail(40405, '门店不存在或已关闭');
    const loc = G.resolveLocation(q.lng, q.lat);
    const view = shopView(shop, loc);
    const goods = (d.goods || []).filter(function (g) {
      return Number(g.shopId || 0) === shop.shopId && g.status === 1;
    });
    return ok(Object.assign({}, view, { goods: goods }));
  },

  'GET /api/mp/goods/nearby': function (q) {
    const d = load();
    const loc = G.resolveLocation(q.lng, q.lat);
    const radius = Number(q.radius || 20000);
    const list = (d.goods || []).filter(function (g) {
      return g.status === 1 && Number(g.shopId || 0) > 0;
    });
    const sorted = G.sortByDistance(list, loc.lng, loc.lat, radius);
    return ok(paginate(sorted, q.pageNum, q.pageSize));
  },

  'POST /api/mp/location/report': function (q) {
    const d = load();
    const loc = G.resolveLocation(q.lng, q.lat);
    d.lastLocation = { lng: loc.lng, lat: loc.lat, time: Date.now() };
    save();
    return ok({
      loc: { lng: loc.lng, lat: loc.lat, fallback: loc.fallback },
      lbs: { nearM: config.const.LBS_NEAR_M, midM: config.const.LBS_MID_M, radiusM: config.const.LBS_RADIUS_M },
      shopCount: (d.shops || []).length,
    });
  },

  /* ---------------- v0.4 M3 履约（批次 4：全国快递） ---------------- */

  'GET /api/mp/fulfill/options': function (q) {
    const d = load();
    const shopId = Number(q.shopId || 0);
    if (!shopId) return fail(40008, '请先选择店铺');
    const shop = findShop(d, shopId);
    if (!shop) return fail(40011, '店铺不存在，请重新选择');
    if (Number(shop.status) !== 1) return fail(40011, '该店铺暂停营业，请选择其他店铺');

    // 批次 4：唯一方式 = 全国快递，不再接收/返回定位与距离
    const addr = d.addresses.filter(function (a) {
      return String(a.addressId) === String(q.addressId);
    })[0];
    const province = String((addr && addr.region) || '').trim().split(/\s+/)[0];
    const options = fulfillOptions(shop, Number(q.goodsAmountFen || 0), province);

    return ok({
      shopId: shop.shopId,
      shopName: shop.name,
      options: options,
      recommendType: (options.filter(function (o) { return o.available; })[0] || {}).type || 0,
      address: addr ? addr.detail || '' : '',
    });
  },

  'GET /api/mp/order/count': function () {
    sweep();
    const d = load();
    function c(s) { return d.orders.filter(function (o) { return o.status === s; }).length; }
    return ok({ pay: c(0), ship: c(1), receive: c(2), done: c(3), refund: c(6), total: d.orders.length });
  },
  /**
   * 下单前金额试算（只算货款侧，运费另由 fulfill/options 给）
   * 确认页据此展示「自购抵扣 -¥X」，避免前端用单一比例瞎估（L2/L3 各行比例不同）
   */
  'POST /api/mp/order/quote': function (q) {
    const d = load();
    if (!q.items || !q.items.length) return fail(40002, '请先选择商品');
    const items = [];
    for (let i = 0; i < q.items.length; i++) {
      const it = q.items[i];
      const g = findGoods(it.goodsId);
      const sku = findSku(it.skuId);
      if (!g || !sku || g.status !== 1) return fail(40004, '商品已下架，请重新选择');
      const qty = Math.max(1, Math.min(config.const.MAX_CART_QTY, parseInt(it.qty, 10) || 1));
      if (sku.stock < qty) return fail(40005, '「' + g.name + '」库存不足');
      // 价格只认库里的，不信前端传的 price
      items.push({ goodsId: g.goodsId, skuId: sku.skuId, price: sku.price, qty: qty });
    }
    const totalAmount = items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
    const plan = DIST.selfBuyQuote(d, {
      items: items,
      userId: (d.user && d.user.userId) || 1,
      inviterUserId: (d.user && d.user.inviterUserId) || 0,
    });
    return ok({
      totalAmount: totalAmount,
      selfBuy: plan.selfBuy,
      deductFen: plan.deductFen,
      deductLines: plan.deductLines,
      payAmountAfterDeduct: Math.max(0, totalAmount - plan.deductFen),
      items: items,
    });
  },

  'POST /api/mp/order/create': function (q) {
    const d = load();
    if (!q.items || !q.items.length) return fail(40002, '请先勾选商品');

    // 批次 4：履约只剩全国快递（fulfillType=2）；自提已下线
    const fulfillType = parseInt(q.fulfillType, 10) || 0;
    if (fulfillType !== 2) return fail(40008, fulfillType === 1 ? '自提已下线，请选择快递配送' : '请选择快递配送');

    // 快递必须要收货地址（与 server/src/routes/mp.trade.js 同口径：不传 addressId 回落地址簿第一条）
    const addr = d.addresses.filter(function (a) { return String(a.addressId) === String(q.addressId); })[0]
      || d.addresses[0]
      || null;
    if (!addr) return fail(40003, '快递配送需要收货地址，请先添加');

    const items = [];
    for (let i = 0; i < q.items.length; i++) {
      const it = q.items[i];
      const g = findGoods(it.goodsId);
      const sku = findSku(it.skuId);
      if (!g || !sku || g.status !== 1) return fail(40004, '商品已下架，请重新选择');
      const qty = Math.max(1, Math.min(config.const.MAX_CART_QTY, parseInt(it.qty, 10) || 1));
      if (sku.stock < qty) return fail(40005, '「' + g.name + '」库存不足');
      items.push({
        goodsId: g.goodsId,
        skuId: sku.skuId,
        goodsName: g.name,
        spec: sku.specName,
        image: g.mainImage,
        price: sku.price,
        qty: qty,
        farmerId: g.farmerId,
        farmerName: g.farmerName,
        // 农户到手 = 供货方科目比例 × 行金额（不再写死 0.75）
        farmerIncome: Math.round(sku.price * qty * SET.supplierRateBp() / 10000),
      });
    }

    const totalAmount = items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);

    // 批次 4 履约校验：只认快递；距离/坐标校验已删，q.lng/lat 不再参与任何判断
    const fctx = checkFulfill(d, q, totalAmount, items);
    if (fctx && fctx.code) return fctx;
    const freightAmount = fctx.deliveryFee;

    // 自购抵扣：买家已是推广员且本单无上级 → 实付 = 原价 − 佣金池全额（只抵货款）
    const selfPlan = DIST.selfBuyQuote(d, {
      items: items,
      userId: (d.user && d.user.userId) || 1,
      inviterUserId: (d.user && d.user.inviterUserId) || 0,
    });
    const deductFen = selfPlan.deductFen;

    const orderNo = util.genOrderNo();
    const order = {
      orderNo: orderNo,
      // 取当前登录用户，而不是写死 1（分销佣金要按真实下单人归集）
      userId: (d.user && d.user.userId) || 1,
      status: 0,
      createTime: Date.now(),
      payTime: null,
      shipTime: null,
      receiveTime: null,
      finishTime: null,
      cancelTime: null,
      totalAmount: totalAmount,
      freightAmount: freightAmount,
      // 自购抵扣额（0 = 非自购或佣金池未配置）
      deductFen: deductFen,
      selfBuy: selfPlan.selfBuy,
      payAmount: Math.max(0, totalAmount - deductFen) + freightAmount,
      remark: q.remark || '',
      receiverName: addr ? addr.name : '',
      receiverPhone: addr ? addr.phone : '',
      receiverAddress: addr ? addr.region + ' ' + addr.detail : '',
      express: null,
      refund: null,
      items: items,
      // 批次 4 快递履约字段
      shopId: Number(q.shopId),
      fulfillType: fulfillType,
      deliverTime: null,
      deliveryFee: freightAmount,
      parentOrderNo: '',
      inviterUserId: d.user && d.user.inviterUserId ? d.user.inviterUserId : 0,
    };
    d.orders.unshift(order);
    changeStock(items, 1); // 占用库存
    save();
    return ok({
      orderNo: orderNo,
      payAmount: order.payAmount,
      freightAmount: freightAmount,
      // 自购抵扣：前端支付结果面板可展示「已抵 ¥X」
      deductFen: deductFen,
      selfBuy: selfPlan.selfBuy,
      fulfillType: fulfillType,
      shopId: order.shopId,
    });
  },
  'POST /api/mp/order/pay': function (q) {
    sweep();
    const d = load();
    const o = findOrder(q.orderNo);
    if (!o) return fail(40403, '订单不存在');
    if (o.status !== 0) return fail(40006, '订单状态已变更，请刷新后重试');
    o.status = 1;
    o.payTime = Date.now();
    // 支付成功即自动成为爱心推广员（与后端一致，幂等）——这也是复购自购抵扣的前提
    DIST.ensureDistributor(d);
    save();
    return ok({ orderNo: o.orderNo, status: o.status, payAmount: o.payAmount, deductFen: o.deductFen || 0 });
  },
  /**
   * 跨店拆单：按 shopId 分组后逐组复用单店 create 的校验 / 运费 / 库存逻辑。
   * 与 server/src/routes/mp.trade.js 的 batch-create 同口径；任一组失败即整批返回错误。
   */
  'POST /api/mp/order/batch-create': function (q) {
    const groups = Array.isArray(q.groups) ? q.groups : [];
    if (!groups.length) return fail(40002, '请选择要结算的商品');
    const orders = [];
    for (let i = 0; i < groups.length; i++) {
      const one = Object.assign({}, q, groups[i], {
        idempotentKey: String(q.idempotentKey || 'batch') + '-' + i,
      });
      const r = routes['POST /api/mp/order/create'](one);
      if (!r || r.code !== 0) return r;
      orders.push(r.data);
    }
    return ok({
      orders: orders,
      totalPayAmount: orders.reduce(function (s, o) { return s + Number(o.payAmount || 0); }, 0),
    });
  },

  /** 拆单后批量支付：按订单号逐笔复用单店 pay，任一笔失败即返回该错误 */
  'POST /api/mp/order/batch-pay': function (q) {
    const nos = Array.isArray(q.orderNos) ? q.orderNos : [];
    if (!nos.length) return fail(40002, '请选择要支付的订单');
    const orders = [];
    for (let i = 0; i < nos.length; i++) {
      const r = routes['POST /api/mp/order/pay']({ orderNo: nos[i] });
      if (!r || r.code !== 0) return r;
      orders.push(r.data);
    }
    return ok({ orders: orders, paid: orders.length });
  },

  'POST /api/mp/order/cancel': function (q) {
    sweep();
    const o = findOrder(q.orderNo);
    if (!o) return fail(40403, '订单不存在');
    if (o.status !== 0) return fail(40006, '仅待付款订单可取消');
    o.status = 4;
    o.cancelTime = Date.now();
    changeStock(o.items, -1); // 释放库存
    save();
    return ok({ orderNo: o.orderNo, status: o.status });
  },
  'POST /api/mp/order/confirm': function (q) {
    sweep();
    const o = findOrder(q.orderNo);
    if (!o) return fail(40403, '订单不存在');
    if (o.status !== 2) return fail(40006, '仅待收货订单可确认收货');
    o.status = 3;
    o.receiveTime = Date.now();
    o.finishTime = Date.now();
    // v0.4 一级分销：订单完成 → 计提佣金（冻结 7 天）；自购不计佣
    DIST.createCommissionOnDone(load(), o);
    // 勋章（批次 G）：首单点亮「初遇暖阳」+ 残友首单「开门迎客」
    MEDAL.onOrderDone(load(), o);
    save();
    return ok({ orderNo: o.orderNo, status: o.status });
  },
  'POST /api/mp/order/refund': function (q) {
    sweep();
    const o = findOrder(q.orderNo);
    if (!o) return fail(40403, '订单不存在');
    if (o.status !== 3) return fail(40006, '仅已完成订单可申请售后');
    if (!q.reason) return fail(40007, '请选择退款原因');
    o.refund = {
      refundNo: 'RF' + util.genOrderNo(),
      reason: q.reason,
      desc: q.desc || '',
      images: q.images || [],
      amount: o.payAmount, // 仅退款，本期全额（Q15）
      status: 1, // 1 待审核 / 3 已退款
      applyTime: util.formatTime(Date.now()),
      applyAt: Date.now(),
    };
    o.status = 5;
    save();
    return ok({ orderNo: o.orderNo, status: o.status, refundNo: o.refund.refundNo });
  },

  /* ---------------- v0.4 M4 一级分销（只记账） ---------------- */
  /**
   * 我的小摊：与后端 server/src/routes/mp.distribute.js 的 /distribute/me 同构
   * 全页只谈爱心值，金额（分）不出现在 C 端响应里；比例未配置时 love = null。
   */
  'GET /api/mp/distribute/me': function () {
    sweep();
    const d = load();
    const self = DIST.ensureDistributor(d);
    const summary = DIST.summaryOf(d, self.userId);
    const invites = d.distributors.filter(function (x) {
      return x.inviterUserId === self.userId && x.status === 1;
    });
    const now = Date.now();

    const love = LOVE.summaryOf(d, self.userId);
    const pending = LOVE.pendingOf(d, self.userId);

    let inviter = null;
    if (self.inviterUserId) {
      const row = d.distributors.filter(function (x) { return x.userId === self.inviterUserId; })[0];
      if (row) {
        inviter = {
          nickname: '爱心用户 ' + String(row.userId).slice(-4),
          bindTimeText: self.bindTime ? util.formatTime(self.bindTime, 'YYYY-MM-DD HH:mm') : '',
        };
      }
    }

    // 三个数①：本月我带来的有效订单（已支付且未取消/未退款）
    const monthKey = util.formatTime(now, 'YYYY-MM');
    const DONE_STATUS = [1, 2, 3, 5];
    const monthOrderCount = (d.orders || []).filter(function (o) {
      return Number(o.inviterUserId) === Number(self.userId) &&
        DONE_STATUS.indexOf(Number(o.status)) > -1 &&
        util.formatTime(o.createTime, 'YYYY-MM') === monthKey;
    }).length;

    // 三个数②：待入账（冻结中 + 到点未跑批）
    let nextFreezeText = '';
    if (pending.nextFreezeAt) {
      const days = Math.max(0, Math.ceil((pending.nextFreezeAt - now) / 86400000));
      nextFreezeText = days > 0 ? days + ' 天后到账' : '即将到账';
    }

    // 收益构成（近 30 天已入账）：按流水来源分组
    const since = util.formatTime(now - 30 * 86400000, 'YYYY-MM-DD HH:mm:ss');
    const recent = (d.loveTransactions || []).filter(function (t) {
      return Number(t.userId) === Number(self.userId) &&
        t.direction === LOVE.DIRECTION.IN &&
        String(t.createTime) >= since;
    });
    const bucket = function (type) {
      const rows = recent.filter(function (t) { return t.type === type; });
      const refs = {};
      rows.forEach(function (t) { refs[t.refNo || ('id' + t.id)] = true; });
      return {
        love: rows.reduce(function (s, t) { return s + Number(t.amount || 0); }, 0),
        count: Object.keys(refs).length,
      };
    };
    const selfB = bucket('commission');
    const refB = bucket('referral');
    const dedB = bucket('self_deduct');

    const D = config.const.DIST;
    const rateText = SET.promoterRateText();
    save();

    return ok({
      inviteCode: self.inviteCode,
      inviter: inviter,
      bound: !!self.inviterUserId,
      inviteCount: invites.length,

      love: {
        balance: love.balance,
        giftBalance: love.giftBalance,
        exchangeableBalance: love.exchangeableBalance,
        monthIn: love.monthIn,
        totalIn: love.totalIn,
        totalOut: love.totalOut,
        loveRate: love.loveRate,
        yuanText: love.loveRate > 0 ? (love.exchangeableBalance / love.loveRate).toFixed(2) : '0.00',
        exchangeEnabled: love.exchangeEnabled,
        records: love.records,
      },

      stall: {
        monthOrderCount: monthOrderCount,
        inviteeCount: invites.length,
        pendingLove: pending.total,
        pendingCount: pending.count,
        nextFreezeText: nextFreezeText,
      },

      earn30: {
        days: 30,
        selfLove: selfB.love,
        selfCount: selfB.count,
        referralLove: refB.love,
        referralCount: refB.count,
        selfDeductLove: dedB.love,
        selfDeductCount: dedB.count,
        total: selfB.love + refB.love + dedB.love,
      },

      shareGoods: DIST.shareGoodsOf(d, self, 4),

      summary: summary,
      rules: {
        // 比例来自结算配置层（运营端填写）；未配置时「未配置」，不兜默认值
        rateText: rateText,
        rateConfigured: SET.isConfigured(),
        level: D.LEVEL,
        freezeDays: SET.settleDays() || D.FREEZE_DAYS,
        loveRate: SET.loveRate(),
        baseText: '商品实付金额（不含运费）',
        note: '推荐关系只有一层：你直接推荐的人成交，回馈归你；他们再推荐的人，与你无关。',
      },
    });
  },

  /** 选品货架：分页 + 筛选（商品上千件时的全量入口，精选位只有 4 件） */
  'GET /api/mp/distribute/share-goods': function (q) {
    sweep();
    const d = load();
    const self = DIST.ensureDistributor(d);
    return ok(DIST.shareGoodsPage(d, self, q));
  },

  'GET /api/mp/distribute/invites': function () {
    sweep();
    const d = load();
    const self = DIST.ensureDistributor(d);
    const list = d.distributors.filter(function (x) { return x.inviterUserId === self.userId; });
    const rows = list.map(function (x) {
      const comms = d.commissionRecords.filter(function (c) {
        return c.fromUserId === x.userId && c.toUserId === self.userId;
      });
      const valid = comms.filter(function (c) { return c.status !== 3; });
      const amountFen = valid.reduce(function (s, c) { return s + c.amountFen; }, 0);
      const amountLove = valid.reduce(function (s, c) {
        return s + LOVE.loveOfFen(c.amountFen, LOVE.loveRateOf(d, c.orderNo));
      }, 0);
      return {
        userId: x.userId,
        nickname: '爱心用户 ' + String(x.userId).slice(-4),
        bindTimeText: x.bindTime ? util.formatTime(x.bindTime, 'YYYY-MM-DD HH:mm') : '',
        orderCount: comms.length,
        amountFen: amountFen,
        amountText: (amountFen / 100).toFixed(2),
        // C 端只展示爱心值，金额留给内部对账
        amountLove: amountLove,
        statusText: Number(x.status) === 1 ? '正常' : '已停用',
      };
    });
    save();
    return ok({ list: rows, total: rows.length });
  },

  'GET /api/mp/distribute/records': function (q) {
    sweep();
    const d = load();
    const self = DIST.ensureDistributor(d);
    let list = d.commissionRecords.filter(function (c) { return c.toUserId === self.userId; });
    if (q.status !== undefined && q.status !== '' && q.status !== 'all') {
      list = list.filter(function (c) { return c.status === Number(q.status); });
    }
    list.sort(function (a, b) { return b.id - a.id; });
    const page = paginate(list, q.pageNum, Number(q.pageSize) || 10);
    page.list = page.list.map(function (c) { return DIST.commissionViewMp(d, c); });
    page.summary = DIST.summaryOf(d, self.userId);
    save();
    return ok(page);
  },

  /* ---------------- 海报小程序码 ---------------- */
  /**
   * 演示环境不持有微信 AppSecret（真机才配），因此恒定 configured=false：
   * 海报改画「推荐码 + 微信搜索」。这条分支是必须被走到的 ——
   * 否则线上第一次没配 Secret 时会渲染出一个扫不出东西的方框。
   */
  'GET /api/mp/poster/wxacode': function (q) {
    const d = load();
    const self = DIST.ensureDistributor(d);
    save();
    const page = String(q.page || 'pages/home/index');
    return ok({
      configured: false,
      scene: self.inviteCode,
      page: page,
      mimeType: 'image/png',
      imageBase64: '',
      reason: '演示环境未配置微信 AppSecret',
      tip: '朋友在微信里搜「乡善集」小程序，填推荐码 ' + self.inviteCode + ' 也能找到你',
    });
  },

  'POST /api/mp/distribute/bind': function (q) {
    const d = load();
    if (config.const.DIST.LEVEL !== 1) return fail(40023, '当前仅支持一级分销');
    const err = DIST.bindInvite(d, q.inviteCode);
    if (err) return fail(40022, err);
    const self = DIST.ensureDistributor(d);
    save();
    return ok({
      userId: self.userId,
      inviterUserId: self.inviterUserId,
      me: self,
      summary: DIST.summaryOf(d, self.userId),
    });
  },

  /* ---------------- 分账展示参数（免登录） ---------------- */
  /**
   * 与后端 GET /api/mp/settlement/params 同构：只下发展示必需字段。
   * 内部口径（供货方/平台科目、佣金池内部分配、技术服务费、税金、T+N）一律不下发。
   */
  'GET /api/mp/settlement/params': function () {
    return ok(SET.paramsView());
  },

  /* ---------------- 爱心值 ---------------- */
  'GET /api/mp/love/summary': function () {
    sweep();
    const d = load();
    const userId = (d.user || {}).userId || 1;
    LOVE.seed(d, userId);
    const summary = LOVE.summaryOf(d, userId);
    save();
    return ok(summary);
  },

  'GET /api/mp/love/records': function (q) {
    sweep();
    const d = load();
    const userId = (d.user || {}).userId || 1;
    LOVE.seed(d, userId);
    const page = LOVE.myRecords(d, userId, q || {});
    page.summary = LOVE.summaryOf(d, userId);
    save();
    return ok(page);
  },

  /**
   * 提交兑换申请（换零钱）
   *
   * 失败以 fail(code, message) 返回，不抛异常：handle() 会把异常包成
   * 50000「Mock 内部错误」，那样用户就看不到「余额不足 / 须为整数元」这类提示了。
   */
  'POST /api/mp/love/exchange': function (q) {
    sweep();
    const d = load();
    const userId = (d.user || {}).userId || 1;
    LOVE.seed(d, userId);
    const r = LOVE.exchangeApply(d, userId, q || {});
    save();
    if (!r.ok) return fail(r.code, r.message);
    const data = r.data;
    // 兑换后余额变了：随结果带回最新账户，页面不必再刷一次
    data.summary = LOVE.summaryOf(d, userId);
    return ok(data);
  },

  'GET /api/mp/love/exchanges': function (q) {
    sweep();
    const d = load();
    const userId = (d.user || {}).userId || 1;
    LOVE.seed(d, userId);
    const page = LOVE.myExchanges(d, userId, q || {});
    save();
    return ok(page);
  },

  /**
   * 爱心捐赠（F 批次）。失败以 fail(code, message) 返回（40083/40084/40072），
   * 不抛异常——同 exchange 路由的原因：业务提示不能被 50000 吞掉。
   * 捐赠不可撤回，前端提交前须二次确认。
   */
  'POST /api/mp/love/donate': function (q) {
    sweep();
    const d = load();
    const userId = (d.user || {}).userId || 1;
    LOVE.seed(d, userId);
    const r = LOVE.donateApply(d, userId, q || {});
    save();
    if (!r.ok) return fail(r.code, r.message);
    const data = r.data;
    // 捐赠后余额变了：随结果带回最新账户，页面不必再刷一次
    data.summary = LOVE.summaryOf(d, userId);
    return ok(data);
  },

  'GET /api/mp/love/donations': function (q) {
    sweep();
    const d = load();
    const userId = (d.user || {}).userId || 1;
    LOVE.seed(d, userId);
    const page = LOVE.myDonations(d, userId, q || {});
    save();
    return ok(page);
  },

  /**
   * 申请兑换公益时长（F 批次）。失败以 fail(code, message) 返回（40085/40086/40072）。
   * 申请只挂单不扣钱，人工审核通过时才扣（审核动作在运营端，Mock 不模拟）。
   */
  'POST /api/mp/love/duration/apply': function (q) {
    sweep();
    const d = load();
    const userId = (d.user || {}).userId || 1;
    LOVE.seed(d, userId);
    const r = LOVE.durationApply(d, userId, q || {});
    save();
    if (!r.ok) return fail(r.code, r.message);
    return ok(r.data);
  },

  'GET /api/mp/love/durations': function (q) {
    sweep();
    const d = load();
    const userId = (d.user || {}).userId || 1;
    LOVE.seed(d, userId);
    const page = LOVE.myDurations(d, userId, q || {});
    save();
    return ok(page);
  },

  /* ---------------- 关爱他一下（完整版） ---------------- */

  'GET /api/mp/care/summary': function (q) {
    sweep();
    const d = load();
    const userId = (d.user || {}).userId || 1;
    save();
    return ok(careSummaryOf(d, Number((q && q.farmerId) || 0), userId));
  },

  'POST /api/mp/care': function (q) {
    sweep();
    const d = load();
    const userId = (d.user || {}).userId || 1;
    const out = careSubmit(d, userId, Number((q && q.farmerId) || 0));
    save();
    return ok(out);
  },

  /**
   * 谁关爱了他（完整列表）：与 server/src/routes/mp.care.js 同口径 ——
   * 昵称脱敏、按人合并（重复关爱只留最近一次）、时间倒序、被关爱者关掉开关时只回人数。
   */
  'GET /api/mp/care/carers': function (q) {
    const d = load();
    const userId = (d.user || {}).userId || 1;
    const farmerId = Number((q && q.farmerId) || 0);
    if (!farmerId) return ok({ farmerId: 0, list: [], total: 0, hidden: false });
    const total = _careStats(d, farmerId).careTotal;
    const hidden = _careListHidden(d, farmerId);
    const limit = Number((q && q.limit) || 5);
    return ok({
      farmerId: farmerId,
      list: hidden ? [] : careCarersOf(d, farmerId, limit, userId),
      total: total,
      hidden: hidden,
    });
  },

  /** 关爱隐私开关（农户端）：只影响头像，不影响「已有 N 人关爱」这个数字 */
  'POST /api/mp/farmer/care-visible': function (q) {
    const d = load();
    const f = d.farmerSelf || {};
    if (!f.farmerId) return ok({ ok: false, reason: 'no_farmer' });
    const visible = !(q && (q.visible === false || q.visible === 'false' || Number(q.visible) === 0));
    f.careListVisible = visible;
    (d.farmers || []).forEach(function (x) {
      if (Number(x.farmerId) === Number(f.farmerId)) x.careListVisible = visible;
    });
    save();
    return ok({ ok: true, farmerId: f.farmerId, careListVisible: visible });
  },

  /** 我的捐赠证书（2026-11-02 收口）：只列捐赠证书，金额/位次联查捐赠单 */
  'GET /api/mp/cert/list': function (q) {
    const d = load();
    const userId = (d.user || {}).userId || 1;
    const page = LOVE.myCertificates(d, userId, q || {});
    save();
    return ok(page);
  },

  /* ---------------- 勋章（批次 G） ---------------- */

  'GET /api/mp/medal/list': function (q) {
    const d = load();
    const userId = (d.user || {}).userId || 1;
    const farmerId = Number((q && q.farmerId) || 0) ||
      (d.farmerSelf ? Number(d.farmerSelf.farmerId) : 0);
    const out = MEDAL.listOf(d, userId, farmerId);
    save();
    return ok(out);
  },

  /* ---------------- 地址 ---------------- */
  'GET /api/mp/address/list': function () {
    const list = load().addresses.slice().sort(function (a, b) { return b.isDefault - a.isDefault; });
    return ok(list);
  },
  'POST /api/mp/address/save': function (q) {
    const d = load();
    if (!q.name || !q.phone || !q.detail) return fail(40008, '请完整填写收货信息');
    if (q.addressId) {
      const idx = d.addresses.findIndex(function (a) { return String(a.addressId) === String(q.addressId); });
      if (idx > -1) d.addresses[idx] = Object.assign({}, d.addresses[idx], q);
    } else {
      d.seq.address += 1;
      const addr = Object.assign({ addressId: d.seq.address, isDefault: d.addresses.length ? 0 : 1 }, q);
      d.addresses.push(addr);
      q.addressId = addr.addressId;
    }
    if (q.isDefault) d.addresses.forEach(function (a) { a.isDefault = String(a.addressId) === String(q.addressId) ? 1 : 0; });
    save();
    return ok({ addressId: q.addressId });
  },
  'POST /api/mp/address/delete': function (q) {
    const d = load();
    d.addresses = d.addresses.filter(function (a) { return String(a.addressId) !== String(q.addressId); });
    if (d.addresses.length && !d.addresses.some(function (a) { return a.isDefault; })) d.addresses[0].isDefault = 1;
    save();
    return ok({ ok: true });
  },
  'POST /api/mp/address/setDefault': function (q) {
    const d = load();
    d.addresses.forEach(function (a) { a.isDefault = String(a.addressId) === String(q.addressId) ? 1 : 0; });
    save();
    return ok({ ok: true });
  },

  /* ---------------- 消息中心 ---------------- */
  'GET /api/mp/message/list': function (q) {
    const d = load();
    let list = d.messages.slice();
    if (q.type) list = list.filter(function (m) { return m.type === q.type; });
    const unread = d.messages.filter(function (m) { return !m.read; }).length;
    return ok({ list: list, unread: unread });
  },
  'POST /api/mp/message/read': function (q) {
    const d = load();
    if (q.msgId) {
      d.messages.forEach(function (m) { if (String(m.msgId) === String(q.msgId)) m.read = true; });
    } else {
      d.messages.forEach(function (m) { m.read = true; });
    }
    save();
    return ok({ ok: true });
  },

  /* ---------------- 农户侧（M8） ---------------- */
  'POST /api/mp/farmer/enroll': function (q) {
    const d = load();
    const code = String((q || {}).code || '').trim();
    if (!/^\d{6}$/.test(code)) return fail(40030, '请输入 6 位入驻码');
    const f = d.farmers.filter(function (x) { return x.enrollCode === code; })[0];
    if (!f) return fail(40402, '入驻码不存在，请核对后再输');
    const uid = (d.user || {}).userId || 1;
    if (Number(f.userId || 0) && Number(f.userId) !== uid) return fail(40031, '该店铺已被认领');
    f.userId = uid;
    f.contactName = f.contactName || (d.user || {}).nickname || '';
    save();
    return ok({ farmerId: f.farmerId, name: f.name, certStatus: f.certStatus });
  },
  'GET /api/mp/farmer/center': function () {
    sweep();
    const d = load();
    return ok(farmerCenterPayload(d));
  },
  'GET /api/mp/farmer/cert': function () {
    sweep();
    const d = load();
    return ok(farmerCertPayload(d));
  },
  'POST /api/mp/farmer/cert/submit': function (q) {
    const d = load();
    const f = d.farmerSelf;

    if (!q.name || !String(q.name).trim()) return fail(40030, '请填写农户 / 农场名称');
    if (!q.contactName || !String(q.contactName).trim()) return fail(40030, '请填写联系人姓名');
    if (!/^1[3-9]\d{9}$/.test(String(q.phone || '').trim())) return fail(40030, '请填写正确的联系手机号');
    if (!q.regionText) return fail(40030, '请选择所在地区');
    if (config.DISABILITY_TYPES.indexOf(q.disabilityType) < 0) return fail(40030, '请选择残疾类型');
    if (config.MANAGE_TYPES.indexOf(q.manageType) < 0) return fail(40030, '请选择经营类型');
    if (!q.agreed) return fail(40030, '请先阅读并同意《认证信息采集与使用授权》');

    const uploaded = q.materials || [];
    const uploadedKeys = uploaded.map(function (m) { return m.type; });
    const missing = config.FARMER_MATERIAL_TYPES.filter(function (t) {
      const need = t.required || (t.requiredForManageTypes || []).indexOf(q.manageType) > -1;
      return need && uploadedKeys.indexOf(t.key) < 0;
    });
    if (missing.length) return fail(40030, '请上传' + missing[0].name);

    f.name = String(q.name).trim();
    f.contactName = String(q.contactName).trim();
    f.phone = String(q.phone).trim();
    f.region = q.region || [];
    f.regionText = q.regionText;
    f.disabilityType = q.disabilityType;
    f.manageType = q.manageType;
    f.certStatus = 0;
    f.submitTime = Date.now();
    f.certTime = 0;
    f.rejectReason = '';
    f.materialDeleted = false;
    f.materials = uploaded.map(function (m) {
      return { type: m.type, name: m.name || '', uploadTime: Date.now() };
    });

    d.seq.message += 1;
    d.messages.unshift({
      msgId: d.seq.message,
      type: 'cert',
      title: '认证材料已提交',
      content: '「' + f.name + '」的助残农户认证材料已提交，运营会在 1 个工作日内完成审核。',
      time: util.formatTime(Date.now()),
      read: false,
    });
    save();
    return ok(farmerCertPayload(d));
  },
  'GET /api/mp/farmer/income': function (q) {
    sweep();
    const d = load();
    const f = d.farmerSelf;
    const certified = f.certStatus === 1;
    const summary = farmerIncomeSummary(d);

    if (!certified) {
      return ok({ certified: false, summary: summary, list: [], total: 0, pageNum: 1, pageSize: config.FARMER.INCOME_PAGE_SIZE, hasMore: false });
    }
    let rows = d.farmerIncome;
    if (q.settleStatus !== undefined && q.settleStatus !== '' && q.settleStatus !== null) {
      rows = rows.filter(function (r) { return String(r.settleStatus) === String(q.settleStatus); });
    }
    const page = paginate(rows, q.pageNum, q.pageSize || config.FARMER.INCOME_PAGE_SIZE);
    page.list = page.list.map(farmerIncomeRow);
    return ok(Object.assign({ certified: true, summary: summary, settleText: config.FARMER.SETTLE_TEXT }, page));
  },
  'GET /api/mp/farmer/goods': function () {
    const d = load();
    const f = d.farmerSelf;
    return ok({
      list: d.goods.filter(function (g) { return Number(g.farmerId) === Number(f.farmerId); }).map(function (g) {
        return {
          goodsId: g.goodsId, name: g.name, image: g.mainImage || '',
          priceFen: g.price, priceText: (Number(g.price || 0) / 100).toFixed(2),
          status: g.status, statusText: Number(g.status) === 1 ? '在售' : '已下架',
        };
      }),
    });
  },
  'GET /api/mp/exposure/slots': function () {
    const prices = { 2: [1990, 9900, 29900], 5: [2590, 12900, 39900], 8: [1790, 8900, 26900] };
    const list = [2, 5, 8].map(function (slot) {
      const p = prices[slot];
      return {
        slot: slot, name: '第 ' + slot + ' 条故事之后',
        prices: {
          day: { fen: p[0], text: (p[0] / 100).toFixed(2) },
          week: { fen: p[1], text: (p[1] / 100).toFixed(2) },
          month: { fen: p[2], text: (p[2] / 100).toFixed(2) },
        },
      };
    });
    return ok({ list: list });
  },
  'GET /api/mp/exposure/orders': function () {
    const d = load();
    const f = d.farmerSelf;
    const statusText = { 0: '待支付', 1: '待审核', 2: '投放中', 3: '已驳回', 4: '已结束' };
    const list = (d.exposures || []).filter(function (x) {
      return x.ad && Number(x.farmerId) === Number(f.farmerId);
    }).map(function (x) {
      return {
        orderNo: x.orderNo, slotName: '第 ' + x.slot + ' 条故事之后',
        status: x.status, statusText: statusText[x.status] || '',
        startText: x.startText || '', endText: x.endText || '',
        cycleText: { day: '天', week: '周', month: '月' }[x.cycle] || '',
        amountText: (Number(x.amountFen || 0) / 100).toFixed(2),
        viewCount: x.viewCount || 0, clickCount: x.clickCount || 0, auditNote: x.auditNote || '',
      };
    });
    return ok({ list: list, total: list.length });
  },
  'POST /api/mp/exposure/order': function (q) {
    const d = load();
    const f = d.farmerSelf;
    if (Number(f.certStatus) !== 1) return fail(40030, '认证通过后才能购买曝光位');
    const goods = d.goods.filter(function (g) {
      return Number(g.goodsId) === Number(q.goodsId) && Number(g.farmerId) === Number(f.farmerId);
    })[0];
    if (!goods) return fail(40071, '请选择自己名下的商品');
    const days = { day: 1, week: 7, month: 30 }[q.cycle] || 1;
    const startAt = new Date(String(q.startDate) + 'T00:00:00').getTime();
    const endAt = startAt + days * 86400000 - 1;
    const conflict = (d.exposures || []).some(function (x) {
      return x.ad && Number(x.slot) === Number(q.slot) && [0, 1, 2].indexOf(Number(x.status)) > -1
        && !(Number(x.endAt) < startAt || Number(x.startAt) > endAt);
    });
    if (conflict) return fail(40072, '该推荐位这个时段已被预订，请换位置或换日期');
    const id = (d.exposures || []).reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0) + 1;
    const prices = { 2: [1990, 9900, 29900], 5: [2590, 12900, 39900], 8: [1790, 8900, 26900] };
    const row = {
      id: id, ad: true, farmerId: f.farmerId, shopName: f.name || '',
      slot: Number(q.slot), orderNo: 'AD' + String(Date.now()).slice(-9) + q.slot,
      cycle: q.cycle, amountFen: prices[q.slot][{ day: 0, week: 1, month: 2 }[q.cycle] || 0],
      status: 0, startAt: startAt, endAt: endAt, enabled: false,
      title: goods.name, image: goods.mainImage || '', linkType: 'goods', linkValue: String(goods.goodsId),
      viewCount: 0, clickCount: 0, auditNote: '', payTime: 0,
    };
    d.exposures.push(row);
    save();
    return ok({ orderNo: row.orderNo, id: row.id, amountText: (row.amountFen / 100).toFixed(2), statusText: '待支付' });
  },
  'POST /api/mp/exposure/pay': function (q) {
    const d = load();
    const f = d.farmerSelf;
    const row = (d.exposures || []).filter(function (x) {
      return x.ad && x.orderNo === q.orderNo && Number(x.farmerId) === Number(f.farmerId);
    })[0];
    if (!row) return fail(40401, '订单不存在');
    if (Number(row.status) !== 0) return fail(40073, '订单当前状态不能支付');
    row.status = 1;
    row.payTime = Date.now();
    save();
    return ok({ orderNo: row.orderNo, status: 1, statusText: '待审核' });
  },
  'GET /api/mp/farmer/material-log': function () {
    sweep();
    const d = load();
    const f = d.farmerSelf;
    return ok({
      list: d.farmerMaterialLogs.map(function (l) {
        const meta = materialTypeMeta(l.materialType);
        return Object.assign({}, l, {
          materialTypeText: meta.name,
          timeText: util.formatTime(l.time, 'YYYY-MM-DD HH:mm'),
        });
      }),
      retentionHours: 24,
      materialDeleted: !!f.materialDeleted,
      certStatus: f.certStatus,
      notice: '认证材料属敏感个人信息，仅认证审核人员在审核期间可查看，且每次查看都会留痕。认证通过后 24 小时内自动删除。',
    });
  },
};

/* ------------------------------------------------------------------ *
 * 派生数据
 * ------------------------------------------------------------------ */

function profilePayload() {
  const d = load();
  const completed = d.orders.filter(function (o) { return o.status === 3; }).length;
  // 爱心值改读账户余额（旧口径「每完成 1 单 +1」已废止），保证与 /api/mp/love/summary 同源
  LOVE.seed(d, d.user.userId);
  const love = LOVE.summaryOf(d, d.user.userId);
  save();
  return {
    userId: d.user.userId,
    nickname: d.user.nickname,
    avatar: d.user.avatar,
    roleTag: d.user.roleTag,
    couponCount: d.user.couponCount,
    loveOrderCount: (d.user.loveOrderCountBase || 0) + completed,
    lovePoint: love.balance,
    isLogin: d.user.isLogin,
  };
}

/* ------------------------------------------------------------------ *
 * 批次 4 履约规则（全国发快递，自提已删除）—— 与后端 server/src/fulfill.js 同口径
 * ------------------------------------------------------------------ */

function isCommunity(o) {
  return Number(o.fulfillType) === 2;
}

function fulfillStatusText(o) {
  return (config.ORDER_STATUS[o.status] || {}).text || '';
}

function fulfillMpActions(o) {
  const st = o.status;
  if (st === 0) return ['pay', 'cancel'];
  if (st === 1) return ['detail'];
  if (st === 2) return ['logistics', 'confirm'];
  if (st === 3) return ['detail', 'refund'];
  return ['detail'];
}

function findShop(d, shopId) {
  return (d.shops || []).filter(function (s) { return s.shopId === Number(shopId); })[0];
}

/** 快递费试算（批次 4：固定运费 + 满额包邮，与服务端 calcDeliveryFee 同口径） */
function calcDeliveryFee(shop, goodsAmountFen, province) {
  const fee = Number(shop.deliveryFeeFen || 0);
  const freeThreshold = shop.freeDeliveryFen === undefined || shop.freeDeliveryFen === null
    ? config.const.FULFILL.FREE_DELIVERY_FEN
    : Number(shop.freeDeliveryFen);
  const minOrder = Number(shop.minOrderFen || 0);
  if (minOrder > 0 && goodsAmountFen < minOrder) {
    return { fee: fee, free: false, remote: false, reason: 'minOrder', needFen: minOrder - goodsAmountFen, msg: '未达起送价，还差 ¥' + ((minOrder - goodsAmountFen) / 100).toFixed(2) };
  }
  const remoteList = config.const.FULFILL.REMOTE_PROVINCES || [];
  const remote = remoteList.some(function (x) { return String(province || '').indexOf(x) === 0; });
  if (remote) {
    const surcharge = config.const.FULFILL.REMOTE_SURCHARGE_FEN;
    return { fee: fee + surcharge, free: false, remote: true, reason: 'remote', needFen: 0,
      msg: '偏远地区运费 ¥' + ((fee + surcharge) / 100).toFixed(2) + '（含附加费 ¥' + (surcharge / 100).toFixed(2) + '，不参与包邮）' };
  }
  if (freeThreshold > 0 && goodsAmountFen >= freeThreshold) {
    return { fee: 0, free: true, remote: false, reason: 'threshold', needFen: 0, msg: '已满额包邮' };
  }
  return { fee: fee, free: false, remote: false, reason: 'normal',
    needFen: freeThreshold > 0 ? freeThreshold - goodsAmountFen : 0,
    msg: freeThreshold > 0 ? '再买 ¥' + ((freeThreshold - goodsAmountFen) / 100).toFixed(2) + ' 包邮' : '快递费 ¥' + (fee / 100).toFixed(2) };
}

/** 履约选项（批次 4：唯一方式 = 全国快递；保留数组结构便于将来扩展） */
function fulfillOptions(shop, goodsAmountFen) {
  const deliveryOk = Number(shop.deliveryEnabled) === 1;
  const fee = calcDeliveryFee(shop, goodsAmountFen);
  let desc = fee.msg;
  if (!deliveryOk) desc = '该店铺暂不支持快递配送';
  else if (fee.reason === 'minOrder') desc = fee.msg;
  return [{
    type: 2,
    name: '全国快递',
    available: deliveryOk && fee.reason !== 'minOrder',
    feeFen: fee.fee,
    feeText: fee.free ? '包邮' : '¥' + (fee.fee / 100).toFixed(2),
    rangeText: '',
    desc: desc,
    address: shop.address || '',
  }];
}

/** 下单前履约校验（批次 4：只认快递；距离/坐标校验已随自提删除，服务端仍会二次校验） */
function checkFulfill(d, q, totalAmount, items) {
  const ft = Number(q.fulfillType || 0);
  const shop = findShop(d, q.shopId);
  if (!shop) return fail(40011, '店铺不存在，请重新选择');
  if (Number(shop.status) !== 1) return fail(40011, '该店铺暂停营业，请选择其他店铺');
  if (ft !== 2) return fail(40008, ft === 1 ? '自提已下线，请选择快递配送' : '请选择快递配送');
  if (Number(shop.deliveryEnabled) !== 1) return fail(40011, '该店铺暂不支持快递配送');

  for (let i = 0; i < items.length; i++) {
    const g = findGoods(items[i].goodsId);
    if (!g) return fail(40011, '商品不存在');
    if (Number(g.shopId || 0) !== Number(shop.shopId)) {
      return fail(40011, '一次只能下单同一家店铺的商品');
    }
    const types = g.fulfillTypes || [];
    if (types.length && types.indexOf('delivery') === -1) {
      return fail(40011, '「' + g.name + '」不支持快递配送');
    }
  }

  const addr = d.addresses.filter(function (a) {
    return String(a.addressId) === String(q.addressId) && a.userId === d.user.userId;
  })[0] || d.addresses.filter(function (a) { return a.userId === d.user.userId; })[0];
  const province = String((addr && addr.region) || '').trim().split(/\s+/)[0];
  const fee = calcDeliveryFee(shop, totalAmount, province);
  if (fee.reason === 'minOrder') return fail(40011, fee.msg);
  return { shop: shop, deliveryFee: fee.fee };
}

/** 门店视图 */
function shopView(shop, loc) {
  const hasGeo = Number(shop.lng) !== 0 && Number(shop.lat) !== 0;
  let dist = 0;
  if (loc && hasGeo) dist = G.distanceM(loc.lng, loc.lat, Number(shop.lng), Number(shop.lat));
  const tier = loc && hasGeo ? G.tierOf(dist) : 3;
  return {
    shopId: shop.shopId,
    name: shop.name,
    shopType: shop.shopType,
    shopTypeName: config.const.SHOP_TYPE_LABEL[shop.shopType] || '',
    shopTypeLabel: config.const.SHOP_TYPE_LABEL[shop.shopType] || '门店',
    status: shop.status,
    address: shop.address,
    city: shop.city,
    district: shop.district,
    lng: shop.lng,
    lat: shop.lat,
    businessHours: shop.businessHours,
    avgPrepareMin: shop.avgPrepareMin,
    score: shop.score,
    mainImage: IMG_OF(shop),
    distanceM: loc && hasGeo ? Math.round(dist) : 0,
    distanceText: loc && hasGeo ? G.distanceText(dist) : '',
    tier: tier,
    tierLabel: G.TIER_LABEL[tier],
    deliveryEnabled: Number(shop.deliveryEnabled) === 1,
    deliveryFeeFen: shop.deliveryFeeFen,
    goodsCount: (load().goods || []).filter(function (g) {
      return Number(g.shopId || 0) === shop.shopId && g.status === 1;
    }).length,
  };
}

function IMG_OF(shop) {
  const map = { 1: 'apple', 2: 'tomato', 3: 'greens', 4: 'rice' };
  return (require('./data').IMG || {})[map[shop.shopType] || 'tomato'];
}

/** 订单履约视图（批次 4：全国快递；ft=1 旧自提单按历史兜底渲染） */
function fulfillView(o, d) {
  if (!isCommunity(o)) return null;
  const shop = findShop(d, o.shopId);
  const ft = Number(o.fulfillType);
  return {
    type: ft,
    typeName: ft === 2 ? '全国快递' : '到店自提',
    shopId: Number(o.shopId || 0),
    shopName: shop ? shop.name : '',
    shopAddress: shop ? shop.address || '' : '',
    shopPhone: shop ? shop.phone || '' : '',
    deliveryFee: Number(o.deliveryFee || 0),
    deliverTimeText: o.deliverTime ? util.formatTime(o.deliverTime, 'YYYY-MM-DD HH:mm') : '',
    tips: ft === 1
      ? '该订单为历史自提订单'
      : (o.status === 2 ? '包裹已发出，请注意查收' : '产地直发，全国包邮门槛见结算页'),
  };
}

function orderBrief(o) {
  const st = config.ORDER_STATUS[o.status] || {};
  return {
    orderNo: o.orderNo,
    status: o.status,
    statusText: st.text,
    createTime: o.createTime,
    createTimeText: util.formatTime(o.createTime, 'YYYY-MM-DD HH:mm'),
    payAmount: o.payAmount,
    totalQty: o.items.reduce(function (s, i) { return s + i.qty; }, 0),
    items: o.items.map(function (i) {
      return { goodsId: i.goodsId, goodsName: i.goodsName, spec: i.spec, image: i.image, price: i.price, qty: i.qty };
    }),
    fulfillType: Number(o.fulfillType || 0),
    fulfill: fulfillView(o, load()),
    actions: fulfillMpActions(o),
    // 待付款倒计时截止时间（前端据此展示倒计时）
    expireAt: o.status === 0 ? o.createTime + config.const.ORDER_TIMEOUT_MS : null,
  };
}

function orderDetail(o) {
  return Object.assign(orderBrief(o), {
    totalAmount: o.totalAmount,
    freightAmount: o.freightAmount,
    remark: o.remark,
    receiverName: o.receiverName,
    receiverPhone: o.receiverPhone,
    receiverAddress: o.receiverAddress,
    payTimeText: o.payTime ? util.formatTime(o.payTime, 'YYYY-MM-DD HH:mm:ss') : '',
    shipTimeText: o.shipTime ? util.formatTime(o.shipTime, 'YYYY-MM-DD HH:mm:ss') : '',
    receiveTimeText: o.receiveTime ? util.formatTime(o.receiveTime, 'YYYY-MM-DD HH:mm:ss') : '',
    express: o.express,
    refund: o.refund
      ? {
          refundNo: o.refund.refundNo,
          reason: o.refund.reason,
          desc: o.refund.desc,
          amount: o.refund.amount,
          status: o.refund.status,
          statusText: o.refund.status === 3 ? '已退款' : '处理中',
          applyTime: o.refund.applyTime,
          finishTime: o.refund.finishTime || '',
        }
      : null,
    items: o.items,
    statusText: fulfillStatusText(o),
  });
}

/* ------------------------------------------------------------------ *
 * 入口
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * 农户侧派生数据
 * ------------------------------------------------------------------ */

function materialTypeMeta(key) {
  const hit = config.FARMER_MATERIAL_TYPES.filter(function (t) { return t.key === key; })[0];
  return hit || { key: key, name: key, desc: '' };
}

function certMeta(status) {
  if (status === -1 || status === undefined || status === null) return config.FARMER_CERT_NONE;
  return config.FARMER_CERT_STATUS[status] || config.FARMER_CERT_NONE;
}

/** 收益账单行（金额以「分」传输，展示交给前端 money.js） */
function farmerIncomeRow(r) {
  const st = config.FARMER_INCOME_STATUS[r.settleStatus] || config.FARMER_INCOME_STATUS[0];
  return Object.assign({}, r, { settleText: st.text, settleTone: st.tone });
}

/** 收益汇总：累计 / 本月 / 待结算 / 已结算 */
function farmerIncomeSummary(d) {
  const list = d.farmerSelf.certStatus === 1 ? d.farmerIncome : [];
  const month = util.formatTime(Date.now(), 'YYYY-MM');
  let total = 0;
  let monthTotal = 0;
  let pending = 0;
  let settled = 0;
  list.forEach(function (r) {
    total += r.incomeFen;
    if (String(r.date).slice(0, 7) === month) monthTotal += r.incomeFen;
    if (r.settleStatus === 0) pending += r.incomeFen;
    else settled += r.incomeFen;
  });
  return {
    incomeTotalFen: total,
    monthIncomeFen: monthTotal,
    pendingSettleFen: pending,
    settledFen: settled,
    orderCount: list.length,
  };
}

/** 农户工作台 */
/* ---------------- 关爱他一下（与 server/src/careValue.js 同口径） ---------------- */

function _careLogsOf(d) {
  if (!d.careLogs) d.careLogs = [];
  return d.careLogs;
}

function _careStats(d, farmerId) {
  const logs = _careLogsOf(d).filter(function (x) { return Number(x.farmerId) === Number(farmerId); });
  const users = {};
  logs.forEach(function (x) { users[x.userId] = 1; });
  return { careTotal: Object.keys(users).length, careCount: logs.length };
}

function _careShanghaiDate(ts) {
  return new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/** 昵称脱敏：口径同 server/src/rules.js 的 maskNickname */
function _careMaskNick(nick) {
  const n = String(nick || '').trim() || '爱心用户';
  const c = Array.from(n);
  if (c.length <= 2) return c[0] + '**';
  return c[0] + '**' + c[c.length - 1];
}

function _careNickOf(d, userId) {
  if (Number((d.user || {}).userId) === Number(userId)) return (d.user || {}).nickname || '';
  const u = CARE_DEMO_USERS.filter(function (x) { return x.userId === Number(userId); })[0];
  return u ? u.nickname : '';
}

/** 被关爱者关掉了「展示关爱者头像」？缺省为开 */
function _careListHidden(d, farmerId) {
  const f = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === Number(farmerId); })[0];
  const self = d.farmerSelf && Number(d.farmerSelf.farmerId) === Number(farmerId) ? d.farmerSelf : null;
  const row = f || self;
  return !!(row && (row.careListVisible === false || row.careListVisible === 0));
}

/** 最近关爱者：按 userId 去重取最近一次，按 id 倒序（id 才可靠，字符串时间精度不够） */
function careCarersOf(d, farmerId, limit, viewerId) {
  const lim = Math.max(1, Math.min(50, Number(limit) || 5));
  const latest = {};
  _careLogsOf(d).forEach(function (x) {
    if (Number(x.farmerId) !== Number(farmerId)) return;
    const uid = Number(x.userId) || 0;
    if (!latest[uid] || Number(x.id) > Number(latest[uid].id)) latest[uid] = x;
  });
  const now = Date.now();
  return Object.keys(latest)
    .map(function (k) { return latest[k]; })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })
    .slice(0, lim)
    .map(function (x) {
      const ts = Date.parse(String(x.createTime || '').replace(/-/g, '/')) || 0;
      const today = util.formatTime(now, 'YYYY-MM-DD');
      const timeText = !ts ? '' : (util.formatTime(ts, 'YYYY-MM-DD') === today
        ? util.formatTime(ts, 'HH:mm') : util.formatTime(ts, 'MM-DD'));
      return {
        userId: Number(x.userId),
        nickname: _careMaskNick(_careNickOf(d, x.userId)),
        avatar: '',
        timeText: timeText,
        mine: Number(viewerId) === Number(x.userId),
      };
    });
}

function careSummaryOf(d, farmerId, userId) {
  if (!farmerId) {
    return { farmerId: 0, careTotal: 0, careCount: 0, myTotal: 0, myRank: 0, caredToday: false, followed: false };
  }
  const today = _careShanghaiDate(Date.now());
  const mine = _careLogsOf(d).filter(function (x) {
    return Number(x.farmerId) === Number(farmerId) && Number(x.userId) === Number(userId);
  });
  const followed = (d.follows || []).some(function (x) {
    return Number(x.userId) === Number(userId) && Number(x.farmerId) === Number(farmerId);
  });
  const stat = _careStats(d, farmerId);
  // 「你是第 M 位」= 按首次关爱时间正序（最早第 1 位，刚关爱的排最后）。
  // 列表是倒序（最新在前），所以正序序号 = 总人数 - 倒序下标；别用下标+1。
  const rankList = careCarersOf(d, farmerId, 50, userId);
  const myIdx = rankList.findIndex(function (x) { return Number(x.userId) === Number(userId); });
  return {
    farmerId: farmerId,
    careTotal: stat.careTotal,
    careCount: stat.careCount,
    myTotal: mine.length,
    myRank: myIdx >= 0 ? Math.max(1, stat.careTotal - myIdx) : 0,
    caredToday: mine.some(function (x) { return x.careDate === today; }),
    followed: followed,
    // 谁关爱了他：首页故事流和农户主页都读这里
    carers: {
      list: _careListHidden(d, farmerId) ? [] : careCarersOf(d, farmerId, 5, userId),
      total: stat.careTotal,
      hidden: _careListHidden(d, farmerId),
    },
  };
}

function careSubmit(d, userId, farmerId) {
  const name0 = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === farmerId; })[0];
  const farmerName = (name0 && name0.name) ||
    (d.farmerSelf && Number(d.farmerSelf.farmerId) === farmerId ? d.farmerSelf.name : '');
  if (!farmerName) return { ok: false, reason: 'no_farmer', careTotal: 0, myTotal: 0, caredToday: false, followed: false };
  const today = _careShanghaiDate(Date.now());
  const logs = _careLogsOf(d);
  const dup = logs.some(function (x) {
    return Number(x.userId) === Number(userId) && Number(x.farmerId) === farmerId && x.careDate === today;
  });
  const stat = _careStats(d, farmerId);
  if (dup) {
    return { ok: false, reason: 'daily_done', farmerName: farmerName, careTotal: stat.careTotal,
             myTotal: logs.filter(function (x) { return Number(x.userId) === Number(userId) && Number(x.farmerId) === farmerId; }).length,
             caredToday: true, followed: true };
  }
  const id = logs.reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0) + 1;
  const careNo = 'CARE-' + String(id).padStart(6, '0');
  logs.push({
    id: id, userId: Number(userId), farmerId: farmerId,
    careDate: today, careNo: careNo,
    createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  });
  if (!d.follows) d.follows = [];
  const followed = d.follows.some(function (x) {
    return Number(x.userId) === Number(userId) && Number(x.farmerId) === farmerId;
  });
  if (!followed) {
    d.follows.push({
      id: d.follows.reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0) + 1,
      userId: Number(userId), farmerId: farmerId, followTime: Date.now(),
    });
  }
  // 2026-11-02：关爱不再发证书（只保留捐赠证书），first 仅用于「第一个关心 TA」提示
  const first = !logs.some(function (x) { return Number(x.userId) === Number(userId) && Number(x.id) !== id; });
  const stat2 = _careStats(d, farmerId);
  return {
    ok: true, careNo: careNo, first: first, farmerName: farmerName,
    careTotal: stat2.careTotal, careCount: stat2.careCount,
    myTotal: logs.filter(function (x) { return Number(x.userId) === Number(userId) && Number(x.farmerId) === farmerId; }).length,
    caredToday: true, followed: true,
  };
}

function farmerCenterPayload(d) {
  const f = d.farmerSelf;
  const meta = certMeta(f.certStatus);
  const summary = farmerIncomeSummary(d);
  const goodsCount = d.goods.filter(function (g) {
    return g.farmerId === f.farmerId && g.status === 1;
  }).length;
  return {
    farmerId: f.farmerId,
    name: f.name || '',
    contactName: f.contactName || '',
    phoneMasked: util.maskPhone(f.phone),
    regionText: f.regionText || '',
    disabilityType: f.disabilityType || '',
    manageType: f.manageType || '',
    certStatus: f.certStatus,
    certText: meta.text,
    certTone: meta.tone,
    certDesc: meta.desc,
    rejectReason: f.rejectReason || '',
    materialDeleted: !!f.materialDeleted,
    // 关爱隐私开关（缺省开）：与 server/src/rules.js 同字段
    careListVisible: !(f.careListVisible === false || f.careListVisible === 0),
    stat: Object.assign({ goodsCount: goodsCount, materialCount: f.materials.length, careReceived: _careStats(d, f.farmerId).careTotal }, summary),
    // 「谁支持了我」（二期 · 定向捐赠公示，脱敏）：与店铺主页同源
    supporters: LOVE.farmerSupportersOf(d, f.farmerId, 10),
  };
}

/** 认证档案（含材料清单与合规字段） */
function farmerCertPayload(d) {
  const f = d.farmerSelf;
  const meta = certMeta(f.certStatus);
  return {
    farmerId: f.farmerId,
    name: f.name || '',
    contactName: f.contactName || '',
    phone: f.phone || '',
    phoneMasked: util.maskPhone(f.phone),
    region: f.region || [],
    regionText: f.regionText || '',
    disabilityType: f.disabilityType || '',
    manageType: f.manageType || '',
    certStatus: f.certStatus,
    certText: meta.text,
    certTone: meta.tone,
    certDesc: meta.desc,
    submitTimeText: f.submitTime ? util.formatTime(f.submitTime, 'YYYY-MM-DD HH:mm') : '',
    certTimeText: f.certTime ? util.formatTime(f.certTime, 'YYYY-MM-DD HH:mm') : '',
    rejectReason: f.rejectReason || '',
    materialDeleted: !!f.materialDeleted,
    materials: f.materials.map(function (m) {
      const t = materialTypeMeta(m.type);
      return {
        type: m.type,
        name: m.name,
        typeText: t.name,
        desc: t.desc,
        uploadTimeText: m.uploadTime ? util.formatTime(m.uploadTime, 'YYYY-MM-DD HH:mm') : '',
      };
    }),
    materialTypes: config.FARMER_MATERIAL_TYPES,
    disabilityTypes: config.DISABILITY_TYPES,
    manageTypes: config.MANAGE_TYPES,
    retentionHours: 24,
  };
}

function handle(payload) {
  const key = payload.method + ' ' + payload.url.split('?')[0];
  const delay = util.randInt(config.mock.minDelay, config.mock.maxDelay);

  return new Promise(function (resolve) {
    setTimeout(function () {
      load();
      const fn = routes[key];
      if (!fn) {
        resolve(fail(40400, 'Mock 未实现的接口：' + key));
        return;
      }
      try {
        resolve(fn(payload.data || {}));
      } catch (e) {
        console.error('[mock error]', key, e);
        resolve(fail(50000, 'Mock 内部错误：' + (e && e.message)));
      }
    }, delay);
  });
}

/**
 * 供调试/自测：立即为「待接单」订单接单
 * 真实链路由运营端 /api/admin/fulfill/accept 完成；这里只是把 60s 演示等待去掉。
 * 批次 4：接单即发货（演示用通用快递公司；真实单号由运营端填写）。
 */
function acceptNow(orderNo) {
  sweep();
  const o = findOrder(orderNo);
  if (!o || o.status !== 1) return fail(40006, '订单不存在或非待接单');
  const now = Date.now();
  o.deliverTime = now;
  o.shipTime = now;
  o.express = {
    company: '中通快递',
    no: 'ZT' + String(o.orderNo).slice(-8),
    traces: [{ time: util.formatTime(now, 'YYYY-MM-DD HH:mm'), text: '【已发货】包裹已交中通快递揽收' }],
  };
  o.status = 2;
  save();
  return ok({ orderNo: o.orderNo, status: o.status });
}

module.exports = {
  handle: handle,
  reset: reset,
  acceptNow: acceptNow,
  /** 分享埋点直调入口（utils/track.js mock 分支）：点亮「举手之劳」勋章 */
  onTrackEvent: function (event) {
    const d = load();
    const userId = (d.user || {}).userId || 0;
    MEDAL.onShare(d, userId, event);
    save();
  },
  /** 供调试：直接取内存数据 */
  _db: function () { return load(); },
};
