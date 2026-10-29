/** 商品管理（/admin/goods/*、/admin/upload/image） */

const adminRules = require('../../adminRules');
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

/** 按规格重建 SKU（同规格同价，Q3）；C 端按 skuId 加购，因此 id 规则保持一致 */
function rebuildSkus(g, specs, priceFen, stock) {
  const per = specs.length ? Math.max(0, Math.round(stock / specs.length)) : stock;
  g.specs = specs;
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
      let list = ctx.d.goods.slice();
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
    handle: function (ctx) {
      const g = ctx.d.goods.filter(function (x) { return x.goodsId === num(ctx.q.goodsId); })[0];
      if (!g) throw bizError(40004, '商品不存在');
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
      const farmerName = str(p.farmerName);
      const farmer = ctx.d.farmers.filter(function (f) { return f.name === farmerName; })[0];

      if (id) {
        const g = ctx.d.goods.filter(function (x) { return x.goodsId === id; })[0];
        if (!g) throw bizError(40004, '商品不存在');

        // 农户商品由运营代维护：需独立「代改」权限，且必须写原因，便于农户侧追溯
        const ownerFarmerId = farmer ? farmer.farmerId : g.farmerId;
        const onBehalf = !!ownerFarmerId;
        const reason = str(p.onBehalfReason).trim();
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
        if (farmer) {
          g.farmerId = farmer.farmerId;
          g.farmerName = farmer.name;
          g.farmerRegion = farmer.regionFull;
          g.farmerDisability = farmer.disabilityType;
          g.farmerBusiness = farmer.businessType;
        }
        g.price = num(p.priceFen, g.price);
        g.stock = num(p.stock, g.stock);
        g.weightG = Math.max(0, num(p.weightG, g.weightG || 0));
        g.isHandmade = p.isHandmade ? 1 : 0;
        g.isCharity = p.isHandmade ? 0 : 1;
        g.tags = g.isHandmade ? ['助残手作', '乡村振兴', '产地直发'] : ['助残直供', '乡村振兴', '产地直发'];
        rebuildSkus(g, specs, g.price, g.stock);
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

      ctx.d.seq.goods += 1;
      const newId = ctx.d.seq.goods;
      const catName = adminRules.CATEGORY_NAMES[str(p.categoryKey, 'veg')] || '';
      const g = {
        goodsId: newId,
        name: str(p.name, '未命名商品'),
        categoryId: str(p.categoryKey, 'veg'),
        categoryKey: str(p.categoryKey, 'veg'),
        farmerId: farmer ? farmer.farmerId : 1,
        farmerName: farmerName || (farmer ? farmer.name : ''),
        farmerRegion: farmer ? farmer.regionFull : '',
        price: num(p.priceFen, 0),
        originPrice: num(p.originPriceFen, 0) || num(p.priceFen, 0),
        mainImage: str(p.image) || adminRules.placeholder(str(p.name, '商品').slice(0, 4), '#3E8E5F'),
        images: [str(p.image) || adminRules.placeholder(str(p.name, '商品').slice(0, 4), '#3E8E5F')],
        tags: p.isHandmade ? ['助残手作', '乡村振兴', '产地直发'] : ['助残直供', '乡村振兴', '产地直发'],
        isCharity: p.isHandmade ? 0 : 1,
        isHandmade: p.isHandmade ? 1 : 0,
        soldCount: 0,
        soldText: '月销0',
        stock: num(p.stock, 0),
        weightG: Math.max(0, num(p.weightG, 0)),
        status: 0,
        sort: 100 - newId,
        // 批次 4 口径：全国快递发货
        services: ['全国快递', '坏果包赔'],
        desc: str(p.description) || (catName + ' · 助残直供，订单收益直达农户。'),
        specs: [],
        skus: [],
      };
      rebuildSkus(g, specs, g.price, g.stock);
      ctx.d.goods.unshift(g);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', '新增', String(newId), g.name, {}, { name: g.name });
      ctx.save();
      return adminRules.adminGoodsRow(g, ctx.d);
    },
  },

  'POST /api/admin/goods/status': {
    auth: 'admin',
    perm: 'goods:goods:status',
    handle: function (ctx) {
      const g = ctx.d.goods.filter(function (x) { return x.goodsId === num(ctx.q.goodsId); })[0];
      if (!g) throw bizError(40004, '商品不存在');
      const before = { status: g.status };
      g.status = num(ctx.q.status) === 1 ? 1 : 0;
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', g.status === 1 ? '上架' : '下架',
        String(g.goodsId), g.name, before, { status: g.status });
      ctx.save();
      return adminRules.adminGoodsRow(g, ctx.d);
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
