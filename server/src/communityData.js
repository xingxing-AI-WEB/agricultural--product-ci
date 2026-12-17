/**
 * v0.4 社区电商数据自检与修补（门店 / 商品挂门店 / 社区自营商品）
 *
 * 为什么需要这个模块
 * ------------------------------------------------------------------
 * v0.4 起 C 端下单必须走「到店自提 / 商家配送」，也就是**商品必须挂在门店上**
 * （`server/src/fulfill.js` 的 checkFulfill 只认门店履约）。老库升级上来时：
 *   - `migrate_v04.js` 只加表加列，`shops` 表是空的；
 *   - 老农产商品的 `goods.shop_id` 全是 0；
 *   - `tools/backfill_v04.js` 只**报告**不猜归属，运营端也没有「商品挂门店」入口。
 * 三者叠加的结果就是线上表现：结算页选不出履约方式，提交时提示
 * 「部分商品未关联门店，暂时无法下单」——用户根本下不了单。
 *
 * 补数规则是**确定的、不是猜的**
 * ------------------------------------------------------------------
 * 与 `seed.js` 同一条规则：农产商品的 `goods.farmer_id` 就是它的
 * 「社区直供点」门店号（seed 里 `shop = SHOPS.find(s => s.shopId === g.farmerId)`）。
 * 因此这里补齐门店、按该规则回填 `shop_id / lng / lat / geo_hash / fulfill_types`，
 * 并补上 v0.4 新增的城市门店自营商品（否则 9~12 号门店在详情页会是空店）。
 *
 * 幂等：只补不删，已有 shop_id 的商品与已有门店一律不覆盖，可以重复执行。
 */

const { buildSeed } = require('./seed');
const geo = require('./geo');

/** 社区自营商品（seed 里的 101~110）起始号段 */
const COMMUNITY_GOODS_ID_FROM = 100;

/** 店铺履约口径的服务承诺（批次 4 起统一为全国快递） */
const COMMUNITY_SERVICES = ['快递配送', '坏果包赔'];

/** 旧履约话术（自提/门店配送）：命中的服务承诺需要改写成快递口径 */
const LEGACY_SERVICE_WORDS = ['自提', '到店', '门店配送', '同城配送', '骑手'];

function hasLegacyServiceWords(g) {
  const services = g.services || [];
  return services.some(function (s) {
    return LEGACY_SERVICE_WORDS.some(function (w) { return String(s).indexOf(w) > -1; });
  });
}

/** 自动修补开关：置 false 时启动只告警、不写库（生产如需人工介入用这个） */
const AUTO_REPAIR = process.env.XZ_AUTO_REPAIR_COMMUNITY !== 'false';

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** 履约方式（批次 4：只剩全国快递；店铺不支持时给空数组 = 商品不限制但下单会被店铺校验拦） */
function fulfillTypesOfShop(shop) {
  return Number(shop.deliveryEnabled) === 1 ? ['delivery'] : [];
}

/**
 * 体检：报告当前快照距离「能走社区履约」还差什么（不改任何数据）
 *
 * @param {object} d 请求级数据快照（store.load() 的返回值）
 * @returns {{needed:boolean, shopsMissing:Array, goodsToLink:Array, unlinkableGoods:Array,
 *            communityGoodsMissing:Array, goodsTotal:number, goodsLinked:number}}
 */
function plan(d) {
  const seed = buildSeed();
  const seedShops = seed.shops || [];
  const seedGoodsById = {};
  (seed.goods || []).forEach(function (g) { seedGoodsById[g.goodsId] = g; });

  const haveShop = {};
  (d.shops || []).forEach(function (s) { haveShop[Number(s.shopId)] = true; });

  /*
   * 2026-12-04：补数据必须尊重「库内真实存在的农户」，否则会造孤儿。
   *
   * 实测事故：老库（8 位农户 / 16 件商品 shop_id=0）启动时，plan() 把 seed 里
   * 101–110 的社区演示商品也算成「缺失」，而这些商品引用的是 farmerId 19–22
   * —— 库里根本没有这四位农户。于是 apply() 先按 goodsToLink /
   * communityGoodsMissing 把 9–12 号门店补进去，再挂上 10 件商品，
   * 结果就是「4 家指向不存在农户的孤儿门店 + 10 件孤儿商品」。
   *
   * 补数据的意义是「让已有业务能跑通」，不是「把演示数据灌回来」。
   * 所以这里按库内农户集合做白名单：引用了不存在农户的 seed 门店/商品一律不补。
   */
  const liveFarmerId = {};
  (d.farmers || []).forEach(function (f) { liveFarmerId[Number(f.farmerId)] = true; });
  const seedShopsOfLiveFarmers = seedShops.filter(function (s) {
    return liveFarmerId[Number(s.farmerId)];
  });

  /*
   * 只补「有商品挂靠」的门店，不补空壳。
   * 跨端一致性（2026-11-03）：原实现把 seed 里定义的门店全量补齐，
   * 于是运营在后台删掉一家空壳店（或按「农户即商家」把门店收敛到 8 家）后，
   * 服务一重启这 10 家空壳就被悄悄补回来 —— 数据永远清不干净，
   * 「门店数」与「农户数」也永远对不上。
   * 门店存在的意义是「有货可发」，没有商品的店没有补齐价值。
   */
  const neededShopId = {};
  (d.goods || []).forEach(function (g) {
    const sid = Number(g.shopId || 0);
    if (sid > 0 && !haveShop[sid]) neededShopId[sid] = true;
  });

  const haveGoods = {};
  (d.goods || []).forEach(function (g) { haveGoods[Number(g.goodsId)] = true; });
  /**
   * 只给旧 seed 数据库补齐社区自营商品。
   *
   * 真实数据导入会保留平台配置，但清空旧演示商品。此时不能因为 101~110
   * 不存在就在每次启动时把整批社区演示数据重新写回业务库。
   * 同时商品引用的农户必须在库内真实存在（见上方 liveFarmerId 注释）。
   */
  const hasImportedMerchants = (d.farmers || []).some(function (farmer) {
    return String(farmer.merchantKey || '').trim() !== '';
  });
  const hasSeedLegacyGoods = !hasImportedMerchants && (seed.goods || []).some(function (g) {
    return Number(g.goodsId) < COMMUNITY_GOODS_ID_FROM && haveGoods[Number(g.goodsId)];
  });
  const communityGoodsMissing = hasSeedLegacyGoods
    ? (seed.goods || []).filter(function (g) {
      return Number(g.goodsId) >= COMMUNITY_GOODS_ID_FROM &&
        !haveGoods[Number(g.goodsId)] &&
        liveFarmerId[Number(g.farmerId)];
    })
    : [];

  const goodsToLink = [];
  const unlinkableGoods = [];
  (d.goods || []).forEach(function (g) {
    if (Number(g.shopId || 0) > 0) return;
    const shop = seedShopsOfLiveFarmers.filter(function (s) {
      return Number(s.shopId) === Number(g.farmerId);
    })[0];
    if (shop) goodsToLink.push({ goods: g, shop: shop });
    else unlinkableGoods.push(g);
  });

  /*
   * 门店缺口必须把「即将被挂上」的目标门店也算进来（2026-11-30 修）。
   *
   * 原实现只统计「已被 shopId>0 的商品引用、但库里没有」的门店，于是老库形态
   * （0 门店 + 商品全 shopId=0）下 shopsMissing=0，可 apply() 会照常给
   * goodsToLink / communityGoodsMissing 设 shopId —— 结果造出一批
   * **指向不存在门店的孤儿商品**（实测：0 家门店、10 件商品 shopId=9/10）。
   *
   * 修复工具自己产出脏数据是不能接受的：先补门店、再挂商品，顺序才有意义。
   *
   * 2026-12-04 补充：再加 `!haveShop[sid]` 这道闸。原实现没判断门店是否已存在，
   * 只要 goodsToLink 命中就会把「已存在的门店」也放进 shopsMissing，
   * apply() 再 push 一次 → 主键冲突 / 重复行。
   */
  const shopsMissing = seedShopsOfLiveFarmers.filter(function (s) {
    const sid = Number(s.shopId);
    if (haveShop[sid]) return false;
    return !!neededShopId[sid] ||
      goodsToLink.some(function (row) { return Number(row.shop.shopId) === sid; }) ||
      communityGoodsMissing.some(function (g) { return Number(g.shopId) === sid; });
  });

  // 老路径话术的「服务承诺」（例如「48小时内发货」）也要改成门店履约口径
  const servicesToFix = (d.goods || []).filter(hasLegacyServiceWords);

  return {
    needed: !!(shopsMissing.length || communityGoodsMissing.length || goodsToLink.length || servicesToFix.length),
    shopsMissing: shopsMissing,
    shopsTotal: (d.shops || []).length,
    goodsToLink: goodsToLink,
    unlinkableGoods: unlinkableGoods,
    communityGoodsMissing: communityGoodsMissing,
    servicesToFix: servicesToFix,
    goodsTotal: (d.goods || []).length,
    goodsLinked: (d.goods || []).filter(function (g) { return Number(g.shopId || 0) > 0; }).length,
  };
}

/**
 * 执行修补（就地修改快照；调用方负责作用域提交）
 *
 * @param {object} d 请求级数据快照
 * @param {object} [planResult] plan(d) 的结果，避免重复体检
 * @returns {{shopsInserted:number, goodsLinked:number, communityGoodsInserted:number,
 *            skusInserted:number, unlinkableGoods:Array<string>}}
 */
function apply(d, planResult) {
  const p = planResult || plan(d);
  const seed = buildSeed();
  const seedGoodsById = {};
  (seed.goods || []).forEach(function (g) { seedGoodsById[g.goodsId] = g; });
  const seedSkusByGoods = {};
  (seed.skus || []).forEach(function (s) {
    (seedSkusByGoods[s.goodsId] = seedSkusByGoods[s.goodsId] || []).push(s);
  });

  if (!d.shops) d.shops = [];
  if (!d.goods) d.goods = [];
  if (!d.skus) d.skus = [];
  if (!d.seq) d.seq = {};

  // ① 补齐门店（id 与坐标取自 seed，保证与商品归属、LBS 演示口径一致）
  let shopsInserted = 0;
  let maxShopId = Number(d.seq.shop || 0);
  p.shopsMissing.forEach(function (shop) {
    d.shops.push(clone(shop));
    shopsInserted += 1;
    maxShopId = Math.max(maxShopId, Number(shop.shopId));
  });
  if (shopsInserted) d.seq.shop = maxShopId;

  // ② 老农产商品挂门店：shopId = farmerId（seed 的确定性规则）
  let goodsLinked = 0;
  p.goodsToLink.forEach(function (row) {
    const g = row.goods;
    const shop = row.shop;
    g.shopId = Number(shop.shopId);
    g.lng = Number(shop.lng) || 0;
    g.lat = Number(shop.lat) || 0;
    g.geoHash = (g.lng !== 0 && g.lat !== 0) ? geo.encode(g.lng, g.lat) : '';
    g.fulfillTypes = fulfillTypesOfShop(shop);
    goodsLinked += 1;
  });

  // ③ 补齐 v0.4 社区自营商品（城市门店 9~12 的在售商品）
  let communityGoodsInserted = 0;
  let skusInserted = 0;
  let maxGoodsId = Number(d.seq.goods || 0);
  p.communityGoodsMissing.forEach(function (row) {
    const src = seedGoodsById[row.goodsId];
    if (!src) return;
    const skus = (seedSkusByGoods[src.goodsId] || []).map(clone);
    const goods = clone(src);
    goods.skus = skus;
    d.goods.push(goods);
    skus.forEach(function (s) { d.skus.push(clone(s)); });
    communityGoodsInserted += 1;
    skusInserted += skus.length;
    maxGoodsId = Math.max(maxGoodsId, Number(src.goodsId));
  });
  if (communityGoodsInserted) d.seq.goods = maxGoodsId;

  // ④ 服务承诺话术对齐门店履约（老路径快递话术删除）
  let servicesFixed = 0;
  p.servicesToFix.forEach(function (g) {
    g.services = COMMUNITY_SERVICES.slice();
    servicesFixed += 1;
  });

  return {
    shopsInserted: shopsInserted,
    goodsLinked: goodsLinked,
    communityGoodsInserted: communityGoodsInserted,
    skusInserted: skusInserted,
    servicesFixed: servicesFixed,
    unlinkableGoods: p.unlinkableGoods.map(function (g) { return g.name || ('#' + g.goodsId); }),
  };
}

/** 把体检结果转成人能读的一段话（日志 / CLI 共用） */
function describe(p, result) {
  const lines = [];
  if (result) {
    lines.push('门店 +' + result.shopsInserted + ' 家');
    lines.push('商品挂门店 ' + result.goodsLinked + ' 件');
    lines.push('社区自营商品 +' + result.communityGoodsInserted + ' 件 / SKU +' + result.skusInserted);
    lines.push('服务承诺改为快递口径 ' + result.servicesFixed + ' 件');
  } else {
    lines.push('门店缺 ' + p.shopsMissing.length + ' 家');
    lines.push('待挂门店商品 ' + p.goodsToLink.length + ' 件');
    lines.push('社区自营商品缺 ' + p.communityGoodsMissing.length + ' 件');
    lines.push('服务承诺含自提话术 ' + p.servicesToFix.length + ' 件');
  }
  if (p.unlinkableGoods.length) {
    lines.push('无法自动归属（需人工挂门店）' + p.unlinkableGoods.length + ' 件：'
      + p.unlinkableGoods.map(function (g) { return g.name || ('#' + g.goodsId); }).join('、'));
  }
  const linked = p.goodsLinked + (result ? result.goodsLinked : 0);
  lines.push('门店商品 ' + linked + '/' + p.goodsTotal + ' 件有归属');
  return lines.join('，');
}

/**
 * 供 tools/repair_community_data.js 与启动自检复用
 * 在**独立作用域**里体检并按需修补（自己提交）
 *
 * @param {object} store 存储门面（默认取 ./store）
 * @param {boolean} write 是否真的写库（false = 只体检）
 */
function runRepair(store, write) {
  const st = store || require('./store');
  const scope = require('./scope');
  return st.readScope().then(function (sc) {
    /*
     * 必须 runWith（带句柄）：scope.run 会显式清空 handle，作用域内任何
     * payment.completePayment / 钩子登记都拿不到 inTransaction，
     * 会以 50011「不在数据作用域内」失败（P3-1，2026-11-25）。
     * 现在只做体检/修补所以还没炸，但这条路以后接资金操作就会炸在线上。
     */
    const outcome = scope.runWith(sc.data, sc, function () {
      const p = plan(sc.data);
      if (!p.needed) return { plan: p, result: null, changed: false };
      if (!write) return { plan: p, result: null, changed: false };
      return { plan: p, result: apply(sc.data, p), changed: true };
    });
    if (!outcome.changed) return outcome;
    return sc.commit().then(function () { return outcome; });
  });
}

/**
 * 启动自检：检测到「门店缺失 / 商品未挂门店」时打印醒目告警，默认直接补齐。
 * 任何异常只记录、不影响服务启动。
 *
 * @param {object} store 存储门面
 * @returns {Promise<{status:string, message:string}>}
 */
function ensureData(store) {
  const st = store || require('./store');
  return runRepair(st, AUTO_REPAIR).then(function (out) {
    if (!out.plan.needed) {
      return { status: 'ok', message: '社区电商数据完整（门店 ' + out.plan.goodsLinked + '/' + out.plan.goodsTotal + ' 件商品有门店归属）' };
    }
    if (!out.changed) {
      return {
        status: 'warn',
        message: '社区电商数据不完整：' + describe(out.plan)
          + '  → C 端结算页会提示「部分商品未关联门店，暂时无法下单」。'
          + ' 已按 XZ_AUTO_REPAIR_COMMUNITY=false 跳过自动修补，请执行：node tools/repair_community_data.js --apply',
      };
    }
    return { status: 'repaired', message: '已自动补齐社区电商基础数据：' + describe(out.plan, out.result) };
  }).catch(function (e) {
    return { status: 'error', message: '社区电商数据自检失败（不影响启动）：' + (e && e.message) };
  });
}

module.exports = {
  AUTO_REPAIR: AUTO_REPAIR,
  COMMUNITY_GOODS_ID_FROM: COMMUNITY_GOODS_ID_FROM,
  COMMUNITY_SERVICES: COMMUNITY_SERVICES,
  plan: plan,
  apply: apply,
  describe: describe,
  runRepair: runRepair,
  ensureData: ensureData,
};
