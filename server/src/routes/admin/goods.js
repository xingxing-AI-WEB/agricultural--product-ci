/** 商品管理（/admin/goods/*、/admin/upload/image） */

const adminRules = require('../../adminRules');
const merchantScope = require('../../merchantScope');
const upload = require('../../upload');
const oss = require('../../oss');
const ossMultipart = require('../../ossMultipart');
const uploadLimits = require('../../uploadLimits');
const goodsSku = require('../../goodsSku');
const productCatalog = require('../../productCatalog');
const farmerQualifications = require('../../farmerQualifications');
const goodsVideoProcessor = require('../../goodsVideoProcessor');
const goodsMedia = require('../../goodsMedia');
const goodsModeration = require('../../goodsModeration');
const goodsValidation = require('../../goodsValidation');
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」），并入自 d-wip
const regionUtil = require('../../regionText');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

const CATEGORIES = productCatalog.CATEGORIES;
const GOODS_TYPES = productCatalog.NATURES;
const LICENSE_TYPES = productCatalog.licenseTypes();

const SPEC_TEMPLATES = [
  { name: '重量规格', values: ['250g', '500g', '1kg', '3斤装', '5斤装', '5kg', '10kg'] },
  { name: '包装规格', values: ['散装', '礼盒装', '家庭装'] },
  { name: '手作尺寸', values: ['小号', '中号', '大号'] },
];

function nextBindingId(d) {
  const max = (d.goodsQualificationBindings || []).reduce(function (m, row) {
    return Math.max(m, Number(row.id) || 0);
  }, 0);
  if (!d.seq) d.seq = {};
  d.seq.goodsQualificationBinding = Math.max(Number(d.seq.goodsQualificationBinding || 0), max) + 1;
  return d.seq.goodsQualificationBinding;
}

function bindQualification(d, goodsId, qualificationId, sourceType) {
  if (!goodsId || !qualificationId) return;
  if (!d.goodsQualificationBindings) d.goodsQualificationBindings = [];
  const exists = d.goodsQualificationBindings.filter(function (row) {
    return Number(row.goodsId) === Number(goodsId) &&
      Number(row.qualificationId) === Number(qualificationId);
  })[0];
  if (exists) return exists;
  const row = {
    id: nextBindingId(d),
    goodsId: Number(goodsId),
    qualificationId: Number(qualificationId),
    sourceType: sourceType || 'farmer',
    createTime: require('../../util').formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  };
  d.goodsQualificationBindings.push(row);
  return row;
}

function qualificationTypeLabel(typeCode) {
  return (LICENSE_TYPES.filter(function (row) { return row.key === typeCode; })[0] || {}).name || '';
}

/**
 * 把商品上的 skus 同步到扁平 `d.skus`。
 * JSON 驱动按整份文件存，SKU 只在 d.skus 里；只写 g.skus 会在下一次读取时被
 * relinkSkus 覆盖成空数组 —— 表现为「商品上架了但点进去没有规格」。
 */
/**
 * 按规格重建 SKU。
 *
 * 有 skuRows（运营端逐 SKU 编辑）时优先用行级价格/库存：
 * 之前只按商品级 price/stock 重建，运营改完 SKU 价格保存后被静默覆盖。
 * skuId 按规格名继承，新增规格才分配新 id —— 购物车/订单按 skuId 引用，
 * 不能因为调换规格顺序就复用旧 id 给新规格。
 */
/**
 * 商品状态变化通知商家（上架/下架/复核通过）。
 * 接收人包含店主、农户本人和绑定商家后台账号，避免只发运营消息。
 */
function notifyGoodsMerchant(d, goods, title, content, keyPrefix) {
  const ids = goodsModeration.merchantUserIdsOfGoods(d, goods);
  const prefix = String(keyPrefix || '');
  ids.forEach(function (uid) {
    const opts = { scope: 'merchant' };
    if (prefix) opts.noticeKey = prefix + ':' + uid;
    require('../../notify').push(d, uid, 'goods', title, content, opts);
  });
  return ids.length;
}

module.exports = {
  'GET /api/admin/goods/categories': {
    auth: 'admin',
    handle: function () {
      return CATEGORIES;
    },
  },

  /** 商品表单选项：分类 / 商品性质 / 资质类型 + 加工食品开关 */
  'GET /api/admin/goods/options': {
    auth: 'admin',
    handle: function (ctx) {
      const cfg = require('../../settlementConfig').effective(ctx.d, {}).config;
      return {
        categories: CATEGORIES,
        goodsTypes: GOODS_TYPES,
        licenseTypes: LICENSE_TYPES,
        categoriesByNature: GOODS_TYPES.reduce(function (out, nature) {
          out[nature.code] = productCatalog.categoriesFor(nature.code);
          return out;
        }, {}),
        allowProcessedFood: Number(cfg.allowProcessedFood) === 1,
      };
    },
  },

  'GET /api/admin/goods/qualification-context': {
    auth: 'admin',
    perm: 'goods:goods:view',
    handle: function (ctx) {
      const farmerId = num(ctx.q.farmerId);
      const goodsType = num(ctx.q.goodsType, 1);
      const categoryKey = productCatalog.normalizeCategoryKey(ctx.q.categoryKey);
      const farmer = (ctx.d.farmers || []).filter(function (row) {
        return Number(row.farmerId) === farmerId;
      })[0];
      if (!farmer) throw bizError(40400, '关联农户不存在');
      if (Number(farmer.certStatus) !== 1) throw bizError(40030, '关联农户尚未通过认证');
      const categoryCheck = productCatalog.assertCategoryForNature(categoryKey, goodsType);
      if (!categoryCheck.ok) throw bizError(40030, categoryCheck.message);
      const resolved = farmerQualifications.resolve(ctx.d, farmerId, categoryKey);
      // 原图与认证材料同权限：只有 farmer:material:view 才下发 fileUrl。
      if (!adminRules.hasPermission(ctx.d, ctx.admin, 'farmer:material:view')) {
        resolved.qualifications = (resolved.qualifications || []).map(function (q) {
          return Object.assign({}, q, { fileUrl: '', fileUrlHidden: true });
        });
      }
      if (resolved.reusable) {
        const first = resolved.qualifications[0];
        return Object.assign({}, resolved, {
          farmerQualificationId: first.qualificationId,
          typeCode: first.typeCode,
          typeLabel: qualificationTypeLabel(first.typeCode),
          status: first.status,
          validTo: first.validTo,
          certificateNo: first.certificateNo,
        });
      }
      return resolved;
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
      // 工作台「库存预警」链接：/goods?stock=0 只看已缺货在售商品
      if (String(ctx.q.stock) === '0') {
        list = list.filter(function (g) { return Number(g.stock) <= 0; });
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
      const submittedName = goodsValidation.assertName(p.name, ctx.d);
      const submittedPriceFen = goodsValidation.assertPriceFen(p.priceFen);
      const id = num(p.id, 0);
      const specs = Array.isArray(p.specs) && p.specs.length ? p.specs : ['默认'];
      // 名称 / 简介 / 规格名统一查违禁词（后端第二道防线，前端只是预检）
      goodsValidation.assertGoodsText({
        name: submittedName,
        description: p.description,
        specs: specs,
      }, ctx.d);
      // BUG-006：逐 SKU 独立定价必须逐行合法，不能被 clamp/round 静默改值
      goodsValidation.assertSkuRows(p.skus);
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);

      /*
       * 商品性质与资质（1105 会议）：
       *   1 生鲜/初级：宽松；2 加工食品：必须有许可证/营业执照/合作社证明；
       *   3 工艺品/手作：免资质。
       * 前期 allowProcessedFood=0 时直接禁止新建加工食品，避免上线即出现无证食品。
       */
      const cfg = require('../../settlementConfig').effective(ctx.d, {}).config;
      const goodsType = Math.max(1, Math.min(3, num(p.goodsType, 1)));
      const categoryKey = productCatalog.normalizeCategoryKey(p.categoryKey);
      const categoryCheck = productCatalog.assertCategoryForNature(categoryKey, goodsType);
      if (!categoryCheck.ok) throw bizError(40030, categoryCheck.message);
      const licenseType = str(p.licenseType);
      const licenseUrl = str(p.licenseUrl).slice(0, 512);
      const licenseIssuer = str(p.licenseIssuer).slice(0, 128);
      if (goodsType === 2 && Number(cfg.allowProcessedFood) !== 1) {
        throw bizError(40030, '加工食品暂未开放，当前只支持生鲜/初级农产品与工艺品');
      }
      const isMerchant = m.kind === 'shop' || m.kind === 'farmer';

      /*
       * 显式 SKU（多规格逐行，并入自 d-wip）：每行必须 有 spec + 价格>0 + 库存≥0，
       * 且 spec 必须在 p.specs 里。
       *
       * C 的 goodsValidation.assertSkuRows 已经做了「价格整数分、>0、≤上限」「库存非负整数」
       * 的硬校验（不 clamp），这里只补 D 的两条 D 独有约束：
       *   ① 行必须带 spec（否则 goodsSku.rebuild 按规格名匹配不到，等于白传）；
       *   ② spec 必须属于已选规格模板（否则顶层 min 价/汇总库存会与落库 skus 分叉）。
       * 价格/库存的数值合法性交给 assertSkuRows，避免两套规则打架。
       */
      const explicitSkus = Array.isArray(p.skus) && p.skus.length ? p.skus : null;
      if (explicitSkus) {
        const noSpec = explicitSkus.filter(function (s) {
          return !s || !String(s.spec || s.specName || '').trim();
        })[0];
        if (noSpec) throw bizError(40002, '请填写每个规格的价格与库存（每个规格都必须有规格名）');
        const specSet = {};
        specs.forEach(function (sp) { specSet[String(sp)] = 1; });
        const unknown = explicitSkus.filter(function (s) {
          return !specSet[String(s.spec || s.specName || '')];
        })[0];
        if (unknown) {
          throw bizError(40002, '规格「' + String(unknown.spec || unknown.specName) + '」不在规格模板里，请先添加规格再填写');
        }
      } else if (!(submittedPriceFen > 0)) {
        // 单规格：价格由 goodsValidation.assertPriceFen 保证 > 0，这里只是防御性兜底
        throw bizError(40002, '请填写商品售价');
      }

      // 商家角色但没绑定门店：属于运营漏配，不是「降级成平台视角」。
      // 放过去就等于让一个没有归属的账号能操作全平台商品。
      if (m.kind === 'unbound') {
        throw bizError(40304, '账号还没绑定店铺，请联系平台开通后再上货');
      }

      // 商家不能自己指定归属：服务端强制写自己那份，前端传什么都不认
      const farmerIdInput = p.farmerId !== undefined && p.farmerId !== '' ? num(p.farmerId, 0) : 0;
      const farmerName = isMerchant ? '' : str(p.farmerName);
      let farmer = null;
      if (!isMerchant) {
        if (farmerIdInput) {
          farmer = ctx.d.farmers.filter(function (f) { return Number(f.farmerId) === farmerIdInput; })[0];
        } else if (farmerName) {
          const matched = ctx.d.farmers.filter(function (f) { return f.name === farmerName; });
          if (matched.length > 1) {
            throw bizError(40030, '存在同名农户，请重新选择具体农户后再保存');
          }
          farmer = matched[0] || null;
        }
      }

      /**
       * 商品必须能落到可履约店铺，否则运营能建出卖不掉的商品：
       * shopId=0 → C 端结算无店铺，订单与分账全部挂起。
       * 平台账号按所选农户反查唯一店铺；商家账号固定落到自己的店。
       */
      let ownerShopId = 0;
      if (isMerchant) {
        ownerShopId = m.shopId || 0;
        if (!ownerShopId && m.farmerId) {
          const ownShop = (ctx.d.shops || []).filter(function (s) {
            return Number(s.farmerId) === Number(m.farmerId);
          })[0];
          ownerShopId = ownShop ? Number(ownShop.shopId) : 0;
        }
      } else if (farmer) {
        const farmerShop = (ctx.d.shops || []).filter(function (s) {
          return Number(s.farmerId) === Number(farmer.farmerId);
        })[0];
        ownerShopId = farmerShop ? Number(farmerShop.shopId) : 0;
      }
      if (!ownerShopId && id) {
        const existingGoods = ctx.d.goods.filter(function (g) { return g.goodsId === id; })[0];
        ownerShopId = existingGoods ? Number(existingGoods.shopId || 0) : 0;
      }
      if (!ownerShopId && p.shopId !== undefined) ownerShopId = num(p.shopId, 0);
      if (!ownerShopId) {
        throw bizError(40030, '商品必须关联已完成认证并开店的农户；请先完成农户入驻审核');
      }

      const existingBefore = id
        ? ctx.d.goods.filter(function (row) { return Number(row.goodsId) === id; })[0]
        : null;
      let ownerFarmerId = isMerchant
        ? Number(m.farmerId || (m.farmer && m.farmer.farmerId) || 0)
        : Number((farmer && farmer.farmerId) || (existingBefore && existingBefore.farmerId) || 0);
      let ownerFarmer = (ctx.d.farmers || []).filter(function (row) {
        return Number(row.farmerId) === ownerFarmerId;
      })[0] || null;
      if (!ownerFarmer && isMerchant) ownerFarmer = merchantScope.farmerOf(ctx.d, m);
      if (!ownerFarmerId && ownerFarmer) ownerFarmerId = Number(ownerFarmer.farmerId || 0);
      const charityEligible = !!ownerFarmer && Number(ownerFarmer.certStatus) === 1;
      let qualification = null;
      let qualificationBindingId = 0;
      if (goodsType === 2) {
        if (!ownerFarmer) throw bizError(40030, '加工食品必须关联已认证农户');
        if (Number(ownerFarmer.certStatus) !== 1) {
          throw bizError(40030, '加工食品必须关联已认证农户');
        }
        farmerQualifications.syncFromFarmerMaterials(ctx.d, ownerFarmer);
        const policy = productCatalog.qualificationPolicy(categoryKey);
        const valid = farmerQualifications.listValid(ctx.d, ownerFarmerId, policy.acceptedTypes);
        const requestedId = num(p.farmerQualificationId, 0);
        qualification = requestedId
          ? valid.filter(function (row) { return Number(row.qualificationId) === requestedId; })[0]
          : valid[0];
        if (!qualification) {
          if (!licenseUrl) {
            throw bizError(40030, '该农户没有可复用的有效资质，请上传食品加工相关资质');
          }
          if (!str(p.qualificationValidTo).trim()) {
            throw bizError(40030, '请填写资质有效期');
          }
          if (!productCatalog.isAcceptedQualificationType(licenseType)) {
            throw bizError(40030, '资质类型不符合加工食品要求');
          }
          const mayApprove = adminRules.hasPermission(ctx.d, ctx.admin, 'farmer:farmer:audit');
          qualification = farmerQualifications.saveUploaded(ctx.d, {
            farmerId: ownerFarmerId,
            typeCode: licenseType,
            certificateNo: str(p.qualificationNo),
            issuer: licenseIssuer,
            validFrom: str(p.qualificationValidFrom),
            validTo: str(p.qualificationValidTo),
            fileName: str(p.qualificationFileName || '商品资质'),
            fileUrl: licenseUrl,
            source: 'goods',
          }, {
            status: mayApprove ? farmerQualifications.STATUS.APPROVED : farmerQualifications.STATUS.PENDING,
            reviewedBy: ctx.admin.adminId || 0,
          });
        }
        qualificationBindingId = qualification.qualificationId;
      }

      /**
       * 助残标识只有两类主体能打：已认证助残农户，或平台代农户上架。
       * 普通店铺（水果店 / 便利店 / 自提点）打「助残直供」属于虚假公益标识，
       * 既是合规红线，也会让 C 端助残专区的公益承诺失真。
       */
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
        g.name = submittedName;
        g.categoryKey = categoryKey;
        g.categoryId = g.categoryKey;
        if (isMerchant) {
          // 归属不可变：商家换不了店，农户也挂不到别人名下
          g.shopId = ownerShopId;
          if (m.kind === 'farmer') {
            g.farmerId = m.farmerId;
            g.farmerName = m.name;
            g.farmerRegion = regionUtil.dedupeRegionText((m.farmer && m.farmer.regionFull) || g.farmerRegion || '');
          }
        } else if (farmer) {
          g.shopId = ownerShopId;
          g.farmerId = farmer.farmerId;
          g.farmerName = farmer.name;
          g.farmerRegion = regionUtil.dedupeRegionText(farmer.regionFull || '');
          g.farmerDisability = farmer.disabilityType;
          g.farmerBusiness = farmer.businessType;
        }
        /*
         * 多规格（显式 skus）以规格表为准：售价取最低档、库存求和 ——
         * 与 goodsSku.rebuild 落库后的 sku 汇总保持一致，否则列表页的「售价/库存」
         * 会和规格表分叉（运营改完 SKU 价格，商品级价格还是旧的）。
         * 单规格仍走 C 的严格校验：整数分、>0、非负整数、≤上限，不再静默 clamp/取整。
         */
        if (explicitSkus) {
          g.price = Math.min.apply(null, explicitSkus.map(function (s) { return num(s.priceFen, 0); }));
          g.stock = explicitSkus.reduce(function (sum, s) {
            return sum + Math.max(0, Math.round(num(s.stock, 0)));
          }, 0);
        } else {
          g.price = submittedPriceFen;
          g.stock = goodsValidation.assertStock(p.stock !== undefined ? p.stock : g.stock);
        }
        g.weightG = Math.max(0, num(p.weightG, g.weightG || 0));
        g.isHandmade = goodsType === 3 ? 1 : 0;
        g.isCharity = charityEligible ? 1 : 0;
        g.tags = (goodsType === 3 ? ['手作工艺', '产地直发'] : ['产地直发'])
          .concat(charityEligible ? ['助残直供'] : []);
        // 描述 / 主图 / 副图 / 视频 / 资质
        if (p.description !== undefined) g.desc = str(p.description);
        if (p.image !== undefined) g.mainImage = str(p.image);
        if (Array.isArray(p.images)) {
          const imgs = p.images.map(function (u) { return str(u).trim(); }).filter(Boolean).slice(0, 6);
          g.images = imgs;
          if (!str(p.image) && g.images[0]) g.mainImage = g.images[0];
        } else if (str(p.image)) {
          g.images = [str(p.image)];
        }
        g.goodsType = goodsType;
        g.licenseType = qualification ? qualification.typeCode : '';
        g.licenseUrl = qualification ? qualification.fileUrl : '';
        g.licenseIssuer = qualification ? qualification.issuer : '';
        g.videoUrl = str(p.videoUrl).slice(0, 512);
        g.videoPoster = str(p.videoPoster).slice(0, 512);
        g.primaryVideoId = num(p.primaryVideoId, g.primaryVideoId || 0);
        // 统一媒体：显式提交 media 时按列表重建；老客户端只传 image/images/videoUrl 时按旧字段同步
        if (Array.isArray(p.media)) goodsMedia.replaceForGoods(ctx.d, g, p.media, ctx.admin);
        else goodsMedia.syncFromLegacy(ctx.d, g);
        if (qualificationBindingId) bindQualification(ctx.d, g.goodsId, qualificationBindingId, 'farmer');
        // 唯一 SKU 入口（C）：skuId 按规格名/旧 id 继承，逐行价/库存来自 p.skus，新增规格才分配新 id。
        // D 的本地 rebuildSkus 只按下标派生 skuId，会把「调换规格顺序」变成「复用别人的 skuId」，
        // 让购物车/订单里的 skuId 指向错误规格 —— 已被 goodsSku 取代，不再保留。
        goodsSku.rebuild(g, specs, g.price, g.stock, p.skus, ctx.d.skus || []);
        goodsSku.sync(ctx.d, g);
        adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', onBehalf ? '代改' : '编辑', String(id), g.name, before, {
          name: g.name, price: g.price, stock: g.stock, status: g.status,
          onBehalf: onBehalf, reason: reason,
        });
        // 代改必须让真实农户知道：用 ownerFarmer.userId，不能只认 farmerSelf（多农户场景会丢消息）
        if (onBehalf) {
          const uid = Number(ownerFarmer && ownerFarmer.userId || 0);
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
      const catName = productCatalog.categoryName(categoryKey);
      const rawImages = Array.isArray(p.images)
        ? p.images.map(function (u) { return str(u).trim(); }).filter(Boolean).slice(0, 6)
        : [];
      const image = str(p.image) || rawImages[0] ||
        adminRules.placeholder(str(p.name, '商品').slice(0, 4), '#3E8E5F');
      const images = rawImages.length ? rawImages : [image];
      if (images[0] !== image) images.unshift(image);
      const handmade = goodsType === 3;
      const g = {
        goodsId: newId,
        name: submittedName,
        categoryId: categoryKey,
        categoryKey: categoryKey,
        // 商家自营商品归属自己；平台建的商品按所选农户（不再默认挂到农户 1 名下）
        /*
         * 归属以 C 为准（这里 C 比 D 更严格，防止越权指定）：
         *   - shopId 用 ownerShopId（上面已按「商家自己的店 / 农户唯一店」解析过），
         *     D 的 `isMerchant ? m.shopId : num(p.shopId)` 会沿用未校验的入参；
         *   - 商家 farmerId 用 ownerFarmerId（含 merchantScope.farmerOf 回查），
         *     D 的 m.farmerId 在「店铺绑定农户、账号未直接带 farmerId」时是 0；
         *   - farmerRegion 补 D 的 regionText 去重（直辖市「天津市天津市武清区」→「天津市武清区」）。
         */
        shopId: ownerShopId,
        farmerId: isMerchant ? ownerFarmerId : (farmer ? farmer.farmerId : 0),
        farmerName: isMerchant ? (ownerFarmer ? ownerFarmer.name : '') : (farmer ? farmer.name : ''),
        farmerRegion: regionUtil.dedupeRegionText(
          isMerchant ? ((m.farmer && m.farmer.regionFull) || '') : (farmer ? farmer.regionFull : '')
        ),
        price: explicitSkus
          ? Math.min.apply(null, explicitSkus.map(function (s) { return num(s.priceFen, 0); }))
          : submittedPriceFen,
        originPrice: num(p.originPriceFen, 0) || submittedPriceFen,
        mainImage: image,
        images: images,
        goodsType: goodsType,
        licenseType: qualification ? qualification.typeCode : '',
        licenseUrl: qualification ? qualification.fileUrl : '',
        licenseIssuer: qualification ? qualification.issuer : '',
        videoUrl: str(p.videoUrl).slice(0, 512),
        videoPoster: str(p.videoPoster).slice(0, 512),
        primaryVideoId: num(p.primaryVideoId, 0),
        tags: (goodsType === 3 ? ['手作工艺', '产地直发'] : ['产地直发'])
          .concat(charityEligible ? ['助残直供'] : []),
        isCharity: charityEligible ? 1 : 0,
        isHandmade: handmade ? 1 : 0,
        soldCount: 0,
        soldText: '月销0',
        // 同上：多规格取规格表汇总，单规格走 C 的严格校验（整数件、非负、≤上限）
        stock: explicitSkus
          ? explicitSkus.reduce(function (sum, s) { return sum + Math.max(0, Math.round(num(s.stock, 0))); }, 0)
          : goodsValidation.assertStock(p.stock),
        weightG: Math.max(0, num(p.weightG, 0)),
        status: 0,
        sort: 100 - newId,
        // 批次 4 口径：全国快递发货
        services: ['快递配送', '坏果包赔'],
        desc: str(p.description) || (catName + ' · 产地直发。'),
        specs: [],
        skus: [],
      };
      // 唯一 SKU 入口（C）：逐行价/库存来自 p.skus，skuId 按规格名继承，绝不按下标复用。
      goodsSku.rebuild(g, specs, g.price, g.stock, p.skus, ctx.d.skus || []);
      goodsSku.sync(ctx.d, g);
      ctx.d.goods.unshift(g);
      // 新商品：把运营端已上传的草稿媒体（goodsId=0）挂上来，并回写旧字段
      if (Array.isArray(p.media)) goodsMedia.replaceForGoods(ctx.d, g, p.media, ctx.admin);
      else goodsMedia.syncFromLegacy(ctx.d, g);
      if (qualificationBindingId) bindQualification(ctx.d, g.goodsId, qualificationBindingId, 'farmer');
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
      const targetStatus = num(ctx.q.status);
      if (targetStatus === goodsModeration.STATUS.PLATFORM_OFF) {
        if (m.kind !== 'platform') throw bizError(40309, '只有平台运营可以强制下架商家商品');
        const reason = str(ctx.q.reason).trim();
        const suggestion = str(ctx.q.suggestion).trim();
        if (!reason) throw bizError(40011, '强制下架必须填写下架原因');
        if (!suggestion) throw bizError(40011, '强制下架必须填写整改建议');
        const before = { status: g.status, reviewStatus: g.reviewStatus || '' };
        g.status = goodsModeration.STATUS.PLATFORM_OFF;
        g.offlineReason = reason.slice(0, 255);
        g.offlineSuggestion = suggestion.slice(0, 500);
        g.offlineByAdminId = Number(ctx.admin && (ctx.admin.adminId || ctx.admin.id) || 0);
        g.offlineByName = String(ctx.admin && (ctx.admin.name || ctx.admin.adminName) || '平台运营');
        g.offlineTime = require('../../util').formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
        g.reviewStatus = 'platform_off';
        g.updateTime = g.offlineTime;
        goodsModeration.notifyMerchantOffline(ctx.d, g, g.offlineReason, g.offlineSuggestion);
        adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', '平台强制下架',
          String(g.goodsId), g.name, before, {
            status: g.status,
            reason: g.offlineReason,
            suggestion: g.offlineSuggestion,
            operatorId: g.offlineByAdminId,
            offlineTime: g.offlineTime,
          });
        ctx.save();
        return adminRules.adminGoodsRow(g, ctx.d);
      }
      // 商家上架前必须过基本校验：没图没价就上架，C 端会看到一张空卡
      if (targetStatus === 1) {
        if (m.kind !== 'platform' && (
          Number(g.status) === goodsModeration.STATUS.PLATFORM_OFF ||
          String(g.reviewStatus || '') === 'pending'
        )) {
          throw bizError(40309, '平台下架或待复核商品只能由平台复核上架');
        }
        if (!g.mainImage) throw bizError(40030, '商品还没有主图，不能上架');
        if (Number(g.price) <= 0) throw bizError(40030, '商品售价必须大于 0 才能上架');
        if (Number(g.stock) <= 0) throw bizError(40030, '库存为 0，补货后再上架');
        if (!farmerQualifications.hasEffectiveForGoods(ctx.d, g)) {
          throw bizError(40030, '加工食品缺少有效资质，补齐审核通过后才能上架');
        }
      }
      const before = { status: g.status, reviewStatus: g.reviewStatus || '' };
      g.status = targetStatus === 1 ? goodsModeration.STATUS.ON : goodsModeration.STATUS.OFF;
      g.reviewStatus = targetStatus === 1 ? 'approved' : '';
      if (targetStatus === 1) g.reviewSubmitTime = '';
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', g.status === 1 ? '上架' : '下架',
        String(g.goodsId), g.name, before, { status: g.status });
      notifyGoodsMerchant(
        ctx.d, g,
        targetStatus === 1
          ? (before.reviewStatus === 'pending' ? '商品复核通过' : '商品已上架')
          : '商品已下架',
        '商品「' + g.name + '」已' +
          (targetStatus === 1 ? '上架，买家可以看到并购买。' : '下架，买家端不再展示。'),
        'goods-status:' + g.goodsId + ':' + g.status
      );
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
        if (m.kind !== 'platform' && rows.some(function (g) {
          return Number(g.status) === goodsModeration.STATUS.PLATFORM_OFF ||
            String(g.reviewStatus || '') === 'pending';
        })) {
          throw bizError(40309, '平台下架或待复核商品只能由平台复核上架');
        }
        const bad = rows.filter(function (g) {
          return !g.mainImage || Number(g.price) <= 0 || Number(g.stock) <= 0;
        })[0];
        if (bad) throw bizError(40030, '「' + bad.name + '」缺主图 / 售价 / 库存，不能上架');
        const badQualification = rows.filter(function (g) {
          return !farmerQualifications.hasEffectiveForGoods(ctx.d, g);
        })[0];
        if (badQualification) {
          throw bizError(40030, '「' + badQualification.name + '」缺有效加工食品资质，不能上架');
        }
      }
      rows.forEach(function (g) {
        const before = { status: g.status };
        g.status = status;
        g.reviewStatus = status === 1 ? 'approved' : '';
        if (status === 1) g.reviewSubmitTime = '';
        adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', status === 1 ? '批量上架' : '批量下架',
          String(g.goodsId), g.name, before, { status: status });
        notifyGoodsMerchant(
          ctx.d, g,
          status === 1 ? '商品已批量上架' : '商品已批量下架',
          '商品「' + g.name + '」已' + (status === 1 ? '上架，买家可以看到并购买。' : '下架，买家端不再展示。'),
          'goods-status:' + g.goodsId + ':' + g.status
        );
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
      // 商品删除连带清掉媒体记录与本地视频文件，避免孤儿数据占盘
      goodsMedia.removeForGoods(ctx.d, id);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', '删除', String(id), g.name,
        { name: g.name }, { deleted: true });
      ctx.save();
      return { ok: true, goodsId: id };
    },
  },

  'POST /api/admin/upload/image': {
    auth: 'admin',
    handle: async function (ctx) {
      const data = str(ctx.q.data || ctx.q.base64);
      // 兼容「用示例图」：没有真实文件时仍返回占位图
      if (!data) {
        return { url: adminRules.placeholder(str(ctx.q.name, '已上传'), '#3E8E5F', 400, 400) };
      }
      const scene = str(ctx.q.scene, 'goods');
      const ext = str(ctx.q.ext, 'jpg').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'jpg';
      // 商品图目标 ≤500KB；其它场景沿用 2MB
      const maxBytes = scene === 'goods' ? 500 * 1024 : 2 * 1024 * 1024;
      const url = await upload.saveImage(
        scene + '-' + Date.now() + '-' + Math.floor(Math.random() * 10000),
        data, ext, maxBytes
      );
      return { url: url };
    },
  },

  /**
   * 商品视频上传（raw mp4，默认≤96MB）→ 建媒体草稿行 → 异步转码（720×720 + 自动封面）。
   *
   * 为什么不再直接返回 url：商品详情页要把视频和图片放进同一个轮播，
   * 需要明确的媒体记录（顺序、封面、转码状态）。上传即建 goods_id=0 的草稿行，
   * 保存商品时再把媒体挂到商品上；转码完成前该视频不会出现在买家端。
   */
  'POST /api/admin/upload/goods-video': {
    auth: 'admin',
    perm: 'goods:goods:save',
    handle: async function (ctx) {
      /*
       * 2026-11-26：接受两种请求体形态
       *   ① 流式产物 { path, bytes, sha256, cleanup }（app.js 走 STREAM_BODY_ROUTES）
       *   ② 旧 raw Buffer（兼容未升级的客户端 / 内部脚本）
       * 流式分支直接用 rename 接管，全程不把视频读进内存。
       */
      const staged = ctx.body && ctx.body.path && typeof ctx.body.cleanup === 'function' ? ctx.body : null;
      if (!staged && !Buffer.isBuffer(ctx.body)) {
        throw bizError(40008, '视频上传需 raw 二进制请求体');
      }
      const sourceBytes = staged ? staged.bytes : ctx.body.length;
      const rawBody = staged ? null : ctx.body;
      ctx.body = null;
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      const goodsId = num(ctx.q.goodsId, 0);
      if (goodsId) {
        const g = ctx.d.goods.filter(function (x) { return Number(x.goodsId) === goodsId; })[0];
        merchantScope.assertOwnsGoods(m, g, bizError);
      }
      /*
       * 一律建草稿行（goodsId=0），保存商品时才挂载。
       * 若上传即挂到商品上，该商品的买家端 media 会立刻只剩这一条视频
       * （媒体行一旦存在就优先于旧字段），等于把原有图片全部挤掉。
       */
      const draft = goodsMedia.createVideoDraft(ctx.d, {
        goodsId: 0,
        uploaderAdminId: Number(ctx.admin && (ctx.admin.adminId || ctx.admin.id) || 0),
        // 2026-11-26（P2）：流式落盘时顺手算了 sha256，存下来供秒传去重。
        // 走旧 Buffer 路径时没有该值，留空即可（秒传只对算过指纹的视频生效）。
        checksum: staged && staged.sha256 ? staged.sha256 : '',
      });
      const fileName = str(ctx.q.name, 'goods.mp4');
      let file;
      try {
        file = staged
          ? await upload.adoptGoodsVideoSource(draft.id, fileName, staged.path, staged.bytes)
          : await upload.saveGoodsVideoSource(draft.id, fileName, rawBody);
      } catch (error) {
        goodsMedia.removeRow(ctx.d, draft);
        throw error;
      }
      const sourceExt = String(fileName).toLowerCase().endsWith('.mov') ? 'mov' : 'mp4';
      draft.sourceUrl = await upload.publishFile(
        file,
        'goods-videos/' + draft.id + '/source.' + sourceExt,
        sourceExt === 'mov' ? 'video/quicktime' : 'video/mp4'
      );
      draft.status = goodsMedia.STATUS.QUEUED;
      draft.mimeType = 'video/mp4';
      draft.updateTime = goodsMedia.nowText();
      try {
        const meta = await goodsVideoProcessor.probe(file);
        if (meta.duration > goodsMedia.MAX_DURATION_SEC) {
          throw new Error('视频超过 ' + (goodsMedia.MAX_DURATION_SEC / 60) + ' 分钟，请先裁剪后再上传');
        }
        draft.durationMs = meta.duration * 1000;
      } catch (error) {
        /*
         * 没有 ffprobe 的机器：不要在这里判死。
         * goodsVideoProcessor 的 processRow 有 ENOENT 降级分支（直接使用原视频），
         * 这里放行后由转码队列统一处理，否则“无 ffmpeg 环境”的降级永远走不到。
         */
        if (error && (error.code === 'ENOENT' || /ENOENT/.test(String(error.message || '')))) {
          draft.durationMs = 0;
          draft.errorMessage = '未检测到 ffprobe，交由转码任务降级处理';
        } else {
          goodsMedia.removeRow(ctx.d, draft);
          throw bizError(40008, '商品视频校验失败：' + String(error.message || '').slice(0, 160));
        }
      }
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', '上传商品视频', String(goodsId || ''), str(ctx.q.name),
        {}, { mediaId: draft.id, bytes: sourceBytes });
      ctx.save();
      goodsVideoProcessor.kick();
      return {
        id: draft.id,
        mediaId: draft.id,
        url: '',
        status: draft.status,
        statusText: goodsMedia.STATUS_TEXT[draft.status],
        bytes: sourceBytes,
      };
    },
  },

  /**
   * 直传凭证 + 秒传判定（2026-11-26，P2）。
   *
   * 客户端流程：
   *   1) 本地算文件 checksum（分片 MD5 即可），先调本接口
   *   2) 若同一 (bizType,bizId,checksum) 已有 ready 记录 → 直接秒传，返回 reused=true
   *   3) 否则返回 upload 凭证（policy / signedPutUrl），客户端把字节直接 PUT 到 OSS，
   *      **完全不经过 Node**（这是 P2 的核心收益：不再吃服务端带宽与内存）
   *   4) 客户端调 /api/admin/upload/goods-video/complete 让服务端 HEAD 校验并建草稿行
   *
   * 为什么不在本接口直接建草稿行：草稿行要在「对象确实存在」之后建，
   * 否则用户拿到凭证但从未上传，库里会留一堆空记录。
   */
  'POST /api/admin/goods-video/upload-ticket': {
    auth: 'admin',
    perm: 'goods:goods:save',
    handle: function (ctx) {
      const checksum = String(ctx.q.checksum || '').trim().toLowerCase();
      const fileName = str(ctx.q.name, 'goods.mp4').slice(0, 120);
      const size = num(ctx.q.size, 0);
      if (size > uploadLimits.MAX_VIDEO_BYTES) {
        throw bizError(40008, '商品视频不能超过 ' + uploadLimits.MAX_VIDEO_MB + 'MB');
      }
      const ext = String(fileName).toLowerCase().endsWith('.mov') ? 'mov' : 'mp4';
      const contentType = ext === 'mov' ? 'video/quicktime' : 'video/mp4';

      /*
       * 秒传：同一 checksum 的视频已存在，直接复用**成品**，不重复上传/转码。
       *
       * 2026-11-26（code-review 修复）三处收紧：
       *   ① 只命中 READY 且 url 非空的行 —— QUEUED 行的源还没转完，
       *      复用它会让两行共享 sourceUrl，转码完成后 removeByUrl 删掉共享源，
       *      另一行就再也拿不到原片（数据损坏）；
       *   ② 只复用成品 url/posterUrl，**不复制 sourceUrl** —— 新行不需要原片，
       *      也不该参与"换视频删旧源"的逻辑；
       *   ③ 限制同一上传者（uploaderAdminId），避免跨租户拿到他人视频地址。
       *      同一个人重复上传同一段视频才秒传，语义也更符合预期。
       */
      const uploaderId = Number(ctx.admin && (ctx.admin.adminId || ctx.admin.id) || 0);
      if (checksum) {
        const hit = goodsMedia.rowsOf(ctx.d).filter(function (r) {
          return r.mediaType === 'video' &&
            String(r.checksum || '').toLowerCase() === checksum &&
            r.status === goodsMedia.STATUS.READY &&
            !!r.url &&
            Number(r.uploaderAdminId || 0) === uploaderId;
        })[0];
        if (hit) {
          const draft = goodsMedia.createVideoDraft(ctx.d, {
            goodsId: 0,
            uploaderAdminId: uploaderId,
          });
          // 只复用成品地址；sourceUrl 留空，绝不共享原片
          draft.url = hit.url || '';
          draft.posterUrl = hit.posterUrl || '';
          draft.durationMs = hit.durationMs || 0;
          draft.width = hit.width || 0;
          draft.height = hit.height || 0;
          draft.sizeBytes = hit.sizeBytes || 0;
          draft.mimeType = hit.mimeType || 'video/mp4';
          draft.checksum = checksum;
          draft.status = goodsMedia.STATUS.READY;
          draft.updateTime = goodsMedia.nowText();
          adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', '秒传商品视频', String(draft.id),
            fileName, {}, { reusedFrom: hit.id, checksum: checksum });
          ctx.save();
          return {
            reused: true,
            mediaId: draft.id,
            status: draft.status,
            statusText: goodsMedia.STATUS_TEXT[draft.status],
            url: draft.url || '',
          };
        }
      }

      // 新上传：占用一个草稿 id 作为 OSS key 前缀，凭证只能写这个前缀
      const draft = goodsMedia.createVideoDraft(ctx.d, {
        goodsId: 0,
        uploaderAdminId: Number(ctx.admin && (ctx.admin.adminId || ctx.admin.id) || 0),
      });
      const key = 'goods-videos/' + draft.id + '/source.' + ext;
      if (checksum) draft.checksum = checksum;
      draft.updateTime = goodsMedia.nowText();

      const ticket = oss.enabled()
        ? ossMultipart.createUploadPolicy(key, {
            maxBytes: uploadLimits.MAX_VIDEO_BYTES,
            contentType: contentType,
            expireSeconds: 900,
          })
        : null;

      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', '申请商品视频直传凭证', String(draft.id),
        fileName, {}, { key: key, size: size });
      ctx.save();

      return {
        reused: false,
        mediaId: draft.id,
        // OSS 未配置时回退为服务端中转（本地模式），hasDirectUpload=false
        hasDirectUpload: !!ticket,
        key: key,
        contentType: contentType,
        maxBytes: uploadLimits.MAX_VIDEO_BYTES,
        ticket: ticket,
      };
    },
  },

  /**
   * 直传完成回执：服务端 HEAD 校验对象确实存在且大小合理，再置为 queued 进入转码。
   */
  'POST /api/admin/goods-video/upload-complete': {
    auth: 'admin',
    perm: 'goods:goods:save',
    handle: async function (ctx) {
      const mediaId = num(ctx.q.mediaId);
      const row = goodsMedia.find(ctx.d, mediaId);
      if (!row || row.mediaType !== 'video') throw bizError(40004, '视频不存在');
      if (!goodsMedia.canUseDraft(row, ctx.admin)) throw bizError(40004, '视频不存在');

      const key = String(ctx.q.key || '').trim();
      if (!key) throw bizError(40001, '缺少对象 key');
      // key 必须落在本行自己的目录下，防止越权覆盖别人的对象
      const expectedPrefix = 'goods-videos/' + row.id + '/source.';
      if (key.indexOf(expectedPrefix) !== 0) throw bizError(40001, '对象 key 与视频不匹配');

      const head = await ossMultipart.headObject(key);
      if (!head.exists) throw bizError(40030, '未在存储中找到已上传的文件，请重新上传');
      if (head.size > uploadLimits.MAX_VIDEO_BYTES) {
        throw bizError(40008, '商品视频不能超过 ' + uploadLimits.MAX_VIDEO_MB + 'MB');
      }

      row.sourceUrl = oss.urlFor(key);
      row.sizeBytes = head.size;
      row.mimeType = 'video/mp4';
      row.status = goodsMedia.STATUS.QUEUED;
      row.errorMessage = '';
      row.updateTime = goodsMedia.nowText();
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', '直传商品视频完成', String(row.id),
        '', {}, { key: key, bytes: head.size });
      ctx.save();
      goodsVideoProcessor.kick();
      return {
        mediaId: row.id,
        status: row.status,
        statusText: goodsMedia.STATUS_TEXT[row.status],
        bytes: head.size,
      };
    },
  },

  /** 转码状态轮询：运营端上传后每 3 秒拉一次，直到 ready/failed */
  'GET /api/admin/goods/media-status': {
    auth: 'admin',
    perm: 'goods:goods:view',
    handle: function (ctx) {
      const ids = String(ctx.q.ids || '').split(',').map(Number).filter(Boolean);
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      return ids.map(function (id) {
        const row = goodsMedia.find(ctx.d, id);
        if (!row) return { id: id, missing: true };
        // 已挂商品的媒体要校验归属；草稿行（goodsId=0）只有上传者本人/超管能看
        if (row.goodsId) {
          const g = ctx.d.goods.filter(function (x) { return Number(x.goodsId) === Number(row.goodsId); })[0];
          if (!g || !merchantScope.ownsGoods(m, g)) return { id: id, missing: true };
        } else if (!goodsMedia.canUseDraft(row, ctx.admin)) {
          return { id: id, missing: true };
        }
        return goodsMedia.view(row);
      });
    },
  },

  /** 重新转码：失败/被中断的视频可以重排队（原始素材在失败时会保留） */
  'POST /api/admin/goods/media-retranscode': {
    auth: 'admin',
    perm: 'goods:goods:save',
    handle: function (ctx) {
      const id = num(ctx.q.mediaId);
      const row = goodsMedia.find(ctx.d, id);
      if (!row || row.mediaType !== 'video') throw bizError(40004, '视频不存在');
      if (row.goodsId) {
        const m = merchantScope.merchantOf(ctx.d, ctx.admin);
        const g = ctx.d.goods.filter(function (x) { return Number(x.goodsId) === Number(row.goodsId); })[0];
        merchantScope.assertOwnsGoods(m, g, bizError);
      } else if (!goodsMedia.canUseDraft(row, ctx.admin)) {
        throw bizError(40004, '视频不存在');
      }
      if (row.status === goodsMedia.STATUS.QUEUED || row.status === goodsMedia.STATUS.PROCESSING) {
        return goodsMedia.view(row);
      }
      if (!row.sourceUrl) throw bizError(40030, '原始素材已清理，请重新上传视频');
      row.status = goodsMedia.STATUS.QUEUED;
      row.errorMessage = '';
      row.leaseUntil = 0;
      row.updateTime = goodsMedia.nowText();
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', '重新转码商品视频', String(id), '', {}, {});
      ctx.save();
      goodsVideoProcessor.kick();
      return goodsMedia.view(row);
    },
  },

  /** 删除草稿媒体（还没保存到商品上的上传物）；已挂商品的媒体只能通过保存商品移除 */
  'POST /api/admin/goods/media-delete': {
    auth: 'admin',
    perm: 'goods:goods:save',
    handle: function (ctx) {
      const id = num(ctx.q.mediaId);
      const row = goodsMedia.find(ctx.d, id);
      if (!row) return { ok: true };
      if (row.goodsId) {
        throw bizError(40030, '该媒体已挂在商品上，请在商品编辑页删除后保存');
      }
      if (!goodsMedia.canUseDraft(row, ctx.admin)) {
        throw bizError(40004, '媒体不存在');
      }
      goodsMedia.removeRow(ctx.d, row);
      ctx.save();
      return { ok: true };
    },
  },
};
