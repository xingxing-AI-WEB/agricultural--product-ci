/**
 * 商家数据域（商家端 v1）
 *
 * 背景：admin 原本只有「平台运营」一种视角。AU（商家）角色虽然早就建了，
 * 但没有任何字段表达「这个账号属于哪家店」，于是商家登录后
 *   - 商品列表返回全平台 27 个商品（能看、能改别人家的货）
 *   - 订单列表返回全部订单
 * 这不是缺页面，是归属链路断了。本模块负责把这条链接上。
 *
 * 归属只有两个来源，不引入第三套模型：
 *   adminUsers[].shopId    → 门店商家（shops 表，社区店/便利店/直供点）
 *   adminUsers[].farmerId  → 助残农户（farmers 表，一个账号只能经营一家）
 *
 * 三条硬规则：
 *   1. 判定「是不是商家」看角色码与归属字段，不看账号名 —— 账号名是数据，不是契约。
 *   2. 商家角色但没绑定门店 = 未开通，一律返回空数据 + 明确错误，
 *      绝不能因为「读不到 shopId」就退化成平台视角（那是越权，不是降级）。
 *   3. 越权访问他人资源返回 404 而不是 403：403 会告诉对方「这个 id 存在」。
 */

const MERCHANT_ROLE = 'AU';

function idsOf(admin) {
  return {
    shopId: Number((admin && admin.shopId) || 0),
    farmerId: Number((admin && admin.farmerId) || 0),
  };
}

/**
 * 是否按商家视角处理。
 * 只要角色是 AU，或账号上挂了归属，就按商家处理。
 */
function isMerchantAdmin(admin) {
  if (!admin) return false;
  if ((admin.roleCodes || []).indexOf(MERCHANT_ROLE) > -1) return true;
  const ids = idsOf(admin);
  return ids.shopId > 0 || ids.farmerId > 0;
}

/**
 * 解析商家上下文。
 * kind: 'shop' | 'farmer' | 'unbound' | 'platform'
 *   unbound  = 是商家角色但没绑定门店（运营漏配，必须显式报错）
 *   platform = 平台运营视角，不做数据域限制
 */
function merchantOf(d, admin) {
  if (!admin) return { kind: 'platform', shopId: 0, farmerId: 0, name: '' };
  const ids = idsOf(admin);

  if (!isMerchantAdmin(admin)) {
    return { kind: 'platform', shopId: 0, farmerId: 0, name: '', isMerchant: false };
  }

  if (!ids.shopId && !ids.farmerId) {
    return { kind: 'unbound', shopId: 0, farmerId: 0, name: '', isMerchant: true };
  }

  const shop = ids.shopId
    ? (d.shops || []).filter(function (s) { return Number(s.shopId) === ids.shopId; })[0]
    : null;
  const farmer = ids.farmerId
    ? (d.farmers || []).filter(function (f) { return Number(f.farmerId) === ids.farmerId; })[0]
    : null;

  if (ids.shopId && !shop) {
    // 门店被删除后账号还在：同样按未绑定处理，不让它掉回平台视角
    return { kind: 'unbound', shopId: ids.shopId, farmerId: ids.farmerId, name: '', isMerchant: true };
  }

  return {
    kind: ids.shopId ? 'shop' : 'farmer',
    shopId: ids.shopId,
    farmerId: ids.farmerId,
    shop: shop,
    farmer: farmer,
    name: (shop && shop.name) || (farmer && farmer.name) || '',
    isMerchant: true,
  };
}

/** 商家上下文 → 下发给前端的精简结构（不放手机号等敏感字段） */
function briefOf(m) {
  return {
    isMerchant: m.kind === 'shop' || m.kind === 'farmer' || m.kind === 'unbound',
    kind: m.kind,
    shopId: m.shopId || 0,
    farmerId: m.farmerId || 0,
    name: m.name || '',
    shopType: (m.shop && m.shop.shopType) || 0,
    address: (m.shop && m.shop.address) || '',
    status: (m.shop && m.shop.status) || 1,
  };
}

/** 商品是否归本商家 */
function ownsGoods(m, g) {
  if (!g) return false;
  if (m.kind === 'shop') {
    // 门店商家：自营商品按 shopId 归属；帮农户代销的商品不归它管
    return Number(g.shopId) === Number(m.shopId);
  }
  if (m.kind === 'farmer') {
    return Number(g.farmerId) === Number(m.farmerId);
  }
  return true;
}

/** 商家可见商品（列表用，顺序/分页由调用方处理） */
function filterGoods(m, list) {
  if (m.kind === 'platform') return list;
  if (m.kind === 'unbound') return [];
  return list.filter(function (g) { return ownsGoods(m, g); });
}

/** 订单是否归本商家：门店按 o.shopId，农户按订单行里的 farmerId */
function ownsOrder(m, o) {
  if (!o) return false;
  if (m.kind === 'shop') {
    if (Number(o.shopId) === Number(m.shopId)) return true;
    return (o.items || []).some(function (it) { return Number(it.shopId) === Number(m.shopId); });
  }
  if (m.kind === 'farmer') {
    return (o.items || []).some(function (it) { return Number(it.farmerId) === Number(m.farmerId); });
  }
  return true;
}

function filterOrders(m, list) {
  if (m.kind === 'platform') return list;
  if (m.kind === 'unbound') return [];
  return list.filter(function (o) { return ownsOrder(m, o); });
}

/**
 * 商家可见的订单行。
 * 农户商家只看得到自己那几行商品，别人的商品名/价格不能跟着订单一起透出去。
 */
function orderItemsFor(m, o) {
  const items = (o.items || []).slice();
  if (m.kind === 'platform') return items;
  if (m.kind === 'shop') {
    return items.filter(function (it) {
      return Number(it.shopId) === Number(m.shopId) || !Number(it.shopId);
    });
  }
  return items.filter(function (it) { return Number(it.farmerId) === Number(m.farmerId); });
}

/** 写操作前的归属校验：不归你 = 不存在 */
function assertOwnsGoods(m, g, bizError) {
  if (!g) throw bizError(40004, '商品不存在');
  if (m.kind === 'platform') return g;
  if (m.kind === 'unbound') throw bizError(40304, '账号未绑定门店，请联系平台开通后再操作');
  if (!ownsGoods(m, g)) throw bizError(40004, '商品不存在');
  return g;
}

/**
 * 商家 → 助残农户档案
 *
 * 平台口径是「商家 = 助残农户」：一家店就是一位农户的直供点，
 * 所以爱心值 / 定向捐赠 / 勋章这些农户域数据，对两类商家都要能取到。
 *
 * 归属来源按优先级：
 *   1. 农户账号（adminUsers.farmerId）→ 直接就是它
 *   2. 门店显式挂了 farmerId        → 用它
 *   3. 门店没挂 → 按本店商品的 farmerId 出现次数取最多的一位
 *      （历史数据只有 goods.farmerId，没有 shop.farmerId，这一步是兜底）
 * 都没有则返回 null：调用方要给「未关联农户」的明确空态，不能编造数据。
 */
function farmerOf(d, m) {
  if (!m) return null;
  if (m.kind === 'farmer') return m.farmer || null;
  if (m.kind !== 'shop' || !m.shopId) return null;

  const shopId = Number(m.shopId);
  const shop = m.shop || (d.shops || []).filter(function (s) { return Number(s.shopId) === shopId; })[0];

  const explicit = Number((shop && shop.farmerId) || 0);
  if (explicit) {
    return (d.farmers || []).filter(function (f) { return Number(f.farmerId) === explicit; })[0] || null;
  }

  const counts = {};
  (d.goods || []).forEach(function (g) {
    if (Number(g.shopId) !== shopId) return;
    const fid = Number(g.farmerId || 0);
    if (!fid) return;
    counts[fid] = (counts[fid] || 0) + 1;
  });
  const best = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; })[0];
  if (!best) return null;
  return (d.farmers || []).filter(function (f) { return Number(f.farmerId) === Number(best); })[0] || null;
}

module.exports = {
  MERCHANT_ROLE,
  isMerchantAdmin,
  merchantOf,
  briefOf,
  ownsGoods,
  filterGoods,
  ownsOrder,
  filterOrders,
  orderItemsFor,
  assertOwnsGoods,
  farmerOf,
};
