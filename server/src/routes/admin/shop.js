/**
 * v0.4 D7 · 运营端店铺管理（商家管理）
 *
 * 接口清单（与 docx/修改设计文档.md §8.3 一一对应）：
 *   GET  /api/admin/shop/list         店铺列表（status / city / keyword / noCoord / shopType 筛选）
 *   GET  /api/admin/shop/detail       店铺详情（含商品数 / 履约单量）
 *   POST /api/admin/shop/save         新建 / 编辑（含费率合计校验）
 *   POST /api/admin/shop/audit        入驻审核（通过 / 驳回，驳回必填原因）
 *   POST /api/admin/shop/verify-license 证照核验：action=pass 通过 / reject 驳回（需理由）
 *                                      驳回不校验四要素（材料不齐正是要驳回的情形）
 *                                      驳回后给商家发站内信，商家改完可自助重提
 *   POST /api/admin/shop/status       启停店铺（1 营业中 ↔ 3 已停业）
 *   POST /api/admin/shop/refresh-geo   批量刷新坐标缺失店铺的 geo_hash
 *
 * 设计原则：
 *   1. 不删除店铺：停业用 status=3，保留历史订单与佣金快照可追溯
 *   2. 平台费率校验：platform_rate ≤ 10%（1000bp），超限 42301
 *      （推广员佣金属于供应商分账成本，不计入平台封顶，只在报错文案里提示）
 *   3. 坐标缺失的店铺不参与 LBS 排序（与 mp.shop.js visible() 口径一致）
 *   4. 审核与启停分离：status=0 必须走 audit；status=1/3 走 status 切换
 *   5. 主体证照是审核前置：《电商法》第二十七条要求核验登记，缺证照不给开业
 *      （口径统一在 shopLicense.js，本文件只做调用与落库）
 */

const adminRules = require('../../adminRules');
const addressText = require('../../addressText');
const rules = require('../../rules');
const util = require('../../util');
const geo = require('../../geo');
const config = require('../../config');
const merchantAccount = require('../../merchantAccount');
const merchantNotify = require('../../merchantNotify');
const freightTemplates = require('../../freightTemplates');
const inputValidation = require('../../inputValidation');
const shopLicense = require('../../shopLicense');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

const BIZ = config.BIZ;
const E = BIZ.enums;

/** 店铺类型文案（与 mp.shop.js SHOP_TYPE_LABEL 同源） */
const SHOP_TYPE_LABEL = {
  1: '社区水果店',
  2: '便利店',
  3: '农场直供点',
  4: '社区自提点',
};

/** 店铺状态文案（与 admin/src/config/constants.ts SHOP_STATUS 同源） */
const SHOP_STATUS_TEXT = {
  0: '待审核',
  1: '营业中',
  2: '已驳回',
  3: '已停业',
};

/** 平台费率封顶：≤ 10%（design §8.3） */
const MAX_TOTAL_RATE_BP = 1000;

/** 店铺是否有可信坐标（与 mp.shop.js hasGeo 口径一致） */
function hasGeo(shop) {
  return shop && Number(shop.lng) !== 0 && Number(shop.lat) !== 0;
}

/**
 * 平台费率（bp）：代理概念已下线，只算店铺平台费率
 *
 * T7 起分销佣金率不再取 dist.commissionRate 硬编码，改读结算配置层的
 * 推广员科目比例（L1 全局口径）；未配置时不占额度（0），
 * 让「配置还没填」不会反过来卡住店铺保存。
 */
/**
 * 平台费率（bp）：≤ 10%
 *
 * 推广员佣金率（T7 结算配置 L1，当前 26%）刻意**不计入**平台封顶：
 * 它按订单从供应商分账里出（供应商 68% / 平台 6% / 推广员 26%），是供应商侧成本，
 * 不是平台抽成。早前把它算进来，配置改成 26% 之后所有店铺一保存就 42301
 * （平台 8% + 推广员 26% = 34%），店铺编辑功能实际是死的。
 *
 * 注意：`promoterRateBpOf` 仍然保留在下面的提示文案里，运营需要知道
 * 「这单实际被谁分走了多少」，只是不拿它卡平台封顶。
 */
function totalRateBp(d, shop) {
  // 代理概念已下线：平台费率封顶只看平台费本身
  return Math.round(Number(shop.platformRate || 0) * 10000);
}

/** 推广员佣金率（bp）：仅用于超限提示，不参与封顶判定 */
function promoterBpOf(d) {
  const bp = require('../../distribute').promoterRateBpOf(d);
  return bp === null ? 0 : bp;
}

/**
 * 店铺的商家后台账号视图（运营看「这家店开通了没有」）。
 * unactivated=true 时商家还登不进去，需要把激活码发给对方。
 */
function merchantViewOf(d, s) {
  const adminId = Number(s.ownerAdminId || 0);
  if (!adminId) return null;
  const a = (d.adminUsers || []).filter(function (x) { return Number(x.adminId) === adminId; })[0];
  if (!a) return null;
  return {
    adminId: a.adminId,
    account: a.account,
    name: a.name || '',
    unactivated: merchantAccount.isUnactivated(a),
    shopId: Number(a.shopId || 0),
    farmerId: Number(a.farmerId || 0),
  };
}

/** 店铺列表行（运营视角，下发费率与配置；不脱敏店铺名） */
function shopListRow(d, s) {
  const orders = (d.orders || []).filter(function (o) {
    return Number(o.shopId) === Number(s.shopId);
  });
  const goodsCount = (d.goods || []).filter(function (g) {
    return Number(g.shopId) === Number(s.shopId);
  }).length;
  const pending = orders.filter(function (o) { return o.status === 1; }).length;
  /**
   * 店主农户（平台口径：店铺 = 助残农户的社区直供点）
   * 0 表示还没关联 —— 商家端「爱心与荣誉」会显示空态，运营在编辑抽屉里补。
   */
  const farmer = Number(s.farmerId || 0)
    ? (d.farmers || []).filter(function (f) { return Number(f.farmerId) === Number(s.farmerId); })[0]
    : null;
  return {
    shopId: Number(s.shopId),
    name: s.name || '',
    shopType: Number(s.shopType || 0),
    shopTypeLabel: SHOP_TYPE_LABEL[Number(s.shopType)] || '店铺',
    city: s.city || '',
    district: s.district || '',
    address: addressText.cleanAddress(s.address || '', [s.province, s.city, s.district]),
    lng: Number(s.lng || 0),
    lat: Number(s.lat || 0),
    hasGeo: hasGeo(s),
    businessHours: s.businessHours || '',
    avgPrepareMin: Number(s.avgPrepareMin || 0),
    deliveryEnabled: Number(s.deliveryEnabled === undefined ? 1 : s.deliveryEnabled) === 1,
    deliveryFeeFen: Number(s.deliveryFeeFen || 0),
    freeDeliveryFen: Number(s.freeDeliveryFen || 0),
    minOrderFen: Number(s.minOrderFen || 0),
    freightTemplateId: Number(s.freightTemplateId || 0),
    platformRate: Number(s.platformRate || 0),
    farmerId: Number(s.farmerId || 0),
    farmerName: farmer ? farmer.name : '',
    /** 店主 C 端 id：编辑店铺是「全量提交」，这里不回传，保存就会把它清成 0 */
    ownerUserId: Number(s.ownerUserId || 0),
    wechatSubMchid: s.wechatSubMchid || '',
    merchantAccount: merchantViewOf(d, s),
    score: Number(s.score || 5),
    soldCount: Number(s.soldCount || 0),
    status: Number(s.status),
    statusText: SHOP_STATUS_TEXT[Number(s.status)] || '未知',
    createTime: s.createTime || '',
    auditReason: s.auditReason || '',
    auditTime: s.auditTime || '',
    /*
     * 主体证照摘要：列表只下发「齐不齐 / 核没核 / 过没过期」，照片与主体名在详情里。
     * 不下发的理由：100 家店的列表每行多带 512 字节图片地址没有意义，
     * 而且证照图是敏感材料，能少下发就少下发。
     */
    license: shopLicense.summaryOf(s),
    goodsCount: goodsCount,
    orderCount: orders.length,
    pendingOrders: pending,
  };
}

/** 校验保存字段，返回清洗后的 shop 对象（不写库） */
function sanitizeSave(ctx) {
  const q = ctx.q;
  const shopId = num(q.shopId);
  const name = str(q.name).trim();
  if (!name) throw bizError(40002, '店铺名称必填');
  if (name.length > 64) throw bizError(40002, '店铺名称过长（≤64 字）');

  const shopType = num(q.shopType, 1);
  if (!SHOP_TYPE_LABEL[shopType]) throw bizError(40002, '店铺类型无效');

  const lng = num(q.lng, 0);
  const lat = num(q.lat, 0);
  if ((lng !== 0 || lat !== 0) && !geo.resolveLocation(lng, lat)) {
    throw bizError(40002, '经纬度无效（ lng: 73~135, lat: 3~54 ）');
  }

  const platformRate = Number(q.platformRate);
  if (!isFinite(platformRate) || platformRate < 0 || platformRate > 0.5) {
    throw bizError(40002, '平台费率范围 0 ~ 50%');
  }

  /**
   * 关联助残农户（店 ↔ 农户 1:1）
   *
   * null = 本次不改。必须区分「没传」和「传 0」：
   *   传 0    → 运营主动解除关联
   *   没传    → 老前端（或漏传字段）不改动，否则任何一次保存店铺都会把
   *             已有的 farmerId 冲成 0，商家端爱心页集体退化成空态。
   * 非 0 必须真实存在：关联到不存在的农户，商家端照样是空态，
   * 而运营会以为「我明明配了」。
   */
  let farmerId = null;
  if (q.farmerId !== undefined && q.farmerId !== null && q.farmerId !== '') {
    farmerId = Math.max(0, num(q.farmerId, 0));
    const exists = (ctx.d.farmers || []).some(function (f) {
      return Number(f.farmerId) === farmerId;
    });
    if (farmerId && !exists) throw bizError(40002, '关联农户不存在（farmerId ' + farmerId + '）');
  }

  const freightTemplateId = Math.max(0, num(q.freightTemplateId, 0));
  if (freightTemplateId) {
    const tpl = (ctx.d.freightTemplates || []).filter(function (t) {
      return Number(t.id) === freightTemplateId && t.enabled !== false;
    })[0];
    if (!tpl) throw bizError(40002, '运费模板不存在或已停用，请重新选择');
  }
  const wechatSubMchid = str(q.wechatSubMchid).trim().slice(0, 32);
  if (wechatSubMchid && !/^\d{6,32}$/.test(wechatSubMchid)) {
    throw bizError(40002, '微信二级商户号应为 6–32 位数字');
  }
  const phone = inputValidation.assertPhone(q.phone, '店铺联系电话');
  const businessHours = inputValidation.assertBusinessHours(q.businessHours, '营业时间') || '08:00-21:00';

  /**
   * 主体证照：只有显式传了 entityType 才处理。
   *
   * null = 本次不改。为什么要这个区分：这是个「全量提交」的保存接口，
   * 但证照是 2026-11-20 才加的字段，老前端、脚本、小程序商家端都不会带它。
   * 如果无条件写空串，任何一次改电话的保存都会把已核验的执照清掉，
   * 而运营完全看不出是自己哪一步弄丢的。
   *
   * 保存时不做必填校验（允许分步录入），必填在 audit 环节拦 —— 见 shopLicense.auditEligibility。
   */
  let license = null;
  if (q.entityType !== undefined) {
    license = shopLicense.sanitize({
      entityType: q.entityType,
      licenseNo: q.licenseNo,
      licenseName: q.licenseName,
      licenseImg: q.licenseImg,
      licenseExpire: q.licenseExpire,
    });
  }

  return {
    shopId: shopId,
    name: name,
    shopType: shopType,
    ownerUserId: num(q.ownerUserId, 0),
    wechatSubMchid: wechatSubMchid,
    logo: str(q.logo).slice(0, 512),
    intro: str(q.intro).slice(0, 512),
    phone: phone.slice(0, 20),
    province: str(q.province).slice(0, 32),
    city: str(q.city).slice(0, 32),
    district: str(q.district).slice(0, 32),
    address: str(q.address).slice(0, 255),
    lng: lng,
    lat: lat,
    deliveryEnabled: num(q.deliveryEnabled, 1) ? 1 : 0,
    deliveryFeeFen: Math.max(0, num(q.deliveryFeeFen, 300)),
    freeDeliveryFen: Math.max(0, num(q.freeDeliveryFen, 0)),
    minOrderFen: Math.max(0, num(q.minOrderFen, 0)),
    freightTemplateId: freightTemplateId,
    businessHours: businessHours.slice(0, 64),
    avgPrepareMin: Math.min(180, Math.max(0, num(q.avgPrepareMin, 20))),
    farmerId: farmerId,
    platformRate: platformRate,
    settleCycle: str(q.settleCycle).slice(0, 16) || 'T+1',
    license: license,
  };
}

module.exports = {
  /**
   * 店铺列表
   * 筛选：status / city / keyword / noCoord=1（只看缺坐标的）/ shopType
   */
  'GET /api/admin/shop/list': {
    auth: 'admin',
    perm: 'shop:shop:view',
    handle: function (ctx) {
      const q = ctx.q;
      let list = (ctx.d.shops || []).slice();

      const status = q.status;
      if (status !== undefined && status !== '' && status !== 'all') {
        list = list.filter(function (s) { return Number(s.status) === num(status); });
      }
      const shopType = q.shopType;
      if (shopType !== undefined && shopType !== '' && shopType !== 'all') {
        list = list.filter(function (s) { return Number(s.shopType) === num(shopType); });
      }
      const city = str(q.city).trim();
      if (city) {
        const lc = city.toLowerCase();
        list = list.filter(function (s) {
          return (s.city || '').toLowerCase().indexOf(lc) > -1 ||
                 (s.district || '').toLowerCase().indexOf(lc) > -1;
        });
      }
      const keyword = str(q.keyword).trim();
      if (keyword) {
        list = list.filter(function (s) {
          return (s.name || '').indexOf(keyword) > -1 ||
                 (s.address || '').indexOf(keyword) > -1;
        });
      }
      if (num(q.noCoord) === 1) {
        list = list.filter(function (s) { return !hasGeo(s); });
      }
      /*
       * 证照筛选：gap = 除「已核验」以外全部（未登记/待补齐/已过期/待核验）。
       * 运营的实际动作是「把没核验的清掉」，所以 gap 是最常用的那一个；
       * 其余按 state 精确匹配，便于单独处理过期的店（换证）。
       */
      const licenseState = str(q.licenseState).trim();
      if (licenseState) {
        list = list.filter(function (s) {
          const sum = shopLicense.summaryOf(s);
          if (licenseState === 'gap') return sum.state !== 'verified';
          // 临期不是 state，是叠加在「已核验/待核验」上的提醒标记
          if (licenseState === 'expiring') return sum.expiring;
          return sum.state === licenseState;
        });
      }

      list.sort(function (a, b) { return Number(b.shopId) - Number(a.shopId); });
      const page = rules.paginate(list, q.pageNum, num(q.pageSize, adminRules.BIZ.PAGE_SIZE));
      page.list = page.list.map(function (s) { return shopListRow(ctx.d, s); });

      // 顶部 KPI：四态店铺数 + 缺坐标数（运营要批量补坐标）
      const all = ctx.d.shops || [];
      /*
       * 证照口径单独统计：这是上线审计的 P0 项（《电商法》第二十七条核验登记）。
       * 只给运营排期需要的几个数 —— 未登记/待补齐、已过期、已登记未核验、已驳回。
       * 「已核验」不单独给：total - 其余 - 豁免 即为已核验，多一个数反而要对账。
       */
      const licenseStats = {
        missing: 0, expired: 0, expiring: 0, pending: 0, rejected: 0, exempt: 0, verified: 0,
        /** 其中「商家自助提交」待核验的店数：这批是商家在等结果，优先处理 */
        merchantSubmitted: 0,
      };
      all.forEach(function (s) {
        const sum = shopLicense.summaryOf(s);
        if (sum.state === 'verified') licenseStats.verified += 1;
        else if (sum.state === 'expired') licenseStats.expired += 1;
        else if (sum.state === 'rejected') licenseStats.rejected += 1;
        else if (sum.state === 'pending') {
          licenseStats.pending += 1;
          if (sum.submitAt > 0) licenseStats.merchantSubmitted += 1;
        } else licenseStats.missing += 1; // missing + incomplete 合并成「待补录」
        if (sum.exempt) licenseStats.exempt += 1;
        // 临期单独算：这些店目前合法，但 30 天内会变成「已过期」，要提前排期换证
        if (sum.expiring) licenseStats.expiring += 1;
      });
      page.summary = {
        total: all.length,
        open: all.filter(function (s) { return Number(s.status) === E.shopStatus.OPEN; }).length,
        pending: all.filter(function (s) { return Number(s.status) === E.shopStatus.PENDING; }).length,
        suspended: all.filter(function (s) { return Number(s.status) === E.shopStatus.SUSPENDED; }).length,
        noCoord: all.filter(function (s) { return !hasGeo(s); }).length,
        license: licenseStats,
      };
      return page;
    },
  },

  /**
   * 店铺详情
   * 含商品清单（前 20 条）+ 近期订单（前 20 条）
   */
  'GET /api/admin/shop/detail': {
    auth: 'admin',
    perm: 'shop:shop:view',
    handle: function (ctx) {
      const shopId = num(ctx.q.shopId);
      if (!shopId) throw bizError(40002, 'shopId 必填');
      const s = (ctx.d.shops || []).filter(function (x) {
        return Number(x.shopId) === shopId;
      })[0];
      if (!s) throw bizError(40020, '店铺不存在');

      const base = shopListRow(ctx.d, s);
      const goods = (ctx.d.goods || []).filter(function (g) {
        return Number(g.shopId) === shopId;
      }).slice(0, 20).map(function (g) {
        return {
          goodsId: g.goodsId,
          name: g.name,
          price: g.price,
          stock: g.stock,
          status: g.status,
          soldCount: g.soldCount,
        };
      });
      const orders = (ctx.d.orders || []).filter(function (o) {
        return Number(o.shopId) === shopId;
      }).sort(function (a, b) { return b.createTime - a.createTime; }).slice(0, 20).map(function (o) {
        const row = adminRules.adminOrderRow(o, ctx.d);
        row.fulfillType = Number(o.fulfillType || 0);
        row.pickupCode = o.pickupCode || '';
        return row;
      });
      return Object.assign(base, {
        logo: s.logo || '',
        intro: s.intro || '',
        phone: s.phone || '',
        province: s.province || '',
        geoHash: s.geoHash || '',
        settleCycle: s.settleCycle || 'T+1',
        /*
         * 详情里的 license 覆盖列表的摘要版，附带主体名称、照片与主体类型下拉。
         * 前端的编辑抽屉直接拿它回填 —— 只有一条数据通路，避免「表单用 A 字段、
         * 列表用 B 字段」这种两套口径最后对不上。
         */
        license: shopLicense.detailOf(s),
        totalRateBp: totalRateBp(ctx.d, s),
        maxTotalRateBp: MAX_TOTAL_RATE_BP,
        goods: goods,
        orders: orders,
      });
    },
  },

  /**
   * 新建 / 编辑店铺
   * 新建时 status 起始 = 0（待审核），运营专员不能直接开店绕过审核
   */
  'POST /api/admin/shop/save': {
    auth: 'admin',
    perm: 'shop:shop:save',
    handle: function (ctx) {
      const data = sanitizeSave(ctx);

      /**
       * 平台费率校验（design §8.3）：平台费率 ≤ 10%
       * 推广员科目不进这个池子，只写进错误文案里做参考。
       */
      const totalBp = totalRateBp(ctx.d, data);
      if (totalBp > MAX_TOTAL_RATE_BP) {
        throw bizError(42301, '平台费率超过封顶 10%（当前 ' + (totalBp / 100).toFixed(2) +
          '%，另有推广员科目 ' + (promoterBpOf(ctx.d) / 100).toFixed(2) + '% 从供应商分账出），请调整后保存');
      }

      const now = Date.now();
      const timeText = util.formatTime(now, 'YYYY-MM-DD HH:mm:ss');
      let target;

      if (data.shopId) {
        target = (ctx.d.shops || []).filter(function (s) {
          return Number(s.shopId) === data.shopId;
        })[0];
        if (!target) throw bizError(40020, '店铺不存在');

        const before = {
          name: target.name, shopType: target.shopType, status: target.status,
          platformRate: target.platformRate, deliveryEnabled: target.deliveryEnabled,
          lng: target.lng, lat: target.lat,
          farmerId: Number(target.farmerId || 0),
        };
        Object.assign(target, {
          name: data.name,
          shopType: data.shopType,
          ownerUserId: data.ownerUserId,
          wechatSubMchid: data.wechatSubMchid,
          logo: data.logo,
          intro: data.intro,
          phone: data.phone,
          province: data.province,
          city: data.city,
          district: data.district,
          address: addressText.cleanAddress(data.address || '', [data.province, data.city, data.district]),
          lng: data.lng,
          lat: data.lat,
          deliveryEnabled: data.deliveryEnabled,
          deliveryFeeFen: data.deliveryFeeFen,
          freeDeliveryFen: data.freeDeliveryFen,
          minOrderFen: data.minOrderFen,
          freightTemplateId: data.freightTemplateId,
          businessHours: data.businessHours,
          avgPrepareMin: data.avgPrepareMin,
          platformRate: data.platformRate,
          settleCycle: data.settleCycle,
        });
        // farmerId 单独处理：null 表示「本次不改」，不能无条件写（会把已有归属冲成 0）
        if (data.farmerId !== null) {
          const nextFarmerId = Number(data.farmerId) > 0 ? Number(data.farmerId) : 0;
          const changing = nextFarmerId !== Number(target.farmerId || 0);
          if (changing) {
            if ((ctx.d.goods || []).some(function (g) { return Number(g.shopId) === Number(target.shopId); })) {
              throw bizError(40030, '店铺已有商品，不能直接改绑农户；请先转移或清理商品归属');
            }
            if (nextFarmerId) {
              const farmer = (ctx.d.farmers || []).filter(function (f) { return Number(f.farmerId) === nextFarmerId; })[0];
              if (!farmer) throw bizError(40007, '关联农户不存在');
              if (Number(farmer.certStatus) !== 1) throw bizError(40030, '只能关联已认证农户');
              const other = (ctx.d.shops || []).filter(function (s) {
                return Number(s.shopId) !== Number(target.shopId) && Number(s.farmerId) === nextFarmerId;
              })[0];
              if (other) throw bizError(40031, '该农户已关联店铺「' + other.name + '」，一家农户只能开一家店');
            }
          }
          target.farmerId = nextFarmerId || null;
        }
        /*
         * 主体证照：改了就清零核验时间。
         *
         * 为什么必须清零：不清零的话，运营把 A 公司的执照换成 B 公司的，
         * 系统仍然显示「已核验（2026-11-20）」—— 核验记录的时间与内容对不上，
         * 这条档案在监管检查时是站不住的。改动只认这五个字段，改电话/简介不影响。
         */
        if (data.license) {
          const changed = ['entityType', 'licenseNo', 'licenseName', 'licenseImg', 'licenseExpire']
            .some(function (k) { return String(target[k] || '') !== String(data.license[k] || ''); });
          Object.assign(target, data.license);
          if (changed) {
            target.licenseVerifiedAt = 0;
            /*
             * 运营重录证照 = 撤回上一次驳回结论。
             * 不清的话，运营按商家说的把材料改对了，商家端仍显示
             * 「未通过：照片反光看不清」—— 商家会以为自己的修改没生效，
             * 反复重传，运营又要重复处理。
             */
            target.licenseRejectReason = '';
          }
        }
        // 坐标变更后重算 geoHash；清空坐标则同时清空 hash
        if (data.lng !== 0 && data.lat !== 0) {
          target.geoHash = geo.encode(data.lng, data.lat);
        } else {
          target.geoHash = '';
        }
        // 店名变了：商家账号显示名跟随（只在还挂着旧名时改，运营手工改过的不动）
        merchantAccount.syncSubjectName(ctx.d, {
          shopId: target.shopId,
          oldName: before.name,
          newName: target.name,
        });
        // 纯自提点（关闭配送）兜底收敛 fulfillTypes，与 seed.js 同口径
        adminRules.writeOperationLog(ctx.d, ctx.admin, '店铺管理', '编辑店铺',
          String(target.shopId), target.name, before, {
            name: target.name, shopType: target.shopType, platformRate: target.platformRate,
            lng: target.lng, lat: target.lat, farmerId: Number(target.farmerId || 0),
            // 证照改动会让核验失效，日志里留下主体类型与核验时间才能解释「为什么变待核验」
            entityType: target.entityType || '',
            licenseVerifiedAt: Number(target.licenseVerifiedAt || 0),
          });
        ctx.save();
        return shopListRow(ctx.d, target);
      }

      // 新建：status 起始 = 待审核，需 auditor 复核才能开业
      if (!ctx.d.seq) ctx.d.seq = {};
      const newId = (ctx.d.seq.shop || 100) + 1;
      ctx.d.seq.shop = newId;
      target = Object.assign({}, data, {
        shopId: newId,
        // 新建时「没传」等价于「还没关联农户」：必须落 null 而不是 0，
        // shops.farmer_id 有唯一键，0 会被两家未关联的店撞上（Duplicate entry 0）
        farmerId: Number(data.farmerId) > 0 ? Number(data.farmerId) : null,
        geoHash: (data.lng !== 0 && data.lat !== 0) ? geo.encode(data.lng, data.lat) : '',
        score: 5.00,
        soldCount: 0,
        status: E.shopStatus.PENDING,
        createTime: timeText,
      });
      /*
       * sanitizeSave 把证照挂在 license 键下（用于区分「本次不改」），
       * 这里必须展开成扁平字段再入库，否则 shops.license 会变成一个
       * 谁都不认识的嵌套对象，MySQL 写回时又会因为列不存在直接报错。
       */
      const licenseData = data.license;
      delete target.license;
      if (licenseData) Object.assign(target, licenseData);
      // 新建的店一律未核验：核验是运营看过原件之后的动作，不是「保存」这个动作
      target.licenseVerifiedAt = 0;
      target.licenseRejectReason = '';
      if (!ctx.d.shops) ctx.d.shops = [];
      ctx.d.shops.push(target);

      adminRules.writeOperationLog(ctx.d, ctx.admin, '店铺管理', '新建店铺',
        String(newId), target.name, {}, {
          name: target.name, shopType: target.shopType, city: target.city,
        });
      adminRules.pushAdminMessage(ctx.d, 'order', '新店铺待审核',
        '店铺「' + target.name + '」已提交，待审核后开业', '/shop?status=0',
        'shop-create:' + target.shopId);
      ctx.save();
      return shopListRow(ctx.d, target);
    },
  },

  /**
   * 驳回后重新提交：status 2 → 0，重新进入待审核队列。
   * 不直接恢复营业，避免「驳回 → 一键恢复」绕过审核。
   */
  'POST /api/admin/shop/resubmit': {
    auth: 'admin',
    perm: 'shop:shop:audit',
    handle: function (ctx) {
      const shopId = num(ctx.q.shopId);
      const s = (ctx.d.shops || []).filter(function (x) { return Number(x.shopId) === shopId; })[0];
      if (!s) throw bizError(40020, '店铺不存在');
      if (Number(s.status) !== E.shopStatus.REJECTED) throw bizError(40921, '只有已驳回店铺可以重新提交');
      const before = { status: s.status };
      const resubmitKey = 'shop-resubmit:' + s.shopId + ':' + String(s.auditTime || s.auditReason || Date.now());
      s.status = E.shopStatus.PENDING;
      s.auditReason = '';
      s.auditTime = '';
      adminRules.writeOperationLog(ctx.d, ctx.admin, '店铺管理', '重新提交审核',
        String(s.shopId), s.name, before, { status: s.status });
      adminRules.pushAdminMessage(ctx.d, 'order', '店铺重新提交审核',
        '店铺「' + s.name + '」已重新提交，请审核', '/shop?status=0', resubmitKey);
      ctx.save();
      return shopListRow(ctx.d, s);
    },
  },

  /**
   * 入驻审核
   * result=1 通过（status 0 → 1）；result=2 驳回（status 0 → 2，必填原因）
   */
  'POST /api/admin/shop/audit': {
    auth: 'admin',
    perm: 'shop:shop:audit',
    handle: function (ctx) {
      const shopId = num(ctx.q.shopId);
      if (!shopId) throw bizError(40002, 'shopId 必填');
      const result = num(ctx.q.result);
      if (result !== 1 && result !== 2) throw bizError(40002, '审核结果无效（1 通过 / 2 驳回）');
      const reason = str(ctx.q.reason).trim();
      if (result === 2 && !reason) throw bizError(40008, '驳回原因必填');

      const s = (ctx.d.shops || []).filter(function (x) {
        return Number(x.shopId) === shopId;
      })[0];
      if (!s) throw bizError(40020, '店铺不存在');
      if (Number(s.status) !== E.shopStatus.PENDING) {
        throw bizError(40920, '该店铺已审核，请刷新后重试');
      }

      /*
       * 证照门禁（《电子商务法》第二十七条）：通过审核前必须已完成主体核验登记。
       * 驳回**不**校验 —— 缺材料的店正是该被驳回的对象，
       * 如果缺证照连驳回都拦，运营就只能卡着不处理，队列永远清不掉。
       */
      if (result === 1) {
        const elig = shopLicense.auditEligibility(s);
        if (!elig.ok) {
          throw bizError(40030, '证照未就绪，不能通过审核：' + elig.reason);
        }
      }

      const before = { status: s.status };
      s.status = result === 1 ? E.shopStatus.OPEN : E.shopStatus.REJECTED;
      // 审核通过即视为运营已看过证照原件并完成核验，落核验时间供监管追溯
      if (result === 1) {
        s.licenseVerifiedAt = Date.now();
        s.licenseRejectReason = '';
      }
      s.auditTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      s.auditReason = result === 2 ? reason : '';

      /**
       * 审核通过即开通商家后台账号（商家 = 店铺 = 助残农户，见 merchantAccount.js）。
       * 此前店铺审核只管主体，后台账号要靠运营在「系统管理」手建 + 线下发 123456，
       * 而建号接口又没有归属入参 —— 店铺与账号从来没在流程上接上。
       * 幂等：同一家店重复审核不会开出第二个工号。
       */
      const opened = result === 1 ? merchantAccount.openForSubject(ctx.d, { shopId: shopId }, ctx.admin) : null;

      adminRules.writeOperationLog(ctx.d, ctx.admin, '店铺管理',
        result === 1 ? '店铺审核通过' : '店铺审核驳回',
        String(s.shopId), s.name, before, { status: s.status, reason: reason });
      adminRules.pushAdminMessage(ctx.d, 'order',
        result === 1 ? '店铺已审核通过' : '店铺审核未通过',
        '店铺「' + s.name + '」' + (result === 1
          ? '已通过审核，可以营业。商家工号 ' + opened.account + '，激活码 ' + opened.activateCode
            + '（' + util.formatTime(opened.activateExpireAt, 'YYYY-MM-DD HH:mm') + ' 前有效，请转交商家）'
          : '未通过审核：' + reason),
        '/shop',
        'shop-audit-admin:' + s.shopId + ':' + s.status);
      merchantNotify.pushToShop(
        ctx.d, s.shopId, 'cert',
        result === 1 ? '店铺审核已通过' : '店铺审核未通过',
        result === 1
          ? '「' + s.name + '」已通过审核，可以营业。请使用商家后台账号登录。'
          : '「' + s.name + '」审核未通过：' + reason + '。请修改后重新提交。',
        'shop-audit:' + s.shopId + ':' + s.status
      );
      ctx.save();
      const out = shopListRow(ctx.d, s);
      if (opened && out.merchantAccount) {
        // 激活码只在这次审核响应里回传；账号列表不下发码，运营弄丢就走重发接口换一张
        out.merchantAccount.activateCode = opened.activateCode;
        out.merchantAccount.activateExpireAt = opened.activateExpireAt;
      }
      return out;
    },
  },

  /**
   * 启停店铺
   * status=1 → 3 停业；status=3 → 1 复业；status=0/2 不在此接口处理（走 audit）
   */
  /**
   * 确认主体证照已核验
   *
   * 为什么需要独立动作：营业中的店铺换执照后，save 会把 licenseVerifiedAt 清零
   * （否则「换了张别人的执照，系统还显示已核验」），但它的 status 仍是 1，
   * 走不了 audit（audit 只收 status=0，否则 40920）。
   * 没有这个接口，店就一直停在「待核验」，运营手上没有任何补救动作。
   */
  'POST /api/admin/shop/verify-license': {
    auth: 'admin',
    perm: 'shop:shop:audit',
    handle: function (ctx) {
      const shopId = num(ctx.q.shopId);
      if (!shopId) throw bizError(40002, 'shopId 必填');
      const s = (ctx.d.shops || []).filter(function (x) {
        return Number(x.shopId) === shopId;
      })[0];
      if (!s) throw bizError(40020, '店铺不存在');

      /*
       * 两个动作：pass（核验通过）/ reject（驳回并告知原因）。
       *
       * 驳回**不**校验四要素 —— 材料不齐、照片糊、主体名与执照对不上，
       * 正是要驳回的情形。这里再拦一道，运营就只能先把数据补全才能驳回，
       * 等于逼着人「替商家填一遍」，商家的错误反而被平台抹平了。
       */
      const action = str(ctx.q.action || 'pass').trim();
      if (action === 'reject') {
        const reason = String(ctx.q.reason || '').trim();
        if (!reason) throw bizError(40002, '请填写驳回原因，商家需要知道改哪里');
        if (reason.length > 200) throw bizError(40002, '驳回原因不超过 200 字');

        const beforeReject = {
          licenseVerifiedAt: Number(s.licenseVerifiedAt || 0),
          licenseRejectReason: s.licenseRejectReason || '',
        };
        s.licenseVerifiedAt = 0;
        s.licenseRejectReason = reason;
        adminRules.writeOperationLog(ctx.d, ctx.admin, '店铺管理', '驳见证照',
          String(s.shopId), s.name, beforeReject, {
            entityType: s.entityType || '',
            licenseRejectReason: reason,
          });
        merchantNotify.pushToShop(ctx.d, s.shopId, 'cert', '证照核验未通过',
          '「' + s.name + '」的主体证照未通过核验：' + reason + '。请修改后重新提交。',
          'shop-license-reject:' + s.shopId + ':' + Date.now());
        ctx.save();
        return shopLicense.summaryOf(s);
      }
      if (action !== 'pass') throw bizError(40002, 'action 只能是 pass 或 reject');

      const elig = shopLicense.auditEligibility(s);
      if (!elig.ok) throw bizError(40030, '证照未就绪，不能确认核验：' + elig.reason);

      const before = { licenseVerifiedAt: Number(s.licenseVerifiedAt || 0) };
      s.licenseVerifiedAt = Date.now();
      // 通过即清掉驳回记录，否则商家端还挂着上一次的「未通过」理由
      s.licenseRejectReason = '';
      adminRules.writeOperationLog(ctx.d, ctx.admin, '店铺管理', '核验证照',
        String(s.shopId), s.name, before, {
          entityType: s.entityType || '',
          // 证号不进操作日志正文：日志可被多人查阅，证照号属于主体敏感信息，
          // 需要追溯时到店铺详情看（那里有权限控制）
          licenseExpire: s.licenseExpire || '',
          licenseVerifiedAt: s.licenseVerifiedAt,
        });
      ctx.save();
      return shopLicense.summaryOf(s);
    },
  },

  'POST /api/admin/shop/status': {
    auth: 'admin',
    perm: 'shop:shop:status',
    handle: function (ctx) {
      const shopId = num(ctx.q.shopId);
      if (!shopId) throw bizError(40002, 'shopId 必填');
      const target = num(ctx.q.status);
      if (target !== E.shopStatus.OPEN && target !== E.shopStatus.SUSPENDED) {
        throw bizError(40002, '目标状态无效（1 营业 / 3 停业）');
      }
      const s = (ctx.d.shops || []).filter(function (x) {
        return Number(x.shopId) === shopId;
      })[0];
      if (!s) throw bizError(40020, '店铺不存在');
      if (Number(s.status) === E.shopStatus.PENDING || Number(s.status) === E.shopStatus.REJECTED) {
        throw bizError(40921, '待审核 / 已驳回店铺不能直接启停，请先走审核流程');
      }
      if (Number(s.status) === target) {
        throw bizError(40922, '店铺当前已是该状态');
      }
      /*
       * 复业门禁：证照不合格不允许重新开业。
       *
       * 审核环节已经拦住「首次开业」，但「停业 → 复业」是一条绕过审核的旁路：
       * 一家店停了大半年、执照到期了，运营点一下「复业」就又能卖货，
       * 等于给第二十七条的核验义务开了后门。这里与 audit 用同一套口径。
       */
      if (target === E.shopStatus.OPEN) {
        const el = shopLicense.auditEligibility(s);
        if (!el.ok) throw bizError(40030, '证照未通过核验，不能复业：' + el.reason);
      }

      const before = { status: s.status };
      s.status = target;
      adminRules.writeOperationLog(ctx.d, ctx.admin, '店铺管理',
        target === E.shopStatus.OPEN ? '店铺复业' : '店铺停业',
        String(s.shopId), s.name, before, { status: s.status });
      if (target === E.shopStatus.SUSPENDED) {
        adminRules.pushAdminMessage(ctx.d, 'order', '店铺已停业',
          '店铺「' + s.name + '」已停业，C 端不再展示，已成立的订单按原履约流程完成',
          '/shop', 'shop-status-admin:' + s.shopId + ':' + target);
      }
      merchantNotify.pushToShop(
        ctx.d, s.shopId, 'order',
        target === E.shopStatus.OPEN ? '店铺已复业' : '店铺已停业',
        target === E.shopStatus.OPEN
          ? '「' + s.name + '」已恢复营业，C 端可正常展示。'
          : '「' + s.name + '」已被平台停业，C 端不再展示；已成立订单按原履约流程完成。',
        'shop-status:' + s.shopId + ':' + target
      );
      ctx.save();
      return shopListRow(ctx.d, s);
    },
  },

  /**
   * 批量刷新坐标缺失店铺的 geo_hash
   * 仅对 lng/lat 已补但 geoHash 为空的店铺生效；返回刷新条数
   */
  'POST /api/admin/shop/refresh-geo': {
    auth: 'admin',
    perm: 'shop:shop:save',
    handle: function (ctx) {
      let refreshed = 0;
      const ids = [];
      (ctx.d.shops || []).forEach(function (s) {
        if (!hasGeo(s)) return;
        const newHash = geo.encode(Number(s.lng), Number(s.lat));
        if (newHash !== s.geoHash) {
          s.geoHash = newHash;
          refreshed += 1;
          ids.push(s.shopId);
        }
      });
      if (refreshed > 0) {
        adminRules.writeOperationLog(ctx.d, ctx.admin, '店铺管理', '批量刷新坐标',
          ids.length + ' 家', ids.join(','), {}, { refreshed: refreshed });
        ctx.save();
      }
      return { refreshed: refreshed, total: (ctx.d.shops || []).length };
    },
  },
};
