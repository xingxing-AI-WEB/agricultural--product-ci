/** 商品管理（/admin/goods/*、/admin/upload/image） */

const adminRules = require('../../adminRules');
const merchantScope = require('../../merchantScope');
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）
const regionUtil = require('../../regionText');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

const CATEGORIES = [
  { categoryKey: 'veg', name: '时令蔬菜' },
  { categoryKey: 'fruit', name: '新鲜水果' },
  { categoryKey: 'grain', name: '生态粮油' },
  { categoryKey: 'egg', name: '散养禽蛋' },
  { categoryKey: 'dry', name: '山野干货' },
  { categoryKey: 'honey', name: '天然蜂蜜' },
  { categoryKey: 'hand', name: '竹编手作' },
];

const SPEC_TEMPLATES = [
  { name: '重量规格', values: ['250g', '500g', '1kg', '3斤装', '5斤装', '5kg', '10kg'] },
  { name: '包装规格', values: ['散装', '礼盒装', '家庭装'] },
  { name: '手作尺寸', values: ['小号', '中号', '大号'] },
];

/**
 * 按规格重建 SKU（同规格同价，Q3）；C 端按 skuId 加购，因此 id 规则保持一致。
 *
 * 显式传入 skus（[{ spec, priceFen, stock }]）时**逐行落库，不再均摊** ——
 * 均摊是「多规格两处填写、数据冗余」的服务端根源：运营在规格表里填的价/库存
 * 会被顶层 stock/specs.length 覆盖掉。
 *
 * 没传 skus 时保持老行为（按顶层价/库存均摊），兼容既有脚本与旧前端。
 */
function rebuildSkus(g, specs, priceFen, stock, explicitSkus) {
  const per = specs.length ? Math.max(0, Math.round(stock / specs.length)) : stock;
  g.specs = specs;

  if (Array.isArray(explicitSkus) && explicitSkus.length) {
    const bySpec = {};
    explicitSkus.forEach(function (s) {
      if (!s || !s.spec) return;
      bySpec[String(s.spec)] = {
        price: Math.max(0, num(s.priceFen, 0)),
        stock: Math.max(0, Math.round(num(s.stock, 0))),
      };
    });
    g.skus = specs.map(function (spec, i) {
      const hit = bySpec[spec] || {};
      return {
        skuId: g.goodsId * 100 + i + 1,
        goodsId: g.goodsId,
        specName: spec,
        price: Number.isFinite(hit.price) ? hit.price : priceFen,
        stock: Number.isFinite(hit.stock) ? hit.stock : per,
        soldCount: g.skus[i] ? g.skus[i].soldCount : 0,
      };
    });
    return;
  }

  g.skus = specs.map(function (spec, i) {
    return {
      skuId: g.goodsId * 100 + i + 1,
      goodsId: g.goodsId,
      specName: spec,
      price: priceFen,
      stock: per,
      soldCount: g.skus[i] ? g.skus[i].soldCount : 0,
    };
  });
}

module.exports = {
  'GET /api/admin/goods/categories': {
    auth: 'admin',
    handle: function () {
      return CATEGORIES;
    },
  },

  'GET /api/admin/goods/spec-templates': {
    auth: 'admin',
    handle: function () {
      return SPEC_TEMPLATES;
    },
  },

  'GET /api/admin/goods/list': {
    auth: 'admin',
    perm: 'goods:goods:view',
    handle: function (ctx) {
      // 商家视角：先按归属收窄，再做筛选。
      // 顺序不能反 —— 先筛选再收窄，分页总数会把别人家的商品也算进去。
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      let list = merchantScope.filterGoods(m, ctx.d.goods.slice());
      const categoryKey = str(ctx.q.categoryKey);
      const status = ctx.q.status;
      const keyword = str(ctx.q.keyword).trim();
      const farmerId = ctx.q.farmerId;
      if (categoryKey && categoryKey !== 'all') {
        list = list.filter(function (g) { return g.categoryKey === categoryKey; });
      }
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter(function (g) { return String(g.status) === String(num(status)); });
      }
      // 农户筛选：farmerId=0 表示纯商家自营商品（无挂农户）
      if (farmerId !== undefined && farmerId !== '' && farmerId !== null && farmerId !== 'all') {
        const fid = num(farmerId);
        list = list.filter(function (g) { return Number(g.farmerId) === fid; });
      }
      if (keyword) {
        list = list.filter(function (g) {
          return g.name.indexOf(keyword) > -1 || String(g.farmerName).indexOf(keyword) > -1;
        });
      }
      list.sort(function (a, b) { return b.goodsId - a.goodsId; });
      const page = require('../../rules').paginate(list.map(function (g) {
        return adminRules.adminGoodsRow(g, ctx.d);
      }), ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
      return page;
    },
  },

  'GET /api/admin/goods/detail': {
    auth: 'admin',
    // 详情含成本/供货价等字段，权限码必须跟列表一致；
    // 非商家账号被判为 platform、数据域不收窄，光靠 assertOwnsGoods 挡不住。
    perm: 'goods:goods:view',
    handle: function (ctx) {
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      const g = ctx.d.goods.filter(function (x) { return x.goodsId === num(ctx.q.goodsId); })[0];
      // 不归本商家时按「不存在」返回：403 等于告诉对方这个 id 真实存在
      merchantScope.assertOwnsGoods(m, g, bizError);
      return adminRules.adminGoodsDetail(g, ctx.d);
    },
  },

  'POST /api/admin/goods/save': {
    auth: 'admin',
    perm: 'goods:goods:save',
    handle: function (ctx) {
      const p = ctx.q;
      const id = num(p.id, 0);
      const specs = Array.isArray(p.specs) && p.specs.length ? p.specs : ['默认'];
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      const isMerchant = m.kind === 'shop' || m.kind === 'farmer';

      /*
       * 入参校验（需求1）：提示语一律中文。
       * 原来这里什么都不校验，categoryKey 缺失会静默落成 'veg'、priceFen 缺失落 0，
       * 运营端只看到「保存成功」却拿到一件没价没分类的商品。
       */
      const categoryKey = str(p.categoryKey).trim();
      if (!categoryKey) throw bizError(40002, '请选择商品分类');
      if (!CATEGORIES.some(function (c) { return c.categoryKey === categoryKey; })) {
        throw bizError(40002, '请选择商品分类');
      }
      if (!str(p.name).trim()) throw bizError(40002, '请填写商品名称');

      // 显式 SKU（多规格逐行）：校验每行，不许出现 0 价 / 负库存
      const explicitSkus = Array.isArray(p.skus) && p.skus.length ? p.skus : null;
      if (explicitSkus) {
        const bad = explicitSkus.filter(function (s) {
          return !s || !s.spec || !(num(s.priceFen, 0) > 0) || num(s.stock, 0) < 0;
        })[0];
        if (bad) throw bizError(40002, '请填写每个规格的价格与库存（价格须大于 0，库存不能为负）');
        /*
         * spec 集合必须与 p.specs 对齐：否则 rebuildSkus 按 specs 建行时会漏掉
         * 「specs 里没有的 spec」，导致顶层汇总（min 价 / sum 库存）与实际落库的 skus 分叉。
         */
        const specSet = {};
        specs.forEach(function (sp) { specSet[String(sp)] = 1; });
        const unknown = explicitSkus.filter(function (s) { return !specSet[String(s.spec)]; })[0];
        if (unknown) {
          throw bizError(40002, '规格「' + String(unknown.spec) + '」不在规格模板里，请先添加规格再填写');
        }
      } else if (!(num(p.priceFen, 0) > 0)) {
        throw bizError(40002, '请填写商品售价');
      }
      if (num(p.stock, 0) < 0) throw bizError(40002, '库存不能为负数');

      // 商家角色但没绑定门店：属于运营漏配，不是「降级成平台视角」。
      // 放过去就等于让一个没有归属的账号能操作全平台商品。
      if (m.kind === 'unbound') {
        throw bizError(40304, '账号还没绑定门店，请联系平台开通后再上货');
      }

      // 商家不能自己指定归属：服务端强制写自己那份，前端传什么都不认
      const farmerName = isMerchant ? '' : str(p.farmerName);
      const farmer = isMerchant ? null : ctx.d.farmers.filter(function (f) { return f.name === farmerName; })[0];

      /**
       * 助残标识只有两类主体能打：已认证助残农户，或平台代农户上架。
       * 普通门店（水果店 / 便利店 / 自提点）打「助残直供」属于虚假公益标识，
       * 既是合规红线，也会让 C 端助残专区的公益承诺失真。
       */
      const canCharityTag = isMerchant ? m.kind === 'farmer' : true;

      if (id) {
        const g = ctx.d.goods.filter(function (x) { return x.goodsId === id; })[0];
        merchantScope.assertOwnsGoods(m, g, bizError);

        // 农户商品由运营代维护：需独立「代改」权限，且必须写原因，便于农户侧追溯。
        // 商家改自己的货不算代改 —— 这条校验原本无条件生效，是商家上不了货的直接原因之一。
        const ownerFarmerId = farmer ? farmer.farmerId : g.farmerId;
        const onBehalf = !isMerchant && !!ownerFarmerId;
        const reason = onBehalf ? str(p.onBehalfReason).trim() : '';
        if (onBehalf) {
          if (!adminRules.hasPermission(ctx.d, ctx.admin, 'goods:goods:onbehalf')) {
            throw bizError(40303, '编辑农户商品需要「代改」权限，请联系管理员授权');
          }
          if (reason.length < 4) {
            throw bizError(40066, '代改农户商品必须填写原因（至少 4 个字）');
          }
        }

        const before = { name: g.name, price: g.price, stock: g.stock, status: g.status };
        g.name = str(p.name, g.name);
        g.categoryKey = str(p.categoryKey, g.categoryKey);
        g.categoryId = g.categoryKey;
        if (isMerchant) {
          // 归属不可变：商家换不了店，农户也挂不到别人名下
          g.shopId = m.shopId || 0;
          if (m.kind === 'farmer') {
            g.farmerId = m.farmerId;
            g.farmerName = m.name;
            g.farmerRegion = regionUtil.dedupeRegionText((m.farmer && m.farmer.regionFull) || g.farmerRegion || '');
          }
        } else if (farmer) {
          g.farmerId = farmer.farmerId;
          g.farmerName = farmer.name;
          g.farmerRegion = regionUtil.dedupeRegionText(farmer.regionFull || '');
          g.farmerDisability = farmer.disabilityType;
          g.farmerBusiness = farmer.businessType;
        }
        g.price = explicitSkus
          ? Math.min.apply(null, explicitSkus.map(function (s) { return num(s.priceFen, 0); }))
          : num(p.priceFen, g.price);
        g.stock = explicitSkus
          ? explicitSkus.reduce(function (sum, s) { return sum + Math.max(0, Math.round(num(s.stock, 0))); }, 0)
          : num(p.stock, g.stock);
        g.weightG = Math.max(0, num(p.weightG, g.weightG || 0));
        if (canCharityTag) {
          g.isHandmade = p.isHandmade ? 1 : 0;
          g.isCharity = p.isHandmade ? 0 : 1;
          g.tags = g.isHandmade ? ['助残手作', '乡村振兴', '产地直发'] : ['助残直供', '乡村振兴', '产地直发'];
        } else {
          g.isHandmade = 0;
          g.isCharity = 0;
          g.tags = ['产地直发'];
        }
        // 描述与主图原来编辑时改不了（商家要换图只能找运营），这里补齐
        if (str(p.description)) g.desc = str(p.description);
        if (str(p.image)) {
          g.mainImage = str(p.image);
          g.images = [str(p.image)];
        }
        rebuildSkus(g, specs, g.price, g.stock, explicitSkus);
        adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', onBehalf ? '代改' : '编辑', String(id), g.name, before, {
          name: g.name, price: g.price, stock: g.stock, status: g.status,
          onBehalf: onBehalf, reason: reason,
        });
        // 代改必须让农户知道：写一条 C 端站内信（无绑定用户时 push 内部会跳过）
        if (onBehalf) {
          const self = ctx.d.farmerSelf;
          const uid = self && Number(self.farmerId) === Number(ownerFarmerId) ? self.userId : 0;
          require('../../notify').push(
            ctx.d, uid, 'order', '商品信息已由运营调整',
            '「' + g.name + '」由运营代你修改：' + reason + '。如有疑问可在消息中心联系客服。'
          );
        }
        ctx.save();
        return adminRules.adminGoodsRow(g, ctx.d);
      }

      /**
       * 新 id 取「seq 与实际最大 id」的较大者再 +1。
       *
       * 只用 seq 会撞车：库里 seq.goods 曾经落后于真实最大 id（种子数据没同步），
       * 结果新商品拿到一个已存在的 id —— 商家上货后 C 端详情却打开别人的商品，
       * 而且订单/购物车按 goodsId 引用，串号之后连售后都对不上账。
       */
      const maxExisting = ctx.d.goods.reduce(function (mx, g) {
        return Math.max(mx, Number(g.goodsId) || 0);
      }, 0);
      ctx.d.seq.goods = Math.max(Number(ctx.d.seq.goods) || 0, maxExisting) + 1;
      const newId = ctx.d.seq.goods;
      const catName = adminRules.CATEGORY_NAMES[str(p.categoryKey, 'veg')] || '';
      const image = str(p.image) || adminRules.placeholder(str(p.name, '商品').slice(0, 4), '#3E8E5F');
      const g = {
        goodsId: newId,
        name: str(p.name, '未命名商品'),
        categoryId: str(p.categoryKey, 'veg'),
        categoryKey: str(p.categoryKey, 'veg'),
        // 商家自营商品归属自己；平台建的商品按所选农户（不再默认挂到农户 1 名下）
        shopId: isMerchant ? (m.shopId || 0) : num(p.shopId, 0),
        farmerId: isMerchant ? (m.farmerId || 0) : (farmer ? farmer.farmerId : 0),
        farmerName: isMerchant ? (m.kind === 'farmer' ? m.name : '') : (farmer ? farmer.name : ''),
        farmerRegion: regionUtil.dedupeRegionText(isMerchant ? ((m.farmer && m.farmer.regionFull) || '') : (farmer ? farmer.regionFull : '')),
        price: explicitSkus
          ? Math.min.apply(null, explicitSkus.map(function (s) { return num(s.priceFen, 0); }))
          : num(p.priceFen, 0),
        originPrice: num(p.originPriceFen, 0) || num(p.priceFen, 0),
        mainImage: image,
        images: [image],
        tags: canCharityTag
          ? [p.isHandmade ? '助残手作' : '助残直供', '乡村振兴', '产地直发']
          : ['产地直发'],
        isCharity: canCharityTag && !p.isHandmade ? 1 : 0,
        isHandmade: canCharityTag && p.isHandmade ? 1 : 0,
        soldCount: 0,
        soldText: '月销0',
        stock: explicitSkus
          ? explicitSkus.reduce(function (sum, s) { return sum + Math.max(0, Math.round(num(s.stock, 0))); }, 0)
          : num(p.stock, 0),
        weightG: Math.max(0, num(p.weightG, 0)),
        status: 0,
        sort: 100 - newId,
        // 批次 4 口径：全国快递发货
        services: ['全国快递', '坏果包赔'],
        desc: str(p.description) || (canCharityTag
          ? (catName + ' · 助残直供，订单收益直达农户。')
          : (catName + ' · 本店自营，当日备货。')),
        specs: [],
        skus: [],
      };
      rebuildSkus(g, specs, g.price, g.stock, explicitSkus);
      ctx.d.goods.unshift(g);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', '新增', String(newId), g.name, {}, {
        name: g.name, shopId: g.shopId, merchant: m.kind,
      });
      ctx.save();
      return adminRules.adminGoodsRow(g, ctx.d);
    },
  },

  'POST /api/admin/goods/status': {
    auth: 'admin',
    perm: 'goods:goods:status',
    handle: function (ctx) {
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      const g = ctx.d.goods.filter(function (x) { return x.goodsId === num(ctx.q.goodsId); })[0];
      merchantScope.assertOwnsGoods(m, g, bizError);
      // 商家上架前必须过基本校验：没图没价就上架，C 端会看到一张空卡
      if (num(ctx.q.status) === 1) {
        if (!g.mainImage) throw bizError(40030, '商品还没有主图，不能上架');
        if (Number(g.price) <= 0) throw bizError(40030, '商品售价必须大于 0 才能上架');
        if (Number(g.stock) <= 0) throw bizError(40030, '库存为 0，补货后再上架');
      }
      const before = { status: g.status };
      g.status = num(ctx.q.status) === 1 ? 1 : 0;
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', g.status === 1 ? '上架' : '下架',
        String(g.goodsId), g.name, before, { status: g.status });
      ctx.save();
      return adminRules.adminGoodsRow(g, ctx.d);
    },
  },

  /**
   * 批量上下架：商家一次改一批，比逐个点省事。
   * 逐条校验归属，任意一条不归自己就整体失败 —— 不做「跳过失败项」，
   * 否则商家会以为 12 件都上架了，实际只成功 8 件。
   */
  'POST /api/admin/goods/batch-status': {
    auth: 'admin',
    perm: 'goods:goods:status',
    handle: function (ctx) {
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      const ids = Array.isArray(ctx.q.ids) ? ctx.q.ids.map(Number) : [];
      const status = num(ctx.q.status) === 1 ? 1 : 0;
      if (!ids.length) throw bizError(40030, '请先选择商品');
      if (ids.length > 100) throw bizError(40030, '单次最多处理 100 件商品');
      const rows = ids.map(function (id) {
        const g = ctx.d.goods.filter(function (x) { return x.goodsId === id; })[0];
        merchantScope.assertOwnsGoods(m, g, bizError);
        return g;
      });
      if (status === 1) {
        const bad = rows.filter(function (g) {
          return !g.mainImage || Number(g.price) <= 0 || Number(g.stock) <= 0;
        })[0];
        if (bad) throw bizError(40030, '「' + bad.name + '」缺主图 / 售价 / 库存，不能上架');
      }
      rows.forEach(function (g) {
        const before = { status: g.status };
        g.status = status;
        adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', status === 1 ? '批量上架' : '批量下架',
          String(g.goodsId), g.name, before, { status: status });
      });
      ctx.save();
      return { ok: true, count: rows.length, status: status };
    },
  },

  /**
   * 删除商品：只允许删「自己店的 + 已下架 + 从未卖出」的商品。
   * 卖出过的必须留着 —— 订单、售后、农户分账都按 goodsId 追溯，
   * 删掉之后历史订单点进去就是一片空白。
   */
  'POST /api/admin/goods/delete': {
    auth: 'admin',
    perm: 'goods:goods:save',
    handle: function (ctx) {
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      const id = num(ctx.q.goodsId);
      const g = ctx.d.goods.filter(function (x) { return x.goodsId === id; })[0];
      merchantScope.assertOwnsGoods(m, g, bizError);
      if (Number(g.status) === 1) throw bizError(40030, '请先下架再删除');
      const used = ctx.d.orders.some(function (o) {
        return (o.items || []).some(function (it) { return Number(it.goodsId) === id; });
      });
      if (used) throw bizError(40030, '这件商品有历史订单，不能删除；如需停售请保持下架');
      const idx = ctx.d.goods.indexOf(g);
      ctx.d.goods.splice(idx, 1);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', '删除', String(id), g.name,
        { name: g.name }, { deleted: true });
      ctx.save();
      return { ok: true, goodsId: id };
    },
  },

  'POST /api/admin/upload/image': {
    auth: 'admin',
    handle: function (ctx) {
      // 演示环境不做真实上传：返回内联占位图；生产对接 OSS 直传（见 server/README）
      return { url: adminRules.placeholder(str(ctx.q.name, '已上传'), '#3E8E5F', 400, 400) };
    },
  },
};
