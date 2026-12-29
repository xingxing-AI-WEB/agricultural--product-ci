// MySQL 8 驱动（直连查库版）
//
// 与早期版本的区别：**不再常驻内存镜像**。
//   - 每个请求/任务调用 readScope()：从 MySQL 读出所需集合，装上变更追踪代理
//   - 处理完业务后 commit(scope)：只把「脏实体」写回（upsert / delete），事务提交
//   - 业务代码依旧通过 store.load() 拿到当前作用域的快照，所以 routes / rules 无需改写
//
// 这样任意多个服务实例共用同一个数据库即可保持一致，不再依赖进程内存。

const config = require('../config');
const scope = require('../scope');
const snapshotTiers = require('../snapshotTiers');
const { trackSnapshot, wrapSnapshot, COLLECTION_PK } = require('../track');
const { buildSeed } = require('../seed');
const BIZ = config.BIZ;
const { relinkSkus } = require('../hydrate');

let mysql = null;
let pool = null;
let snapshotCache = null;
let snapshotCacheAt = 0;
let snapshotLoading = null;
/**
 * 快照代际：invalidate 时自增。
 *
 * 为什么需要：一次「重建快照」可能正好跨过库存释放/扣减的提交窗口 ——
 * 它读到的是旧库存，却在新一代缓存已清空之后才返回，把旧数据又写回缓存。
 * 结果就是「订单已超时取消，库存却还是占用值」，要等缓存过期才恢复。
 * 带上代际后，过期代际的构建结果只服务当前请求，不再回填缓存。
 */
let snapshotGeneration = 0;

// 默认关闭快照缓存：多实例下写后读可能命中其它进程的旧快照；如确认单实例可显式开启
const SNAPSHOT_CACHE_MS = Math.max(0, Number(process.env.XZ_SNAPSHOT_CACHE_MS || 0));

/*
 * 快照体量护栏（架构守卫，见 docs/架构评审报告）。
 *
 * 背景：每次请求会把 SPECS 里 55 个集合全量载入并 structuredClone 一份。
 * 实测单份快照在 capacityGuard 严重阈值下约 300MB，而请求并发闸门
 * (requestGate MAX_ACTIVE) 默认 24 —— 峰值量级达 GB，属于 OOM 而非"慢"。
 *
 * 这里只做两件不改变行为的事：
 *   ① 记录每份快照的行数与构建/克隆耗时，经 /api/health/detail 暴露，
 *      让"接口变慢"能立刻归因到快照膨胀；
 *   ② 提供可选的硬上限 XZ_SNAPSHOT_MAX_ROWS（默认 0=关闭）。
 *      设了才在超限时提前返回 50301，把 OOM 换成明确的可重试错误。
 *      默认关闭是为了不让本地联调和老库被无意挡死。
 */
const SNAPSHOT_MAX_ROWS = Math.max(0, Number(process.env.XZ_SNAPSHOT_MAX_ROWS || 0));
let snapshotMetrics = {
  rows: 0, tables: 0, buildMs: 0, cloneMs: 0, builds: 0, clones: 0, at: 0, peakRows: 0,
};

function invalidateSnapshotCache() {
  snapshotGeneration += 1;
  snapshotCache = null;
  snapshotCacheAt = 0;
  snapshotLoading = null;
}

function driver() {
  if (!mysql) {
    try {
      mysql = require('mysql2/promise');
    } catch (e) {
      throw new Error('未安装 mysql2，请先在 server 目录执行：npm install（或用 DB_DRIVER=json 走文件存储）');
    }
  }
  return mysql;
}

function getPool() {
  if (!pool) pool = driver().createPool(config.mysql);
  return pool;
}

/** null 透传（快照里「未配置」用 NULL 表达，不能落成 0） */
function nullOr(v) {
  return v === null || v === undefined ? null : Number(v);
}

function parseJson(v, fallback) {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'object') return v;
  try {
    return JSON.parse(v);
  } catch (e) {
    return fallback;
  }
}

function bool(v) {
  return v ? 1 : 0;
}

/**
 * InnoDB 的死锁/锁等待是**瞬态错误**：官方建议「回滚后重试」。
 * 这里给写事务统一加上重试，避免偶发并发把这一个请求打成 500。
 */
function isRetryable(e) {
  return !!e && (
    ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'PROTOCOL_CONNECTION_LOST',
      'ECONNRESET', 'ETIMEDOUT', 'ER_CON_COUNT_ERROR', 'PROTOCOL_SEQUENCE_TIMEOUT']
      .indexOf(e.code) > -1 ||
    /Deadlock|Lock wait timeout|connection is in closed state|connection lost|ECONNRESET/i
      .test(e.message || '')
  );
}

function sleep(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

async function withRetry(fn, attempts) {
  const max = attempts || 3;
  let lastError = null;
  for (let i = 0; i < max; i++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      if (!isRetryable(e) || i === max - 1) throw e;
      await sleep(30 * (i + 1) + Math.floor(Math.random() * 30));
    }
  }
  throw lastError;
}

// ------------------------------------------------------------------ 表映射

const SPECS = [
  {
    collection: 'categories', table: 'categories', pk: 'category_key',
    to: function (c) {
      return {
        category_key: c.categoryKey, name: c.name, hero_image: c.heroImage || '',
        parent_key: c.parentKey || '', nature_code: c.natureCode || '',
        level: Number(c.level || 1), selectable: c.selectable === false ? 0 : 1,
        qualification_policy_code: c.qualificationPolicyCode || '',
        status: c.status === undefined ? 1 : Number(c.status),
        sort: c.sort || 0,
      };
    },
    from: function (r) {
      return {
        categoryKey: r.category_key, name: r.name, heroImage: r.hero_image,
        parentKey: r.parent_key || '', natureCode: r.nature_code || '',
        level: Number(r.level || 1), selectable: !!r.selectable,
        qualificationPolicyCode: r.qualification_policy_code || '',
        status: Number(r.status === undefined ? 1 : r.status), sort: r.sort,
      };
    },
  },
  {
    collection: 'farmers', table: 'farmers', pk: 'farmer_id',
    to: function (f) {
      return {
        farmer_id: f.farmerId,
        merchant_key: f.merchantKey || null,
        // 多租户（2026-11-06）：0 表示未认领，必须写 NULL，否则多个未认领农户会撞唯一键
        user_id: Number(f.userId || 0) || null,
        name: f.name, contact_name: f.contactName || '',
        region: f.region || '',
        region_json: JSON.stringify(f.regionJson || (Array.isArray(f.region) ? f.region : [])),
        village: f.village || '',
        region_full: f.regionFull || '', disability_type: f.disabilityType || '',
        disability_level: Number(f.disabilityLevel || 0),
        business_type: f.businessType || '', cert_status: f.certStatus || 0,
        income_total: f.incomeTotal || 0, phone: f.phone || '',
        id_card_no: f.idCardNo || '', disability_card_no: f.disabilityCardNo || '', story: f.story || '',
        // 故事流视频通道：三列都必须在这里落地，否则 MySQL 下视频地址会被静默丢弃
        video_url: f.videoUrl || '', video_poster: f.videoPoster || '',
        video_duration_sec: Number(f.videoDurationSec) || 0,
        enroll_code: f.enrollCode || '',
      };
    },
    from: function (r) {
      return {
        farmerId: r.farmer_id, userId: Number(r.user_id || 0) || 0,
        merchantKey: r.merchant_key || '',
        name: r.name, contactName: r.contact_name || '',
        region: r.region, regionJson: parseJson(r.region_json, []), village: r.village,
        regionFull: r.region_full, disabilityType: r.disability_type,
        disabilityLevel: Number(r.disability_level || 0),
        businessType: r.business_type,
        certStatus: r.cert_status, incomeTotal: Number(r.income_total),
        phone: r.phone, idCardNo: r.id_card_no, disabilityCardNo: r.disability_card_no, story: r.story,
        videoUrl: r.video_url || '', videoPoster: r.video_poster || '',
        videoDurationSec: Number(r.video_duration_sec || 0),
        enrollCode: r.enroll_code || '',
      };
    },
  },
  {
    collection: 'farmerQualifications', table: 'farmer_qualifications', pk: 'qualification_id',
    to: function (q) {
      return {
        qualification_id: q.qualificationId, farmer_id: q.farmerId,
        type_code: q.typeCode || '', certificate_no: q.certificateNo || '',
        issuer: q.issuer || '', valid_from: q.validFrom || '', valid_to: q.validTo || '',
        file_name: q.fileName || '', file_url: q.fileUrl || '',
        status: q.status || 'pending', source: q.source || 'goods',
        reviewed_by: Number(q.reviewedBy || 0), review_time: q.reviewTime || '',
        create_time: q.createTime || '', update_time: q.updateTime || '',
      };
    },
    from: function (r) {
      return {
        qualificationId: Number(r.qualification_id), farmerId: Number(r.farmer_id),
        typeCode: r.type_code || '', certificateNo: r.certificate_no || '',
        issuer: r.issuer || '', validFrom: r.valid_from || '', validTo: r.valid_to || '',
        fileName: r.file_name || '', fileUrl: r.file_url || '',
        status: r.status || 'pending', source: r.source || 'goods',
        reviewedBy: Number(r.reviewed_by || 0), reviewTime: r.review_time || '',
        createTime: r.create_time || '', updateTime: r.update_time || '',
      };
    },
  },
  {
    collection: 'farmerStores', table: 'farmer_stores', pk: 'store_id',
    to: function (s) {
      return {
        store_id: s.storeId, farmer_id: s.farmerId, store_name: s.storeName,
        logo: s.logo || '', intro: s.intro || '',
        dispatch_contact_name: s.dispatchContactName || '',
        dispatch_phone: s.dispatchPhone || '', dispatch_region: s.dispatchRegion || '',
        dispatch_address: s.dispatchAddress || '', status: s.status || 'active',
        onboard_time: s.onboardTime || '', create_time: s.createTime || '',
        update_time: s.updateTime || '',
      };
    },
    from: function (r) {
      return {
        storeId: Number(r.store_id), farmerId: Number(r.farmer_id), storeName: r.store_name,
        logo: r.logo || '', intro: r.intro || '',
        dispatchContactName: r.dispatch_contact_name || '',
        dispatchPhone: r.dispatch_phone || '', dispatchRegion: r.dispatch_region || '',
        dispatchAddress: r.dispatch_address || '', status: r.status || 'active',
        onboardTime: r.onboard_time || '', createTime: r.create_time || '',
        updateTime: r.update_time || '',
      };
    },
  },
  {
    collection: 'pickupPoints', table: 'pickup_points', pk: 'pickup_point_id',
    to: function (p) {
      return {
        pickup_point_id: p.pickupPointId, store_id: p.storeId, farmer_id: p.farmerId,
        legacy_shop_id: p.legacyShopId || 0, name: p.name, point_type: p.pointType || 'pickup',
        contact_name: p.contactName || '', contact_phone: p.contactPhone || '',
        province: p.province || '', city: p.city || '', district: p.district || '',
        address: p.address || '', lng: p.lng || 0, lat: p.lat || 0, geo_hash: p.geoHash || '',
        business_hours: p.businessHours || '', pickup_enabled: p.pickupEnabled ? 1 : 0,
        status: p.status || 'active', audit_status: p.auditStatus || 'approved',
        audit_reason: p.auditReason || '', create_time: p.createTime || '',
        update_time: p.updateTime || '',
      };
    },
    from: function (r) {
      return {
        pickupPointId: Number(r.pickup_point_id), storeId: Number(r.store_id),
        farmerId: Number(r.farmer_id), legacyShopId: Number(r.legacy_shop_id || 0),
        name: r.name, pointType: r.point_type || 'pickup',
        contactName: r.contact_name || '', contactPhone: r.contact_phone || '',
        province: r.province || '', city: r.city || '', district: r.district || '',
        address: r.address || '', lng: Number(r.lng || 0), lat: Number(r.lat || 0),
        geoHash: r.geo_hash || '', businessHours: r.business_hours || '',
        pickupEnabled: !!r.pickup_enabled, status: r.status || 'active',
        auditStatus: r.audit_status || 'approved', auditReason: r.audit_reason || '',
        createTime: r.create_time || '', updateTime: r.update_time || '',
      };
    },
  },
  {
    collection: 'goods', table: 'goods', pk: 'goods_id',
    to: function (g) {
      return {
        goods_id: g.goodsId, name: g.name, category_key: g.categoryKey, farmer_id: g.farmerId,
        farmer_name: g.farmerName || '', farmer_region: g.farmerRegion || '',
        price: g.price || 0, origin_price: g.originPrice || 0, main_image: g.mainImage || '',
        images: JSON.stringify(g.images || []), tags: JSON.stringify(g.tags || []),
        services: JSON.stringify(g.services || []), specs: JSON.stringify(g.specs || []),
        is_charity: g.isCharity ? 1 : 0, is_handmade: g.isHandmade ? 1 : 0,
        goods_type: Number(g.goodsType || 1),
        license_type: g.licenseType || '',
        license_url: g.licenseUrl || '',
        license_issuer: g.licenseIssuer || '',
        video_url: g.videoUrl || '',
        video_poster: g.videoPoster || '',
        primary_video_id: Number(g.primaryVideoId || 0),
        sold_count: g.soldCount || 0, stock: g.stock || 0, weight_g: g.weightG || 0, status: g.status,
        offline_reason: g.offlineReason || '', offline_suggestion: g.offlineSuggestion || '',
        offline_by_admin_id: g.offlineByAdminId || 0, offline_by_name: g.offlineByName || '',
        offline_time: g.offlineTime || '', review_status: g.reviewStatus || '',
        review_submit_time: g.reviewSubmitTime || '',
        sort: g.sort || 0, description: g.desc || '',
        // v0.4 社区电商
        shop_id: g.shopId || 0,
        lng: g.lng || 0, lat: g.lat || 0, geo_hash: g.geoHash || '',
        fulfill_types: JSON.stringify(g.fulfillTypes || ['delivery']),
      };
    },
    from: function (r) {
      return {
        goodsId: r.goods_id, name: r.name, categoryId: r.category_key, categoryKey: r.category_key,
        farmerId: r.farmer_id, farmerName: r.farmer_name, farmerRegion: r.farmer_region,
        price: Number(r.price), originPrice: Number(r.origin_price), mainImage: r.main_image,
        images: parseJson(r.images, []), tags: parseJson(r.tags, []), services: parseJson(r.services, []),
        specs: parseJson(r.specs, []), isCharity: r.is_charity, isHandmade: r.is_handmade,
        goodsType: Number(r.goods_type || 1), licenseType: r.license_type || '',
        licenseUrl: r.license_url || '', licenseIssuer: r.license_issuer || '',
        videoUrl: r.video_url || '', videoPoster: r.video_poster || '',
        primaryVideoId: Number(r.primary_video_id || 0),
        soldCount: r.sold_count, soldText: '月销' + r.sold_count, stock: r.stock, weightG: Number(r.weight_g || 0), status: r.status,
        offlineReason: r.offline_reason || '', offlineSuggestion: r.offline_suggestion || '',
        offlineByAdminId: Number(r.offline_by_admin_id || 0), offlineByName: r.offline_by_name || '',
        offlineTime: r.offline_time || '', reviewStatus: r.review_status || '',
        reviewSubmitTime: r.review_submit_time || '',
        sort: r.sort, desc: r.description || '',
        // v0.4
        shopId: r.shop_id || 0,
        lng: Number(r.lng), lat: Number(r.lat), geoHash: r.geo_hash,
        fulfillTypes: parseJson(r.fulfill_types, ['delivery']),
      };
    },
    /** SKU 视作商品的子表：商品被改写（如运营端重建规格）时一并重建 */
    children: [
      {
        table: 'skus',
        columns: ['sku_id', 'goods_id', 'spec_name', 'price', 'stock', 'sold_count'],
        keyColumn: 'goods_id',
        rows: function (g) {
          return (g.skus || []).map(function (s) {
            return [s.skuId, g.goodsId, s.specName, s.price || 0, s.stock || 0, s.soldCount || 0];
          });
        },
      },
    ],
  },
  {
    collection: 'skus', table: 'skus', pk: 'sku_id', after: ['goods'],
    to: function (s) {
      return {
        sku_id: s.skuId, goods_id: s.goodsId, spec_name: s.specName,
        price: s.price || 0, stock: s.stock || 0, sold_count: s.soldCount || 0,
      };
    },
    from: function (r) {
      return {
        skuId: r.sku_id, goodsId: r.goods_id, specName: r.spec_name,
        price: Number(r.price), stock: r.stock, soldCount: r.sold_count,
      };
    },
  },
  {
    // 商品评价（2026-11-16）：详情页「商品评价(X) · 好评率 XX%」与列表卡片的
    // 评价口径必须双库一致，因此评价必须落表，而不是只写在 JSON 快照里。
    collection: 'reviews', table: 'reviews', pk: 'id',
    to: function (r) {
      return {
        id: r.id, order_no: r.orderNo || '', goods_id: r.goodsId || 0,
        sku_id: r.skuId || 0, shop_id: r.shopId || 0, farmer_id: r.farmerId || 0,
        goods_name: r.goodsName || '', goods_image: r.goodsImage || '',
        user_id: r.userId || 0,
        nickname: r.nickname || '', nickname_masked: r.nicknameMasked ? 1 : 0,
        rating: r.rating || 5, content: r.content || '',
        spec_text: r.specText || '', status: r.status === undefined ? 1 : Number(r.status),
        sort: r.sort || 0, create_time: r.createTime || '',
        reply_content: r.replyContent || '', reply_time: r.replyTime || '',
        reply_by_name: r.replyByName || '',
      };
    },
    from: function (r) {
      return {
        id: Number(r.id), orderNo: r.order_no || '', goodsId: Number(r.goods_id),
        skuId: Number(r.sku_id || 0), shopId: Number(r.shop_id || 0),
        farmerId: Number(r.farmer_id || 0),
        goodsName: r.goods_name || '', goodsImage: r.goods_image || '',
        userId: Number(r.user_id),
        nickname: r.nickname || '', nicknameMasked: !!r.nickname_masked,
        rating: Number(r.rating || 5), content: r.content || '', specText: r.spec_text || '',
        status: Number(r.status), sort: Number(r.sort || 0), createTime: r.create_time || '',
        replyContent: r.reply_content || '', replyTime: r.reply_time || '',
        replyByName: r.reply_by_name || '',
      };
    },
  },
  {
    // 违禁词库（2026-11-16）：运营可增删启停；商品保存时按启用词校验
    collection: 'bannedWords', table: 'banned_words', pk: 'id',
    to: function (r) {
      return {
        id: r.id, word: r.word || '', category: r.category || '其他违规',
        level: r.level === 'warn' ? 'warn' : 'block',
        enabled: Number(r.enabled) === 0 ? 0 : 1,
        create_time: r.createTime || '', update_time: r.updateTime || '',
      };
    },
    from: function (r) {
      return {
        id: Number(r.id), word: r.word || '', category: r.category || '其他违规',
        level: r.level === 'warn' ? 'warn' : 'block',
        enabled: Number(r.enabled) === 0 ? 0 : 1,
        createTime: r.create_time || '', updateTime: r.update_time || '',
      };
    },
  },
  {
    // 平台设置（设计稿 A45）：单行表，id 恒为 1，保存即覆盖；历史留痕走 audit_logs
    collection: 'platformSettings', table: 'platform_settings', pk: 'id',
    to: function (r) {
      return {
        id: Number(r.id) || 1,
        platform_name: r.platformName || '乡善集',
        app_id: r.appId || '',
        operator_subject: r.operatorSubject || '',
        icp_no: r.icpNo || '',
        service_fee_bp: Number(r.serviceFeeBp) || 0,
        tech_fee_mode: r.techFeeMode || 'order',
        tax_rate_bp: Number(r.taxRateBp) || 0,
        damage_window_days: Number(r.damageWindowDays) || 0,
        auto_confirm_days: Number(r.autoConfirmDays) || 0,
        after_sale_days: Number(r.afterSaleDays) || 0,
        deliver_hours: Number(r.deliverHours) || 0,
        overtime_remind_hours: Number(r.overtimeRemindHours) || 0,
        express_whitelist: r.expressWhitelist || '',
        remote_provinces: r.remoteProvinces || '',
        license_public: Number(r.licensePublic) === 0 ? 0 : 1,
        food_qual_required: Number(r.foodQualRequired) === 0 ? 0 : 1,
        material_auto_delete: Number(r.materialAutoDelete) === 1 ? 1 : 0,
        sensitive_mask: Number(r.sensitiveMask) === 0 ? 0 : 1,
        update_time: r.updateTime || '',
        /* 内容运营（A45 / M29 启动页 / M47 证书 / M52 开屏活动位） */
        launch_slogan_top: r.launchSloganTop || '',
        launch_hero_title: r.launchHeroTitle || '',
        launch_hero_side: r.launchHeroSide || '',
        launch_note1: r.launchNote1 || '',
        launch_note2: r.launchNote2 || '',
        launch_note3: r.launchNote3 || '',
        launch_go_text: r.launchGoText || '',
        launch_foot_tip: r.launchFootTip || '',
        app_subtitle: r.appSubtitle || '',
        cert_slogan: r.certSlogan || '',
        cert_hero_slogan: r.certHeroSlogan || '',
        cert_copy_tpl: r.certCopyTpl || '',
        stay_tip_suffix: r.stayTipSuffix || '',
        splash_campaign_url: r.splashCampaignUrl || '',
        splash_campaign_enabled: Number(r.splashCampaignEnabled) === 1 ? 1 : 0,
        /* 客服与主体公示 */
        service_phone: r.servicePhone || '',
        service_wechat: r.serviceWechat || '',
        service_qr_url: r.serviceQrUrl || '',
      };
    },
    from: function (r) {
      return {
        id: Number(r.id) || 1,
        platformName: r.platform_name || '乡善集',
        appId: r.app_id || '',
        operatorSubject: r.operator_subject || '',
        icpNo: r.icp_no || '',
        serviceFeeBp: Number(r.service_fee_bp) || 0,
        techFeeMode: r.tech_fee_mode || 'order',
        taxRateBp: Number(r.tax_rate_bp) || 0,
        damageWindowDays: Number(r.damage_window_days) || 0,
        autoConfirmDays: Number(r.auto_confirm_days) || 0,
        afterSaleDays: Number(r.after_sale_days) || 0,
        deliverHours: Number(r.deliver_hours) || 0,
        overtimeRemindHours: Number(r.overtime_remind_hours) || 0,
        expressWhitelist: r.express_whitelist || '',
        remoteProvinces: r.remote_provinces || '',
        licensePublic: Number(r.license_public) === 0 ? 0 : 1,
        foodQualRequired: Number(r.food_qual_required) === 0 ? 0 : 1,
        materialAutoDelete: Number(r.material_auto_delete) === 1 ? 1 : 0,
        sensitiveMask: Number(r.sensitive_mask) === 0 ? 0 : 1,
        updateTime: r.update_time || '',
        /* 内容运营（A45 / M29 启动页 / M47 证书 / M52 开屏活动位） */
        launchSloganTop: r.launch_slogan_top || '',
        launchHeroTitle: r.launch_hero_title || '',
        launchHeroSide: r.launch_hero_side || '',
        launchNote1: r.launch_note1 || '',
        launchNote2: r.launch_note2 || '',
        launchNote3: r.launch_note3 || '',
        launchGoText: r.launch_go_text || '',
        launchFootTip: r.launch_foot_tip || '',
        appSubtitle: r.app_subtitle || '',
        certSlogan: r.cert_slogan || '',
        certHeroSlogan: r.cert_hero_slogan || '',
        certCopyTpl: r.cert_copy_tpl || '',
        stayTipSuffix: r.stay_tip_suffix || '',
        splashCampaignUrl: r.splash_campaign_url || '',
        splashCampaignEnabled: Number(r.splash_campaign_enabled) === 1 ? 1 : 0,
        /* 客服与主体公示 */
        servicePhone: r.service_phone || '',
        serviceWechat: r.service_wechat || '',
        serviceQrUrl: r.service_qr_url || '',
      };
    },
  },
  {
    collection: 'addresses', table: 'addresses', pk: 'address_id',
    to: function (a) {
      return {
        address_id: a.addressId, user_id: a.userId, name: a.name, phone: a.phone,
        region: a.region || '', detail: a.detail || '', is_default: a.isDefault ? 1 : 0,
        addr_type: a.addrType || 1,
        // v0.4：配送距离以地址坐标为准，MySQL 必须与 JSON 驱动对齐，
        // 否则配送链路会因「Unknown column lng」整条挂掉
        lng: Number(a.lng || 0), lat: Number(a.lat || 0),
      };
    },
    from: function (r) {
      return {
        addressId: r.address_id, userId: r.user_id, name: r.name, phone: r.phone,
        region: r.region, detail: r.detail, isDefault: r.is_default,
        addrType: r.addr_type || 1,
        lng: Number(r.lng || 0), lat: Number(r.lat || 0),
      };
    },
  },
  {
    collection: 'carts', table: 'carts', pk: 'cart_id',
    to: function (c) {
      return {
        cart_id: c.cartId, user_id: c.userId, goods_id: c.goodsId, sku_id: c.skuId,
        qty: c.qty, checked: c.checked ? 1 : 0, added_at: c.addedAt || 0,
      };
    },
    from: function (r) {
      return {
        cartId: r.cart_id, userId: r.user_id, goodsId: r.goods_id, skuId: r.sku_id,
        qty: r.qty, checked: !!r.checked, addedAt: Number(r.added_at),
      };
    },
  },
  {
    collection: 'orders', table: 'orders', pk: 'order_no',
    to: function (o) {
      return {
        order_no: o.orderNo, user_id: o.userId, status: o.status, create_time: o.createTime,
        pay_time: o.payTime === undefined ? null : o.payTime,
        ship_time: o.shipTime === undefined ? null : o.shipTime,
        receive_time: o.receiveTime === undefined ? null : o.receiveTime,
        finish_time: o.finishTime === undefined ? null : o.finishTime,
        cancel_time: o.cancelTime === undefined ? null : o.cancelTime,
        total_amount: o.totalAmount || 0, freight_amount: o.freightAmount || 0, pay_amount: o.payAmount || 0,
        payment_mode: o.paymentMode || '', payment_status: o.paymentStatus || 'unpaid',
        out_trade_no: o.outTradeNo || '', transaction_id: o.transactionId || '', prepay_id: o.prepayId || '',
        remark: o.remark || '', receiver_name: o.receiverName || '', receiver_phone: o.receiverPhone || '',
        receiver_address: o.receiverAddress || '',
        express: o.express ? JSON.stringify(o.express) : null,
        refund: o.refund ? JSON.stringify(o.refund) : null,
        urge_count: o.urgeCount || 0,
        urge_times: JSON.stringify(o.urgeTimes || []),
        after_sale_result: o.afterSaleResult || '',
        cancel_reason: o._cancelReason || '',
        // 批次 4：全国快递（自提与距离字段已删）
        shop_id: o.shopId || 0, fulfill_type: o.fulfillType || 0,
        deliver_time: o.deliverTime || null,
        delivery_fee: o.deliveryFee || 0,
        parent_order_no: o.parentOrderNo || '',
        inviter_user_id: o.inviterUserId || 0,
        // 内容归因（S3）：下单时定格的来源视频 id，用于背景看板「进店→下单」归因
        source_story_video_id: Number(o.sourceStoryVideoId || 0),
        // 跨端一致性（2026-11-03）：乐观锁 / 退款前状态快照 / 金额构成固化
        // 抵扣额不落库时，DB 里 pay_amount 与 total+运费 对不上，对账必然断裂。
        // 恒等式（R6）：pay_amount = total_amount + delivery_fee - discount_fen - deduct_fen
        //   discount_fen 平台优惠（券/活动，本期恒 0）
        //   deduct_fen   历史自购抵扣兼容字段（新订单恒为 0）
        version: Number(o.version || 0),
        status_before_refund: o.statusBeforeRefund === undefined ? -1 : Number(o.statusBeforeRefund),
        discount_fen: Number(o.discountFen || 0),
        // 金额构成明细：本期业务未用，但列已在 schema 里；不写会被审计判为“静默丢列”
        discount_detail: o.discountDetail === undefined ? null : JSON.stringify(o.discountDetail),
        freight_detail: o.freightDetail === undefined ? null : JSON.stringify(o.freightDetail),
        deduct_fen: Number(o.deductFen || 0),
      };
    },
    from: function (r) {
      const discountDetail = parseJson(r.discount_detail, null);
      return {
        orderNo: r.order_no, userId: r.user_id, status: r.status, createTime: Number(r.create_time),
        payTime: r.pay_time === null ? null : Number(r.pay_time),
        shipTime: r.ship_time === null ? null : Number(r.ship_time),
        receiveTime: r.receive_time === null ? null : Number(r.receive_time),
        finishTime: r.finish_time === null ? null : Number(r.finish_time),
        cancelTime: r.cancel_time === null ? null : Number(r.cancel_time),
        totalAmount: Number(r.total_amount), freightAmount: Number(r.freight_amount),
        payAmount: Number(r.pay_amount), paymentMode: r.payment_mode || '',
        paymentStatus: r.payment_status || 'unpaid',
        outTradeNo: r.out_trade_no || '', transactionId: r.transaction_id || '', prepayId: r.prepay_id || '',
        remark: r.remark, receiverName: r.receiver_name,
        receiverPhone: r.receiver_phone, receiverAddress: r.receiver_address,
        express: parseJson(r.express, null), refund: parseJson(r.refund, null),
        urgeCount: r.urge_count, urgeTimes: parseJson(r.urge_times, []),
        afterSaleResult: r.after_sale_result, _cancelReason: r.cancel_reason || '',
        // 批次 4：全国快递（自提与距离字段已删）
        shopId: r.shop_id || 0, fulfillType: r.fulfill_type || 0,
        deliverTime: r.deliver_time === null ? null : Number(r.deliver_time),
        deliveryFee: Number(r.delivery_fee),
        parentOrderNo: r.parent_order_no || '',
        inviterUserId: r.inviter_user_id || 0,
        // 内容归因（S3）：下单时定格的来源视频 id
        sourceStoryVideoId: Number(r.source_story_video_id || 0),
        // 跨端一致性（2026-11-03）
        version: Number(r.version || 0),
        statusBeforeRefund: r.status_before_refund === undefined || r.status_before_refund === null
          ? -1 : Number(r.status_before_refund),
        discountFen: Number(r.discount_fen || 0),
        discountDetail: discountDetail,
        loveDeductFen: Number(discountDetail && discountDetail.loveDeductFen || 0),
        loveDeductLove: Number(discountDetail && discountDetail.loveDeductLove || 0),
        loveDeductRate: Number(discountDetail && discountDetail.loveDeductRate || 0),
        freightDetail: parseJson(r.freight_detail, null),
        deductFen: Number(r.deduct_fen || 0),
        // 乐观锁：读到的版本号，写回时做 CAS 比对（见 writeEntity）。新单无此字段 → 直插
        _versionLoaded: Number(r.version || 0),
      };
    },
    /** 乐观锁：写回前先按读到的 version 抢占，被别的实例改过则整单失败 */
    cas: {
      sql: 'UPDATE `orders` SET `version` = ? WHERE `order_no` = ? AND `version` = ?',
      loadedField: '_versionLoaded',
    },
    /** 实体写回时顺带同步子表 */
    children: [
      {
        table: 'order_items',
        // 明细行落门店快照：订单归属门店的判据（R13）不能只靠主表
        columns: ['order_no', 'goods_id', 'sku_id', 'goods_name', 'spec', 'image', 'price', 'qty',
          'farmer_id', 'farmer_name', 'farmer_income', 'shop_id'],
        keyColumn: 'order_no',
        rows: function (o) {
          return (o.items || []).map(function (it) {
            return [o.orderNo, it.goodsId, it.skuId, it.goodsName || '', it.spec || '', it.image || '',
              it.price || 0, it.qty || 0, it.farmerId || 0, it.farmerName || '', it.farmerIncome || 0,
              Number(o.shopId || 0)];
          });
        },
      },
    ],
  },
  {
    collection: 'paymentTransactions', table: 'payment_transactions', pk: 'id',
    to: function (p) {
      return {
        order_no: p.orderNo, provider: p.provider || 'mock', provider_mode: p.providerMode || 'mock',
        sub_mchid: p.subMchid || '',
        out_trade_no: p.outTradeNo, transaction_id: p.transactionId || '', prepay_id: p.prepayId || '',
        amount_fen: p.amountFen || 0, payer_openid: p.payerOpenid || '',
        status: p.status || 'pending', callback_event_id: p.callbackEventId || '',
        success_time: p.successTime || null, raw: p.raw ? JSON.stringify(p.raw) : null,
        create_time: p.createTime || Date.now(), update_time: p.updateTime || Date.now(),
      };
    },
    from: function (r) {
      return {
        id: Number(r.id), orderNo: r.order_no, provider: r.provider, providerMode: r.provider_mode,
        subMchid: r.sub_mchid || '',
        outTradeNo: r.out_trade_no, transactionId: r.transaction_id || '', prepayId: r.prepay_id || '',
        amountFen: Number(r.amount_fen), payerOpenid: r.payer_openid || '',
        status: r.status, callbackEventId: r.callback_event_id || '',
        successTime: r.success_time === null ? null : Number(r.success_time),
        raw: parseJson(r.raw, null), createTime: Number(r.create_time), updateTime: Number(r.update_time),
      };
    },
  },
  {
    collection: 'paymentNotifyEvents', table: 'payment_notify_events', pk: 'event_id',
    to: function (e) {
      return {
        event_id: e.eventId, provider: e.provider || 'mock', event_type: e.eventType || 'payment.success',
        order_no: e.orderNo || '', transaction_id: e.transactionId || '', amount_fen: e.amountFen || 0,
        payload: e.payload ? JSON.stringify(e.payload) : null, status: e.status || 'processed',
        message: e.message || '', create_time: e.createTime || Date.now(),
        process_time: e.processTime || Date.now(),
      };
    },
    from: function (r) {
      return {
        eventId: r.event_id, provider: r.provider, eventType: r.event_type,
        orderNo: r.order_no, transactionId: r.transaction_id, amountFen: Number(r.amount_fen),
        payload: parseJson(r.payload, null), status: r.status, message: r.message,
        createTime: Number(r.create_time), processTime: Number(r.process_time),
      };
    },
  },
  {
    collection: 'refundTransactions', table: 'refund_transactions', pk: 'id',
    to: function (r0) {
      return {
        refund_no: r0.refundNo, out_refund_no: r0.outRefundNo, order_no: r0.orderNo,
        out_trade_no: r0.outTradeNo || '', transaction_id: r0.transactionId || '',
        amount_fen: r0.amountFen || 0, status: r0.status || 'pending_audit',
        reason: r0.reason || '', channel_refund_id: r0.channelRefundId || '',
        notify_event_id: r0.notifyEventId || '',
        state_history: r0.stateHistory ? JSON.stringify(r0.stateHistory) : null,
        success_time: r0.successTime || null,
        create_time: r0.createTime || Date.now(), update_time: r0.updateTime || Date.now(),
      };
    },
    from: function (r) {
      return {
        id: Number(r.id), refundNo: r.refund_no, outRefundNo: r.out_refund_no, orderNo: r.order_no,
        outTradeNo: r.out_trade_no || '', transactionId: r.transaction_id || '',
        amountFen: Number(r.amount_fen), status: r.status, reason: r.reason,
        channelRefundId: r.channel_refund_id || '', notifyEventId: r.notify_event_id || '',
        stateHistory: parseJson(r.state_history, []), successTime: r.success_time === null ? null : Number(r.success_time),
        createTime: Number(r.create_time), updateTime: Number(r.update_time),
      };
    },
  },
  {
    collection: 'messages', table: 'messages', pk: 'msg_id',
    to: function (m) {
      return {
        msg_id: m.msgId, user_id: m.userId, type: m.type, scope: m.scope || 'user',
        title: m.title,
        content: m.content, time: m.time, read_flag: m.read ? 1 : 0,
        goods_id: Number(m.goodsId || 0),
        notice_key: m.noticeKey || '',
      };
    },
    from: function (r) {
      return {
        msgId: r.msg_id, userId: r.user_id, type: r.type,
        scope: r.scope === 'merchant' ? 'merchant' : 'user',
        title: r.title,
        content: r.content, time: r.time, read: !!r.read_flag,
        goodsId: Number(r.goods_id || 0),
        noticeKey: r.notice_key || '',
      };
    },
  },
  {
    collection: 'adminMessages', table: 'admin_messages', pk: 'id',
    to: function (m) {
      return {
        id: m.id, type: m.type, title: m.title, content: m.content, link: m.link || '',
        read_flag: m.readFlag ? 1 : 0, notice_key: m.noticeKey || '',
        target_role: m.targetRole || '',
        create_time: m.createTime || '',
      };
    },
    from: function (r) {
      return {
        id: r.id, type: r.type, title: r.title, content: r.content, link: r.link,
        readFlag: !!r.read_flag, noticeKey: r.notice_key || '',
        targetRole: r.target_role || '', createTime: r.create_time,
      };
    },
  },
  {
    collection: 'banners', table: 'banners', pk: 'id',
    to: function (b) {
      return {
        id: b.id, title: b.title || '', image: b.image || '', position: b.position || 'home_main',
        link_type: b.linkType || '', link_value: String(b.linkValue === undefined ? '' : b.linkValue),
        sort: b.sort || 0, status: b.status === undefined ? 1 : b.status,
        impressions: b.impressions || 0, click_count: b.clickCount || 0,
        start_time: b.startTime || '', end_time: b.endTime || '', create_time: b.createTime || '',
      };
    },
    from: function (r) {
      return {
        id: r.id, title: r.title, image: r.image, position: r.position, linkType: r.link_type,
        linkValue: r.link_value, sort: r.sort, status: r.status, impressions: Number(r.impressions),
        clickCount: Number(r.click_count), startTime: r.start_time, endTime: r.end_time, createTime: r.create_time,
      };
    },
  },
  {
    collection: 'contents', table: 'contents', pk: 'id',
    to: function (c) {
      return {
        id: c.id, title: c.title, content_type: c.contentType, cover_image: c.coverImage,
        body: c.body, farmer_id: c.farmerId, read_count: c.readCount || 0, status: c.status,
        audit_status: c.auditStatus, audit_by: c.auditBy || '', audit_time: c.auditTime || '',
        publish_time: c.publishTime || '', submit_by: c.submitBy || '', create_time: c.createTime || '',
      };
    },
    from: function (r) {
      return {
        id: r.id, title: r.title, contentType: r.content_type, coverImage: r.cover_image, body: r.body,
        farmerId: r.farmer_id, readCount: r.read_count, status: r.status, auditStatus: r.audit_status,
        auditBy: r.audit_by, auditTime: r.audit_time, publishTime: r.publish_time,
        submitBy: r.submit_by, createTime: r.create_time,
      };
    },
  },
  {
    collection: 'charityProjects', table: 'charity_projects', pk: 'project_id',
    to: function (p) {
      return {
        project_id: p.projectId || 1,
        title: p.title || '',
        sub_title: p.subTitle || '',
        cover: p.cover || '',
        intro: p.intro || '',
        goal_fen: Number(p.goalFen || 0),
        outcomes: JSON.stringify(p.outcomes || []),
        updates: JSON.stringify(p.updates || []),
        status: Number(p.status === undefined ? 1 : p.status),
        recommended: p.recommended ? 1 : 0,
        sort: Number(p.sort || 0),
        start_time: p.startTime || '',
        end_time: p.endTime || '',
        /*
         * P1（2026-11-30 T3 字段契约，列由 C1 统一落库、charityProject.js 消费）：
         * audit_status 0 待审 / 1 通过 / 2 驳回。to() 对 undefined（列上线前的存量快照行）
         * 默认写 1（存量行=通过），新项目必须由调用方显式传 0 —— 映射层不替业务拍板。
         */
        audit_status: p.auditStatus === undefined || p.auditStatus === null
          ? 1 : Number(p.auditStatus),
        audit_note: p.auditNote || '',
        audit_time: p.auditTime || '',
        audit_admin_name: p.auditAdminName || '',
        update_time: p.updateTime || '',
        // L4 受益农户（逗号分隔 id 串；空 = 未设置）
        beneficiary_farmer_ids: p.beneficiaryFarmerIds || '',
      };
    },
    from: function (r) {
      return {
        projectId: Number(r.project_id),
        title: r.title || '',
        subTitle: r.sub_title || '',
        cover: r.cover || '',
        intro: r.intro || '',
        goalFen: Number(r.goal_fen || 0),
        outcomes: parseJson(r.outcomes, []),
        updates: parseJson(r.updates, []),
        status: Number(r.status === undefined || r.status === null ? 1 : r.status),
        recommended: Number(r.recommended) === 1,
        sort: Number(r.sort || 0),
        startTime: r.start_time || '',
        endTime: r.end_time || '',
        // 与 to() 同口径：缺失/null（极端情况下列还没迁移）按存量行=通过兜底
        auditStatus: r.audit_status === undefined || r.audit_status === null
          ? 1 : Number(r.audit_status),
        auditNote: r.audit_note || '',
        auditTime: r.audit_time || '',
        auditAdminName: r.audit_admin_name || '',
        updateTime: r.update_time || '',
        beneficiaryFarmerIds: r.beneficiary_farmer_ids || '',
      };
    },
  },
  {
    collection: 'farmerMaterials', table: 'farmer_cert_records', pk: 'farmer_id',
    to: function (m) {
      return {
        farmer_id: m.farmerId, cert_status: m.certStatus || 0, submit_time: m.submitTime || 0,
        audit_time: m.auditTime || 0, audit_reason: m.auditReason || '',
        material_deleted: m.materialDeleted ? 1 : 0, materials: JSON.stringify(m.materials || []),
      };
    },
    from: function (r) {
      return {
        farmerId: r.farmer_id, certStatus: r.cert_status, submitTime: Number(r.submit_time),
        auditTime: Number(r.audit_time), auditReason: r.audit_reason,
        materialDeleted: !!r.material_deleted, materials: parseJson(r.materials, []),
      };
    },
  },
  {
    collection: 'farmerIncome', table: 'farmer_income', pk: 'income_id',
    to: function (r0) {
      return {
        income_id: r0.incomeId, farmer_id: r0.farmerId, order_no: r0.orderNo, date: r0.date,
        goods_name: r0.goodsName, spec: r0.spec, qty: r0.qty, amount_fen: r0.amountFen,
        income_fen: r0.incomeFen, entry_type: r0.entryType || 'income',
        refund_no: r0.refundNo || '', original_income_id: r0.originalIncomeId || 0,
        settle_status: r0.settleStatus, settle_date: r0.settleDate || '',
      };
    },
    from: function (r) {
      return {
        incomeId: r.income_id, farmerId: r.farmer_id, orderNo: r.order_no, date: r.date,
        goodsName: r.goods_name, spec: r.spec, qty: r.qty, amountFen: Number(r.amount_fen),
        incomeFen: Number(r.income_fen), entryType: r.entry_type || 'income',
        refundNo: r.refund_no || '', originalIncomeId: Number(r.original_income_id || 0),
        settleStatus: r.settle_status, settleDate: r.settle_date,
      };
    },
  },
  {
    collection: 'settlements', table: 'settlements', pk: 'settlement_no',
    to: function (s) {
      return {
        settlement_no: s.settlementNo, farmer_id: s.farmerId, farmer_name: s.farmerName,
        period_start: s.periodStart, period_end: s.periodEnd, order_count: s.orderCount,
        income_fen: s.incomeFen, deduct_debt_fen: s.deductDebtFen, actual_fen: s.actualFen,
        status: s.status, voucher_url: s.voucherUrl || '', remark: s.remark || '',
        operator_id: s.operatorId, settle_time: s.settleTime || '', create_time: s.createTime || '',
        // 问题6：老数据隔离标记（1=新数据 / 0=老系统迁移），查询层 filterLegacy 按它过滤
        data_version: s.dataVersion === undefined || s.dataVersion === null ? 1 : Number(s.dataVersion),
      };
    },
    from: function (r) {
      return {
        settlementNo: r.settlement_no, farmerId: r.farmer_id, farmerName: r.farmer_name,
        periodStart: r.period_start, periodEnd: r.period_end, orderCount: r.order_count,
        incomeFen: Number(r.income_fen), deductDebtFen: Number(r.deduct_debt_fen),
        actualFen: Number(r.actual_fen), status: r.status, voucherUrl: r.voucher_url,
        remark: r.remark, operatorId: r.operator_id, settleTime: r.settle_time, createTime: r.create_time,
        // 问题6：老数据隔离标记，routes/admin/settlement.js 的 filterLegacy/markLegacy 靠它生效
        dataVersion: Number(r.data_version === undefined || r.data_version === null ? 1 : r.data_version),
      };
    },
  },
  {
    collection: 'debts', table: 'debts', pk: 'id',
    to: function (x) {
      return {
        id: x.id, farmer_id: x.farmerId, farmer_name: x.farmerName, order_no: x.orderNo,
        refund_no: x.refundNo, amount_fen: x.amountFen, status: x.status,
        deduct_settlement_no: x.deductSettlementNo || '', create_time: x.createTime || '',
        // 问题6：老数据隔离标记（1=新数据 / 0=老系统迁移）
        data_version: x.dataVersion === undefined || x.dataVersion === null ? 1 : Number(x.dataVersion),
      };
    },
    from: function (r) {
      return {
        id: r.id, farmerId: r.farmer_id, farmerName: r.farmer_name, orderNo: r.order_no,
        refundNo: r.refund_no, amountFen: Number(r.amount_fen), status: r.status,
        deductSettlementNo: r.deduct_settlement_no, createTime: r.create_time,
        // 问题6：老数据隔离标记
        dataVersion: Number(r.data_version === undefined || r.data_version === null ? 1 : r.data_version),
      };
    },
  },
  {
    collection: 'roles', table: 'roles', pk: 'id',
    to: function (r) {
      return {
        id: r.id, role_code: r.roleCode, role_name: r.roleName,
        builtin: r.builtin ? 1 : 0, status: r.status, remark: r.remark || '',
      };
    },
    from: function (r) {
      return {
        id: r.id, roleCode: r.role_code, roleName: r.role_name, builtin: !!r.builtin,
        status: r.status, remark: r.remark, permissions: [],
      };
    },
    children: [
      {
        table: 'role_permissions',
        columns: ['role_code', 'permission'],
        keyColumn: 'role_code',
        rows: function (r) { return (r.permissions || []).map(function (p) { return [r.roleCode, p]; }); },
      },
    ],
  },
  {
    collection: 'adminUsers', table: 'admin_users', pk: 'admin_id',
    to: function (a) {
      return {
        admin_id: a.adminId, account: a.account, password: a.password, name: a.name,
        org_name: a.orgName || '',
        // 商家归属：决定 merchantScope 的数据域，平台账号为 0
        shop_id: Number(a.shopId || 0), farmer_id: Number(a.farmerId || 0),
        status: a.status === undefined ? 1 : a.status,
        mfa_enabled: a.mfaEnabled ? 1 : 0, last_login_time: a.lastLoginTime || '',
        mfa_secret: a.mfaSecret || '', fail_count: a.failCount || 0,
        locked_until: a.lockedUntil || 0, password_updated_at: a.passwordUpdatedAt || '',
        token_version: Number(a.tokenVersion || 0),
        // 商家账号首设密码用的一次性激活码（见 merchantAccount.js）
        activate_code: a.activateCode || '', activate_expire_at: a.activateExpireAt || 0,
        // 绑定的小程序用户：**已被 merchant_members 取代**（plans/009）。
        // 恒 0、无业务读写方；merchantOwnership 里那条分支只为兼容存量数据保留。
        // 新代码不要往这里写 —— 单列存不了「换人后保留历史」，也进不了商家工作台。
        mp_user_id: Number(a.mpUserId || 0),
      };
    },
    from: function (r) {
      return {
        adminId: r.admin_id, account: r.account, password: r.password, name: r.name,
        orgName: r.org_name, shopId: Number(r.shop_id || 0), farmerId: Number(r.farmer_id || 0),
        // MFA 已下线（2026-11-17）：忽略存量库的 mfa_enabled，登录不再要求动态码
        status: r.status, mfaEnabled: false,
        lastLoginTime: r.last_login_time, roleCodes: [],
        mfaSecret: r.mfa_secret || '', failCount: r.fail_count || 0,
        lockedUntil: Number(r.locked_until || 0), passwordUpdatedAt: r.password_updated_at || '',
        tokenVersion: Number(r.token_version || 0),
        activateCode: r.activate_code || '', activateExpireAt: Number(r.activate_expire_at || 0),
        mpUserId: Number(r.mp_user_id || 0),
      };
    },
    children: [
      {
        table: 'admin_roles',
        columns: ['admin_id', 'role_code'],
        keyColumn: 'admin_id',
        rows: function (a) { return (a.roleCodes || []).map(function (c) { return [a.adminId, c]; }); },
      },
    ],
  },
  // ============================================================ 商家代管人（plans/009）
  /*
   * 一个店铺多个操作人：助残农户常由家人代为发货。
   *
   * ⚠️ 只加表映射不够 —— 这两个集合还必须登记进 track.js 的 COLLECTION_PK，
   * 否则 change tracker 收不到 push/字段赋值，commitScope 的「只写脏实体」
   * 会把绑定关系**静默丢掉**（表现为「兑换成功但工作台还是进不去」）。
   *
   * ⚠️ from 里所有数值列必须 Number()：MySQL 返回的是字符串，
   * 前端拿到 "0" 做 `=== 0` 会走错分支（plans/008 踩过 status 被 `||` 抹成 1）。
   */
  {
    collection: 'merchantMembers', table: 'merchant_members', pk: 'member_id',
    to: function (m) {
      return {
        member_id: m.memberId,
        mp_user_id: Number(m.mpUserId || 0),
        admin_id: Number(m.adminId || 0),
        shop_id: Number(m.shopId || 0),
        farmer_id: Number(m.farmerId || 0),
        // 未知角色原样落库，不要兜成 deliver —— 兜底等于把未知档位悄悄提权
        role: m.role || 'deliver',
        status: m.status === undefined ? 1 : Number(m.status),
        bind_time: Number(m.bindTime || 0),
        unbind_time: Number(m.unbindTime || 0),
        bind_by: Number(m.bindBy || 0),
      };
    },
    from: function (r) {
      return {
        memberId: Number(r.member_id),
        mpUserId: Number(r.mp_user_id || 0),
        adminId: Number(r.admin_id || 0),
        shopId: Number(r.shop_id || 0),
        farmerId: Number(r.farmer_id || 0),
        role: r.role || 'deliver',
        status: Number(r.status === undefined || r.status === null ? 1 : r.status),
        bindTime: Number(r.bind_time || 0),
        unbindTime: Number(r.unbind_time || 0),
        bindBy: Number(r.bind_by || 0),
      };
    },
  },
  {
    collection: 'merchantInvites', table: 'merchant_invites', pk: 'invite_id',
    to: function (i) {
      return {
        invite_id: i.inviteId,
        code: i.code || '',
        shop_id: Number(i.shopId || 0),
        farmer_id: Number(i.farmerId || 0),
        admin_id: Number(i.adminId || 0),
        expire_at: Number(i.expireAt || 0),
        used_at: Number(i.usedAt || 0),
        used_by: Number(i.usedBy || 0),
      };
    },
    from: function (r) {
      return {
        inviteId: Number(r.invite_id),
        code: r.code || '',
        shopId: Number(r.shop_id || 0),
        farmerId: Number(r.farmer_id || 0),
        adminId: Number(r.admin_id || 0),
        expireAt: Number(r.expire_at || 0),
        usedAt: Number(r.used_at || 0),
        usedBy: Number(r.used_by || 0),
      };
    },
  },
  // ============================================================ v0.4 社区电商转型
  {
    collection: 'shops', table: 'shops', pk: 'shop_id',
    to: function (s) {
      return {
        shop_id: s.shopId,
        /*
         * 跨端一致性（2026-11-03）：农户即商家，一家店只能归属一个农户。
         * 这一列此前**漏了映射**——seed.js 与 admin/shop.js 一直有 farmerId，
         * 但写库时被丢掉，于是商品表上的 farmer_id 与 shop_id 各挂各的，
         * 出现「农户 A 供货、门店 B 卖货」：结算给谁、助残溯源给谁都对不上。
         * 未关联用 NULL（不是 0）：uk_farmer 唯一键允许多个 NULL，
         * 但不允许两家店挂同一个农户 —— 1:1 由数据库保证。
         */
        farmer_id: s.farmerId === 0 || s.farmerId === undefined || s.farmerId === null
          ? null : Number(s.farmerId),
        name: s.name, owner_user_id: s.ownerUserId || 0, shop_type: s.shopType || 1,
        // 商家后台归属账号（此前漏了映射，开通的账号在 MySQL 下静默丢失）
        owner_admin_id: s.ownerAdminId || 0,
        wechat_sub_mchid: s.wechatSubMchid || '',
        logo: s.logo || '', cover: JSON.stringify(s.cover || []), intro: s.intro || '', phone: s.phone || '',
        // 店铺公告（2026-12-07，设计稿 M44）：缺这一行映射会让商家填的公告写库即丢
        notice: s.notice || '',
        province: s.province || '', city: s.city || '', district: s.district || '', address: s.address || '',
        lng: s.lng || 0, lat: s.lat || 0, geo_hash: s.geoHash || '',
        delivery_enabled: s.deliveryEnabled === false || Number(s.deliveryEnabled) === 0 ? 0 : 1,
        /*
         * 这三个字段必须用「未定义」判断，不能用 `|| 默认值`。
         * 0 是合法配置（免运费 / 不设包邮门槛 / 不限起送），
         * 用 `||` 会把商家辛苦设的 0 元改成默认 3 元运费 ——
         * 表现就是「后台设了 0，下单还是收 3 块」，且刷新后台又显示 3 元。
         */
        delivery_fee_fen: (s.deliveryFeeFen === undefined || s.deliveryFeeFen === null)
          ? BIZ.fulfill.deliveryFeeFen : Number(s.deliveryFeeFen),
        free_delivery_fen: (s.freeDeliveryFen === undefined || s.freeDeliveryFen === null)
          ? BIZ.fulfill.freeDeliveryFen : Number(s.freeDeliveryFen),
        min_order_fen: (s.minOrderFen === undefined || s.minOrderFen === null)
          ? BIZ.fulfill.minOrderFen : Number(s.minOrderFen),
        freight_template_id: s.freightTemplateId || 0,
        business_hours: s.businessHours || '08:00-21:00',
        avg_prepare_min: s.avgPrepareMin || BIZ.fulfill.avgPrepareMin,
        // 门店平台费率只作历史字段保留（不参与分账）；不再兜 BIZ.platform.rate 硬编码
        platform_rate: s.platformRate !== undefined ? s.platformRate : 0,
        settle_cycle: s.settleCycle || 'T+1',
        status: s.status === undefined ? 1 : s.status,
        score: s.score || 5.00, sold_count: s.soldCount || 0,
        // 商家确认店铺设置的时间戳（毫秒）；0 = 从未确认过运费/起送价
        setup_time: Number(s.setupTime || 0),
        /*
         * 主体证照：运营核验登记（《电商法》第二十七条）。
         * 这里**不能**用 `|| ''` 兜住缺列的情况——缺列会由上面的 AUTO_DDL 自愈，
         * 如果这里静默兜空，证照就变成"永远存不进去但也不报错"，
         * 而审核门禁又会一直拦着商店开业，运营完全查不出原因。
         */
        entity_type: s.entityType || '',
        license_no: s.licenseNo || '',
        license_name: s.licenseName || '',
        license_img: s.licenseImg || '',
        license_expire: s.licenseExpire || '',
        license_verified_at: Number(s.licenseVerifiedAt || 0),
        license_submit_at: Number(s.licenseSubmitAt || 0),
        license_reject_reason: s.licenseRejectReason || '',
        audit_reason: s.auditReason || '', audit_time: s.auditTime || '',
        create_time: s.createTime || '',
      };
    },
    from: function (r) {
      return {
        shopId: r.shop_id,
        farmerId: r.farmer_id === null || r.farmer_id === undefined ? null : Number(r.farmer_id),
        name: r.name, ownerUserId: r.owner_user_id, shopType: r.shop_type,
        ownerAdminId: Number(r.owner_admin_id || 0),
        wechatSubMchid: r.wechat_sub_mchid || '',
        logo: r.logo, cover: parseJson(r.cover, []), intro: r.intro, phone: r.phone,
        // 店铺公告（2026-12-07，设计稿 M44）
        notice: r.notice || '',
        province: r.province, city: r.city, district: r.district, address: r.address,
        lng: Number(r.lng), lat: Number(r.lat), geoHash: r.geo_hash,
        deliveryEnabled: !!r.delivery_enabled,
        deliveryFeeFen: Number(r.delivery_fee_fen),
        freeDeliveryFen: Number(r.free_delivery_fen), minOrderFen: Number(r.min_order_fen),
        freightTemplateId: Number(r.freight_template_id || 0),
        businessHours: r.business_hours, avgPrepareMin: r.avg_prepare_min,
        platformRate: Number(r.platform_rate),
        settleCycle: r.settle_cycle,
        status: r.status, score: Number(r.score), soldCount: r.sold_count,
        setupTime: Number(r.setup_time || 0),
        // 主体证照（缺列时 AUTO_DDL 会补；老数据为 ''，即「未登记」）
        entityType: r.entity_type || '',
        licenseNo: r.license_no || '',
        licenseName: r.license_name || '',
        licenseImg: r.license_img || '',
        licenseExpire: r.license_expire || '',
        licenseVerifiedAt: Number(r.license_verified_at || 0),
        licenseSubmitAt: Number(r.license_submit_at || 0),
        licenseRejectReason: r.license_reject_reason || '',
        auditReason: r.audit_reason || '', auditTime: r.audit_time || '',
        createTime: r.create_time,
      };
    },
  },
  {
    collection: 'freightTemplates', table: 'freight_templates', pk: 'id',
    to: function (t) {
      return {
        id: t.id, name: t.name || '',
        base_fee_fen: t.baseFeeFen || 0, free_threshold_fen: t.freeThresholdFen || 0,
        min_order_fen: t.minOrderFen || 0,
        packaging_weight_g: t.packagingWeightG || 0,
        region_rules: JSON.stringify(t.regionRules || []),
        weight_billing: t.weightBilling ? 1 : 0,
        first_weight_g: t.firstWeightG || 1000,
        extra_weight_fee_fen: t.extraWeightFeeFen || 0,
        remote_provinces: (t.remoteProvinces || []).join(','),
        remote_surcharge_fen: t.remoteSurchargeFen || 0,
        // 免运费开关（2026-11-18）：0/1 存 TINYINT，缺列时由 AUTO_DDL 自动补
        free_shipping: t.freeShipping ? 1 : 0,
        enabled: t.enabled === false ? 0 : 1,
        create_time: t.createTime || '', update_time: t.updateTime || '',
      };
    },
    from: function (r) {
      return {
        id: Number(r.id), name: r.name,
        baseFeeFen: Number(r.base_fee_fen), freeThresholdFen: Number(r.free_threshold_fen),
        minOrderFen: Number(r.min_order_fen),
        packagingWeightG: Number(r.packaging_weight_g || 0),
        regionRules: parseJson(r.region_rules, []),
        weightBilling: !!r.weight_billing,
        firstWeightG: Number(r.first_weight_g || 1000),
        extraWeightFeeFen: Number(r.extra_weight_fee_fen || 0),
        remoteProvinces: String(r.remote_provinces || '').split(',').filter(Boolean),
        remoteSurchargeFen: Number(r.remote_surcharge_fen),
        freeShipping: !!Number(r.free_shipping || 0),
        enabled: !!r.enabled,
        createTime: r.create_time, updateTime: r.update_time,
      };
    },
  },
  {
    collection: 'distributors', table: 'distributors', pk: 'user_id',
    to: function (d) {
      return {
        user_id: d.userId, invite_code: d.inviteCode || '',
        inviter_user_id: d.inviterUserId || 0,
        bind_time: d.bindTime || 0, bind_source: d.bindSource || 'link',
        is_locked: d.isLocked === false ? 0 : 1,
        status: d.status === undefined ? 1 : d.status,
      };
    },
    from: function (r) {
      return {
        userId: r.user_id, inviteCode: r.invite_code,
        inviterUserId: r.inviter_user_id, bindTime: Number(r.bind_time),
        bindSource: r.bind_source, isLocked: !!r.is_locked, status: r.status,
      };
    },
  },
  {
    collection: 'commissionRecords', table: 'commission_records', pk: 'id',
    to: function (c) {
      return {
        // id 由应用侧 sequences.commission 生成（与 debts/banners 约定一致，不用 AUTO_INCREMENT）
        id: c.id,
        order_no: c.orderNo || '', order_item_id: c.orderItemId || 0,
        from_user_id: c.fromUserId || 0, to_user_id: c.toUserId || 0,
        commission_type: c.commissionType || 1, dist_level: c.distLevel || 1,
        share_role: c.shareRole || '',
        shop_id: c.shopId || 0,
        base_fen: c.baseFen || 0, rate: c.rate || 0, amount_fen: c.amountFen || 0,
        status: c.status === undefined ? 0 : c.status,
        freeze_until: c.freezeUntil || 0, settle_id: c.settleId || '',
        settle_no: c.settleNo || '',
        create_time: c.createTime || '',
      };
    },
    from: function (r) {
      return {
        id: r.id, orderNo: r.order_no, orderItemId: r.order_item_id,
        fromUserId: r.from_user_id, toUserId: r.to_user_id,
        commissionType: r.commission_type, distLevel: r.dist_level,
        shareRole: r.share_role || '',
        shopId: r.shop_id,
        baseFen: Number(r.base_fen), rate: Number(r.rate), amountFen: Number(r.amount_fen),
        status: r.status, freezeUntil: Number(r.freeze_until), settleId: r.settle_id,
        settleNo: r.settle_no || '',
        createTime: r.create_time,
      };
    },
  },
  {
    collection: 'merchantSettlements', table: 'merchant_settlements', pk: 'settlement_no',
    to: function (m) {
      return {
        settlement_no: m.settlementNo, order_no: m.orderNo || '',
        shop_id: m.shopId, shop_name: m.shopName || '',
        period_start: m.periodStart || '', period_end: m.periodEnd || '',
        order_count: m.orderCount || 0, gmv_fen: m.gmvFen || 0,
        freight_fen: m.freightFen || 0,
        platform_fee_fen: m.platformFeeFen || 0, dist_fee_fen: m.distFeeFen || 0,
        charity_fee_fen: m.charityFeeFen || 0,
        deduct_debt_fen: m.deductDebtFen || 0,
        actual_fen: m.actualFen || 0, pay_channel: m.payChannel || 'pending',
        source_type: m.sourceType || 'income', reverse_of: m.reverseOf || '',
        status: m.status === undefined ? 0 : m.status,
        version: Number(m.version || 0),
        // 数据版本（2026-12-07 补）：1=新数据 / 0=老系统迁移数据，用于隔离历史行。
        // 这一列此前只在 schema.sql 与 COLUMN_MIGRATIONS 里、to() 从不写，
        // 新建的结算单一律落默认 1 恰好正确 —— 但一旦要显式标记迁移行就写不进去。
        data_version: m.dataVersion === undefined || m.dataVersion === null
          ? 1 : Number(m.dataVersion),
        confirm_operator_id: Number(m.confirmOperatorId || 0),
        confirm_time: m.confirmTime || '',
        pay_operator_id: Number(m.payOperatorId || 0),
        paid_time: m.paidTime || '',
        voucher_url: m.voucherUrl || '', remark: m.remark || '',
        state_history: JSON.stringify(m.stateHistory || []),
        operator_id: m.operatorId || null, settle_time: m.settleTime || '',
        create_time: m.createTime || '',
      };
    },
    from: function (r) {
      return {
        settlementNo: r.settlement_no, orderNo: r.order_no || '',
        shopId: r.shop_id, shopName: r.shop_name,
        periodStart: r.period_start, periodEnd: r.period_end,
        orderCount: r.order_count, gmvFen: Number(r.gmv_fen),
        freightFen: Number(r.freight_fen || 0),
        platformFeeFen: Number(r.platform_fee_fen), distFeeFen: Number(r.dist_fee_fen),
        charityFeeFen: Number(r.charity_fee_fen || 0),
        deductDebtFen: Number(r.deduct_debt_fen),
        actualFen: Number(r.actual_fen), payChannel: r.pay_channel,
        sourceType: r.source_type || 'income', reverseOf: r.reverse_of || '',
        status: r.status,
        version: Number(r.version || 0), _versionLoaded: Number(r.version || 0),
        // 数据版本（2026-12-07 补 from）：NULL 视为 1（新数据），与 to() 默认一致
        dataVersion: Number(r.data_version === undefined || r.data_version === null
          ? 1 : r.data_version),
        confirmOperatorId: Number(r.confirm_operator_id || 0), confirmTime: r.confirm_time || '',
        payOperatorId: Number(r.pay_operator_id || 0), paidTime: r.paid_time || '',
        voucherUrl: r.voucher_url, remark: r.remark,
        stateHistory: parseJson(r.state_history, []),
        operatorId: r.operator_id, settleTime: r.settle_time, createTime: r.create_time,
      };
    },
    /** 退款回冲 / 打款并发：写回前按读到的 version 抢占 */
    cas: {
      sql: 'UPDATE `merchant_settlements` SET `version` = ? WHERE `settlement_no` = ? AND `version` = ?',
      loadedField: '_versionLoaded',
    },
  },
  {
    collection: 'platformLedger', table: 'platform_ledger', pk: 'id',
    to: function (p) {
      return {
        id: p.id,
        biz_type: p.bizType || 'order_in', order_no: p.orderNo || '',
        shop_id: p.shopId || 0, user_id: p.userId || 0,
        direction: p.direction || 1, amount_fen: p.amountFen || 0,
        balance_fen: p.balanceFen || 0,
        // 冲正链：运营端靠 reverse_of 判断「这笔已经冲过了」，漏映射会让重复冲正防护失效
        reverse_of: p.reverseOf || 0,
        // 并发抢占标记：人工冲正先条件更新原行，两个并发请求只有一个能成功
        adjusted_by: p.adjustedBy || 0,
        pay_channel: p.payChannel || 'pending',
        remark: p.remark || '',
        create_time: p.createTime || '',
      };
    },
    from: function (r) {
      return {
        id: r.id, bizType: r.biz_type, orderNo: r.order_no,
        shopId: r.shop_id, userId: r.user_id,
        direction: r.direction, amountFen: Number(r.amount_fen),
        balanceFen: Number(r.balance_fen),
        reverseOf: Number(r.reverse_of || 0),
        adjustedBy: Number(r.adjusted_by || 0),
        payChannel: r.pay_channel || 'pending',
        remark: r.remark,
        createTime: r.create_time,
      };
    },
  },
  // pickupRecords 集合已随自提下线删除（2026-10-27 批次 4），不再映射
  {
    collection: 'settlementConfigs', table: 'settlement_configs', pk: 'id',
    to: function (c) {
      return {
        id: c.id,
        level: c.level || 1,
        scope_id: String(c.scopeId === undefined || c.scopeId === null ? '0' : c.scopeId),
        config_json: typeof c.config === 'string' ? c.config : JSON.stringify(c.config || {}),
        version: c.version || 1,
        operator_id: c.operatorId || 0,
        operator_name: c.operatorName || '',
        create_time: c.createTime || '',
      };
    },
    from: function (r) {
      return {
        id: r.id, level: r.level, scopeId: r.scope_id,
        config: parseJson(r.config_json, {}),
        version: r.version, operatorId: r.operator_id,
        operatorName: r.operator_name, createTime: r.create_time,
      };
    },
  },
  {
    collection: 'settlementSnapshots', table: 'settlement_snapshots', pk: 'order_no',
    to: function (s) {
      return {
        order_no: s.orderNo,
        user_id: s.userId || 0,
        shop_id: s.shopId || 0,
        amount_fen: s.amountFen || 0,
        amount_mismatch_fen: s.amountMismatchFen || 0,
        freight_fen: s.freightFen || 0,
        supplier_fen: nullOr(s.supplierFen),
        platform_fen: nullOr(s.platformFen),
        promoter_fen: nullOr(s.promoterFen),
        pool_fen: nullOr(s.poolFen),
        no_referrer_owner: s.noReferrerOwner === null || s.noReferrerOwner === undefined
          ? 'legacy' : (s.noReferrerOwner || ''),
        subsidy_fen: s.subsidyFen || 0,
        rounding_fen: Number(s.roundingFen || 0),
        self_buy: s.selfBuy ? 1 : 0,
        settle_days: nullOr(s.settleDays),
        love_rate: nullOr(s.loveRate),
        status: s.status === undefined ? 0 : s.status,
        version: Number(s.version || 0),
        hold_reason: s.holdReason || '',
        settle_time: s.settleTime || '',
        recalc_at: s.recalcAt || '',
        chain_json: JSON.stringify(s.chain || []),
        lines_json: JSON.stringify(s.lines || []),
        create_time: s.createTime || '',
        update_time: s.updateTime || '',
      };
    },
    from: function (r) {
      const lines = parseJson(r.lines_json, []);
      return {
        orderNo: r.order_no, userId: r.user_id, shopId: r.shop_id,
        amountFen: Number(r.amount_fen), freightFen: Number(r.freight_fen),
        amountMismatchFen: Number(r.amount_mismatch_fen),
        supplierFen: nullOr(r.supplier_fen),
        platformFen: nullOr(r.platform_fen),
        promoterFen: nullOr(r.promoter_fen),
        poolFen: nullOr(r.pool_fen),
        noReferrerOwner: r.no_referrer_owner === 'legacy'
          ? null : (r.no_referrer_owner || ''),
        subsidyFen: Number(r.subsidy_fen),
        roundingFen: Number(r.rounding_fen || 0),
        loveSubsidyFen: lines.reduce(function (sum, line) {
          return sum + Number(line.loveDeductFen || 0);
        }, 0),
        selfBuy: !!r.self_buy,
        settleDays: nullOr(r.settle_days),
        loveRate: nullOr(r.love_rate),
        status: r.status,
        version: Number(r.version || 0), _versionLoaded: Number(r.version || 0),
        holdReason: r.hold_reason || '',
        settleTime: r.settle_time || '',
        recalcAt: r.recalc_at || '',
        chain: parseJson(r.chain_json, []),
        lines: lines,
        createTime: r.create_time, updateTime: r.update_time,
      };
    },
    /** 分账 / 回冲并发：写回前按读到的 version 抢占 */
    cas: {
      sql: 'UPDATE `settlement_snapshots` SET `version` = ? WHERE `order_no` = ? AND `version` = ?',
      loadedField: '_versionLoaded',
    },
  },
  {
    // 多用户改造（A3，2026-10-28）：mp_users 从单实体（LIMIT 1）变真集合
    collection: 'users', table: 'mp_users', pk: 'user_id',
    to: function (u) {
      return {
        user_id: u.userId, openid: u.openid || '', nickname: u.nickname || '', avatar: u.avatar || '',
        role_tag: u.roleTag || '', coupon_count: u.couponCount || 0, is_login: bool(u.isLogin),
        love_order_count_base: u.loveOrderCountBase || 0, love_point_base: u.lovePointBase || 0,
        invite_code: u.inviteCode || '', inviter_user_id: u.inviterUserId || 0,
        inviter_bind_time: u.inviterBindTime || 0,
        // P1-4：漏映射 = 认领标记静默丢失，dev 首个登录者不再续上 userId 1
        claimable: u.claimable === true ? 1 : 0,
      };
    },
    from: function (r) {
      return {
        userId: Number(r.user_id), openid: r.openid, nickname: r.nickname, avatar: r.avatar,
        roleTag: r.role_tag, couponCount: Number(r.coupon_count), isLogin: !!r.is_login,
        loveOrderCountBase: Number(r.love_order_count_base), lovePointBase: Number(r.love_point_base),
        inviteCode: r.invite_code || '', inviterUserId: Number(r.inviter_user_id) || 0,
        inviterBindTime: Number(r.inviter_bind_time) || 0,
        claimable: Number(r.claimable) === 1,
      };
    },
  },
  {
    // ---- 关爱他一下（2026-10-29）：关爱流水 + 静默关注 ----
    collection: 'careLogs', table: 'care_log', pk: 'id',
    to: function (x) {
      return { id: x.id, user_id: x.userId, farmer_id: x.farmerId,
               care_date: x.careDate, care_no: x.careNo, create_time: x.createTime };
    },
    from: function (r) {
      return { id: Number(r.id), userId: Number(r.user_id), farmerId: Number(r.farmer_id),
               careDate: r.care_date, careNo: r.care_no, createTime: r.create_time };
    },
  },
  {
    collection: 'follows', table: 'follows', pk: 'id',
    to: function (x) {
      return { id: x.id, user_id: x.userId, farmer_id: x.farmerId, follow_time: x.followTime };
    },
    from: function (r) {
      return { id: Number(r.id), userId: Number(r.user_id), farmerId: Number(r.farmer_id),
               followTime: Number(r.follow_time) };
    },
  },
  {
    collection: 'loveAccounts', table: 'love_accounts', pk: 'user_id',
    to: function (a) {
      return {
        user_id: a.userId, balance: a.balance || 0,
        total_in: a.totalIn || 0, total_out: a.totalOut || 0,
        /*
         * 透支标记（2026-12-04 补）：原先 to() 不写、from() 不读，
         * MySQL 驱动下 acc.overdraft 恒为 undefined，掉回只认 balance<0。
         * 加这一列后「追偿未清不清旗」才真的成立。
         */
        overdraft: a.overdraft ? 1 : 0,
        version: Number(a.version || 0),
        create_time: a.createTime || '', update_time: a.updateTime || '',
      };
    },
    from: function (r) {
      return {
        userId: Number(r.user_id), balance: Number(r.balance),
        totalIn: Number(r.total_in), totalOut: Number(r.total_out),
        overdraft: Number(r.overdraft || 0) === 1,
        version: Number(r.version || 0), _versionLoaded: Number(r.version || 0),
        createTime: r.create_time, updateTime: r.update_time,
      };
    },
    /** 并发兑换/捐赠/抵扣：写回前按读到的 version 抢占，防止余额覆盖 */
    cas: {
      sql: 'UPDATE `love_accounts` SET `version` = ? WHERE `user_id` = ? AND `version` = ?',
      loadedField: '_versionLoaded',
    },
  },
  {
    collection: 'storyVideos', table: 'story_videos', pk: 'story_video_id',
    to: function (v) {
      return {
        story_video_id: v.storyVideoId,
        farmer_id: Number(v.farmerId || 0),
        shop_id: Number(v.shopId || 0),
        goods_id: Number(v.goodsId || 0),
        primary_goods_id: Number(v.primaryGoodsId || v.goodsId || 0),
        scope_type: v.scopeType || 'farmer_story',
        display_name: v.displayName || '',
        title: v.title || '',
        description: v.description || '',
        source_name: v.sourceName || '',
        source_url: v.sourceUrl || '',
        video_url: v.videoUrl || '',
        poster_url: v.posterUrl || '',
        duration_sec: Number(v.durationSec || 0),
        width: Number(v.width || 0),
        height: Number(v.height || 0),
        bytes: Number(v.bytes || 0),
        status: v.status || 'uploaded',
        enabled: v.enabled ? 1 : 0,
        sort: Number(v.sort || 0),
        error_message: v.errorMessage || '',
        attempt_count: Number(v.attemptCount || 0),
        lease_until: Number(v.leaseUntil || 0),
        upload_admin_id: Number(v.uploadAdminId || 0),
        upload_admin_name: v.uploadAdminName || '',
        publish_time: Number(v.publishTime || 0),
        create_time: v.createTime || '',
        update_time: v.updateTime || '',
      };
    },
    from: function (r) {
      return {
        storyVideoId: Number(r.story_video_id),
        farmerId: Number(r.farmer_id || 0),
        shopId: Number(r.shop_id || 0),
        goodsId: Number(r.goods_id || 0),
        primaryGoodsId: Number(r.primary_goods_id || r.goods_id || 0),
        scopeType: r.scope_type || 'farmer_story',
        displayName: r.display_name || '',
        title: r.title || '',
        description: r.description || '',
        sourceName: r.source_name || '',
        sourceUrl: r.source_url || '',
        videoUrl: r.video_url || '',
        posterUrl: r.poster_url || '',
        durationSec: Number(r.duration_sec || 0),
        width: Number(r.width || 0),
        height: Number(r.height || 0),
        bytes: Number(r.bytes || 0),
        status: r.status || 'uploaded',
        enabled: !!r.enabled,
        sort: Number(r.sort || 0),
        errorMessage: r.error_message || '',
        attemptCount: Number(r.attempt_count || 0),
        leaseUntil: Number(r.lease_until || 0),
        uploadAdminId: Number(r.upload_admin_id || 0),
        uploadAdminName: r.upload_admin_name || '',
        publishTime: Number(r.publish_time || 0),
        createTime: r.create_time || '',
        updateTime: r.update_time || '',
      };
    },
  },
  {
    // ---- 内容与荣誉（E 批次，2026-10-28）----
    collection: 'exposures', table: 'exposures', pk: 'id',
      to: function (x) {
        return {
          id: x.id, title: x.title || '', image: x.image || '',
          link_type: x.linkType || 'none', link_value: x.linkValue || '',
          sort: x.sort || 0, enabled: bool(x.enabled),
          start_at: x.startAt || 0, end_at: x.endAt || 0,
          view_count: x.viewCount || 0, click_count: x.clickCount || 0,
          create_time: x.createTime || '', update_time: x.updateTime || '',
          farmer_id: x.farmerId || 0, shop_name: x.shopName || '',
          slot: x.slot || 0, order_no: x.orderNo || '', cycle: x.cycle || '',
          amount_fen: x.amountFen || 0,
          pay_type: Number(x.payType || 1), love_cost: Number(x.loveCost || 0),
          love_paid_welfare: Number(x.lovePaidWelfare || 0),
          love_paid_cash: Number(x.lovePaidCash || 0),
          status: x.status === undefined ? 2 : Number(x.status),
          pay_time: x.payTime || 0, audit_time: x.auditTime || 0,
          audit_note: x.auditNote || '', ad: x.ad ? 1 : 0,
        };
      },
      from: function (r) {
        return {
          id: Number(r.id), title: r.title, image: r.image,
          linkType: r.link_type, linkValue: r.link_value,
          sort: Number(r.sort), enabled: !!r.enabled,
          startAt: Number(r.start_at), endAt: Number(r.end_at),
          viewCount: Number(r.view_count), clickCount: Number(r.click_count),
          createTime: r.create_time, updateTime: r.update_time,
          farmerId: Number(r.farmer_id || 0), shopName: r.shop_name || '',
          slot: Number(r.slot || 0), orderNo: r.order_no || '', cycle: r.cycle || '',
          amountFen: Number(r.amount_fen || 0),
          payType: Number(r.pay_type || 1), loveCost: Number(r.love_cost || 0),
          lovePaidWelfare: Number(r.love_paid_welfare || 0),
          lovePaidCash: Number(r.love_paid_cash || 0),
          status: r.status === undefined || r.status === null ? 2 : Number(r.status),
          payTime: Number(r.pay_time || 0), auditTime: Number(r.audit_time || 0),
          auditNote: r.audit_note || '', ad: !!r.ad,
        };
      },
    },
    {
      collection: 'leads', table: 'leads', pk: 'id',
      to: function (x) {
        return {
          id: x.id, name: x.name || '', phone: x.phone || '',
          region: x.region || '', category: x.category || '', scale: x.scale || '',
          note: x.note || '', status: x.status || 0,
          follow_note: x.followNote || '', follow_time: x.followTime || '',
          follow_admin_name: x.followAdminName || '',
          from_user_id: x.fromUserId || 0,
          create_time_ms: Number(x.createTimeMs || 0),
          create_time: x.createTime || '', update_time: x.updateTime || '',
        };
      },
      from: function (r) {
        return {
          id: Number(r.id), name: r.name, phone: r.phone,
          region: r.region, category: r.category, scale: r.scale,
          note: r.note, status: Number(r.status),
          followNote: r.follow_note, followTime: r.follow_time,
          followAdminName: r.follow_admin_name,
          fromUserId: Number(r.from_user_id),
          createTimeMs: Number(r.create_time_ms || 0),
          createTime: r.create_time, updateTime: r.update_time,
        };
      },
    },
    {
      // ---- 内容与荣誉（F 批次，2026-10-28）：拍摄任务流 ----
      collection: 'shootTasks', table: 'shoot_tasks', pk: 'id',
      to: function (x) {
        return {
          id: x.id, farmer_id: x.farmerId || 0, goods_id: x.goodsId || 0,
          type: x.type || 1, title: x.title || '', note: x.note || '',
          assignee: x.assignee || '', due_date: x.dueDate || '',
          status: x.status || 0, result_note: x.resultNote || '',
          result_time: x.resultTime || '',
          create_time: x.createTime || '', update_time: x.updateTime || '',
        };
      },
      from: function (r) {
        return {
          id: Number(r.id), farmerId: Number(r.farmer_id), goodsId: Number(r.goods_id),
          type: Number(r.type), title: r.title, note: r.note,
          assignee: r.assignee, dueDate: r.due_date,
          status: Number(r.status), resultNote: r.result_note,
          resultTime: r.result_time,
          createTime: r.create_time, updateTime: r.update_time,
        };
      },
    },
    {
      // ---- 内容与荣誉（F 批次，2026-10-28）：爱心捐赠 ----
      collection: 'donations', table: 'donations', pk: 'id',
      to: function (x) {
        return {
          id: x.id, donation_no: x.donationNo || '', user_id: x.userId || 0,
          love_amount: x.loveAmount || 0,
          gift_love: x.giftLove || 0, cash_love: x.cashLove || 0,
          // P1（2026-11-30 R2/R3）：公益积分部分个数 + 划给农户的公益积分份额（分）。
          // 注意 welfare_love 是 INT 列而公益积分余额可为小数（0.8×捐赠个数），
          // MySQL 落库会四舍五入；资金口径以 amount_fen / merchant_welfare_fen 等分列为准，
          // 个数列只作展示口径，不参与勾稽。
          welfare_love: x.welfareLove || 0,
          merchant_welfare_fen: x.merchantWelfareFen || 0,
          amount_fen: x.amountFen || 0,
          platform_fen: x.platformFen || 0, merchant_fen: x.merchantFen || 0,
          merchant_gift_fen: x.merchantGiftFen || 0, merchant_cash_fen: x.merchantCashFen || 0,
          love_rate: x.loveRate || 0, target_farmer_id: x.targetFarmerId || 0,
          target_project_id: x.targetProjectId || 0,
          // 2026-11-16：故事页半屏捐赠可填祝福语；只留档不公示
          blessing: x.blessing || '',
          create_time: x.createTime || '',
        };
      },
      from: function (r) {
        return {
          id: Number(r.id), donationNo: r.donation_no, userId: Number(r.user_id),
          loveAmount: Number(r.love_amount),
          giftLove: Number(r.gift_love || 0), cashLove: Number(r.cash_love || 0),
          welfareLove: Number(r.welfare_love || 0),
          merchantWelfareFen: Number(r.merchant_welfare_fen || 0),
          amountFen: Number(r.amount_fen),
          platformFen: Number(r.platform_fen), merchantFen: Number(r.merchant_fen),
          merchantGiftFen: Number(r.merchant_gift_fen || 0),
          merchantCashFen: Number(r.merchant_cash_fen || 0),
          loveRate: Number(r.love_rate), targetFarmerId: Number(r.target_farmer_id),
          targetProjectId: Number(r.target_project_id || 0),
          blessing: r.blessing || '',
          createTime: r.create_time,
        };
      },
    },
    {
      // ---- 爱心值 P0（2026-11-30）：商家自捐拦截风控事件 ----
      // event_id 显式分配（d.seq.riskEvent），不是自增列 —— 与 donations 同一条纪律：
      // MySQL 驱动只写「有主键的脏实体」，缺主键的行会被静默忽略，拦截台账就空了。
      collection: 'riskEvents', table: 'risk_events', pk: 'event_id',
      to: function (x) {
        return {
          event_id: x.id, type: x.type || 'self_donation', rule: x.rule || '',
          user_id: x.userId || 0,
          target_farmer_id: x.targetFarmerId || 0,
          target_project_id: x.targetProjectId || 0,
          // DECIMAL 列：拦截发生在金额校验之前，amount 可能带小数或为 0，原样留痕不取整
          amount: x.amount || 0,
          blocked: x.blocked === false ? 0 : 1,
          /*
           * P1 复核列（2026-11-30，B 端 routes/admin/risk.js 写入）：
           * status 0 待复核 / 1 确认违规 / 2 误报放行。record() 只写默认 0，
           * 复核写路径在 C3 路由层完成，映射层只负责双向搬运。
           */
          status: x.status === undefined || x.status === null ? 0 : Number(x.status),
          review_note: x.reviewNote || '',
          review_admin_id: x.reviewAdminId || 0,
          review_admin_name: x.reviewAdminName || '',
          review_time: x.reviewTime || '',
          create_time: x.createTime || '',
        };
      },
      from: function (r) {
        return {
          id: Number(r.event_id), type: r.type || 'self_donation', rule: r.rule || '',
          userId: Number(r.user_id || 0),
          targetFarmerId: Number(r.target_farmer_id || 0),
          targetProjectId: Number(r.target_project_id || 0),
          amount: Number(r.amount || 0),
          blocked: Number(r.blocked) === 1,
          status: r.status === undefined || r.status === null ? 0 : Number(r.status),
          reviewNote: r.review_note || '',
          reviewAdminId: Number(r.review_admin_id || 0),
          reviewAdminName: r.review_admin_name || '',
          reviewTime: r.review_time || '',
          createTime: r.create_time,
        };
      },
    },
    {
      /*
       * 协议同意记录（2026-12-10）。
       * 只增不改：同一个人每次重新同意新增一行，绝不 UPDATE 覆盖 ——
       * 合规要能回答「他 11 月同意的是哪一版」，覆盖就答不了。
       * 版本字段由服务端 agreementDocs 定义后写入，不接前端上报。
       */
      collection: 'agreementConsents', table: 'agreement_consents', pk: 'consent_id',
      to: function (x) {
        return {
          consent_id: x.consentId,
          user_id: Number(x.userId || 0),
          bundle_version: x.bundleVersion || '',
          versions_json: x.versionsJson || null,
          source: x.source || 'mp',
          scene: x.scene || '',
          ip: x.ip || '',
          ua: x.ua || '',
          revoked: Number(x.revoked || 0),
          revoke_time: Number(x.revokeTime || 0),
          create_time: Number(x.createTime || 0),
        };
      },
      from: function (r) {
        return {
          consentId: Number(r.consent_id),
          userId: Number(r.user_id || 0),
          bundleVersion: r.bundle_version || '',
          versionsJson: r.versions_json || '',
          source: r.source || 'mp',
          scene: r.scene || '',
          ip: r.ip || '',
          ua: r.ua || '',
          revoked: Number(r.revoked || 0),
          revokeTime: Number(r.revoke_time || 0),
          createTime: Number(r.create_time || 0),
        };
      },
    },
    {
      // ---- L4（2026-12-15）：爱心捐赠协议签署留档 ----
      /*
       * 与 agreementConsents 分开的原因：那是「平台条款整套 bundle」的同意，
       * 这里是「捐赠资金出口前」的单独签署件 —— 监管问询时被问的是
       * 「他捐这笔之前有没有同意捐赠协议」，两件事不能混在一张表里。
       * 同样只增不改：版本号由服务端 donationAgreement 定义，不接前端上报。
       */
      collection: 'donationAgreementConsents', table: 'donation_agreement_consents', pk: 'id',
      to: function (x) {
        return {
          id: x.id,
          user_id: Number(x.userId || 0),
          version: x.version || '',
          scene: x.scene || 'donate',
          ip: x.ip || '',
          ua: x.ua || '',
          revoked: Number(x.revoked || 0),
          revoke_time: Number(x.revokeTime || 0),
          create_time: Number(x.createTime || 0),
        };
      },
      from: function (r) {
        return {
          id: Number(r.id),
          userId: Number(r.user_id || 0),
          version: r.version || '',
          scene: r.scene || 'donate',
          ip: r.ip || '',
          ua: r.ua || '',
          revoked: Number(r.revoked || 0),
          revokeTime: Number(r.revoke_time || 0),
          createTime: Number(r.create_time || 0),
        };
      },
    },
    {
      // ---- 内容与荣誉（F 批次，2026-10-28）：公益时长申请单 ----
      collection: 'durationOrders', table: 'duration_orders', pk: 'id',
      to: function (x) {
        return {
          id: x.id, user_id: x.userId || 0, amount: x.amount || 0, hours: x.hours || 0,
          status: x.status || 0, code: x.code || '', review_note: x.reviewNote || '',
          review_time: x.reviewTime || '', review_admin_id: x.reviewAdminId || 0,
          review_admin_name: x.reviewAdminName || '', create_time: x.createTime || '',
          source: x.source || 'love_exchange',
          direction: Number(x.direction) === -1 ? -1 : 1,
          ref_no: String(x.refNo || '').slice(0, 64),
          remark: String(x.remark || '').slice(0, 255),
        };
      },
      from: function (r) {
        return {
          id: Number(r.id), userId: Number(r.user_id), amount: Number(r.amount),
          hours: Number(r.hours), status: Number(r.status), code: r.code,
          reviewNote: r.review_note, reviewTime: r.review_time,
          reviewAdminId: Number(r.review_admin_id), reviewAdminName: r.review_admin_name,
          createTime: r.create_time,
          source: r.source || 'love_exchange',
          direction: Number(r.direction) === -1 ? -1 : 1,
          refNo: r.ref_no || '',
          remark: r.remark || '',
        };
      },
    },
    {
      // ---- 内容与荣誉（F 批次，2026-10-28）：捐赠证书（2026-11-02 只保留 type=1） ----
      collection: 'certificates', table: 'certificates', pk: 'id',
      to: function (x) {
        return {
          id: x.id, cert_no: x.certNo || '', user_id: x.userId || 0,
          holder_name: x.holderName || '', type: x.type || 0, ref_no: x.refNo || '',
          title: x.title || '', issue_time: x.issueTime || '',
          /*
           * 2026-11-23 修复：原来是 `x.status || 1`，而 CERT_STATUS.REVOKED = 0，
           * 于是「作废」写库瞬间被还原成 1（有效）——MySQL 下证书作废静默失效：
           * 运营端刷新又变回有效、C 端继续展示有效证书、重复作废也拿不到 40089。
           * 0 是合法枚举值，必须用「未定义」判断（同类问题见 shops.delivery_fee_fen 的注释）。
           */
          status: x.status === undefined || x.status === null ? 1 : Number(x.status),
          revoke_note: x.revokeNote || '', revoke_admin_name: x.revokeAdminName || '',
          create_time: x.createTime || x.issueTime || '',
        };
      },
      from: function (r) {
        return {
          id: Number(r.id), certNo: r.cert_no, userId: Number(r.user_id),
          holderName: r.holder_name, type: Number(r.type), refNo: r.ref_no,
          title: r.title, issueTime: r.issue_time, status: Number(r.status),
          revokeNote: r.revoke_note, revokeAdminName: r.revoke_admin_name,
          createTime: r.create_time,
        };
      },
    },
  {
    // 勋章点亮记录（批次 G，2026-10-30）：幂等键 code + holder
    collection: 'medals', table: 'medals', pk: 'id',
    to: function (x) {
      return {
        id: x.id, code: x.code || '', holder_kind: x.holderKind || 'user',
        holder_id: x.holderId || 0, holder_key: x.holderKey || '',
        ref_no: x.refNo || '', granted_at: x.grantedAt || '',
      };
    },
    from: function (r) {
      const kind = r.holder_kind || 'user';
      const hid = Number(r.holder_id || 0);
      return {
        id: Number(r.id), code: r.code, holderKind: kind, holderId: hid,
        holderKey: kind + ':' + hid, refNo: r.ref_no || '', grantedAt: r.granted_at || '',
      };
    },
  },
  {
    collection: 'loveExchanges', table: 'love_exchanges', pk: 'exchange_no',
    to: function (x) {
      return {
        exchange_no: x.exchangeNo,
        user_id: x.userId || 0,
        love_amount: x.loveAmount || 0,
        amount_fen: x.amountFen || 0,
        love_rate: x.loveRate || 0,
        channel: x.channel || 'manual',
        status: x.status || 0,
        channel_no: x.channelNo || '',
        voucher_url: x.voucherUrl || '',
        remark: x.remark || '',
        payee_type: x.payeeType || '',
        payee_name: x.payeeName || '',
        payee_account: x.payeeAccount || '',
        payee_phone: x.payeePhone || '',
        audit_admin_id: x.auditAdminId || 0,
        audit_admin_name: x.auditAdminName || '',
        audit_time: x.auditTime || '',
        create_time: x.createTime || '', update_time: x.updateTime || '',
      };
    },
    from: function (r) {
      return {
        exchangeNo: r.exchange_no,
        userId: Number(r.user_id),
        loveAmount: Number(r.love_amount),
        amountFen: Number(r.amount_fen),
        loveRate: Number(r.love_rate),
        channel: r.channel || 'manual',
        status: Number(r.status),
        channelNo: r.channel_no || '',
        voucherUrl: r.voucher_url || '',
        remark: r.remark || '',
        payeeType: r.payee_type || '',
        payeeName: r.payee_name || '',
        payeeAccount: r.payee_account || '',
        payeePhone: r.payee_phone || '',
        auditAdminId: Number(r.audit_admin_id),
        auditAdminName: r.audit_admin_name || '',
        auditTime: r.audit_time || '',
        createTime: r.create_time, updateTime: r.update_time,
      };
    },
  },
  {
    collection: 'loveTransactions', table: 'love_transactions', pk: 'id',
    to: function (t) {
      return {
        id: t.id, user_id: t.user_id === undefined ? t.userId : t.user_id,
        type: t.type || '', type_text: t.typeText || '',
        direction: t.direction || 1, direction_text: t.directionText || '',
        bucket: t.bucket || '',
        amount: t.amount || 0, balance_after: t.balanceAfter || 0,
        base_fen: t.baseFen || 0, love_rate: t.loveRate || 0,
        ref_no: t.refNo || '', remark: t.remark || '',
        expire_at: Number(t.expireAt || 0),
        create_time: t.createTime || '',
      };
    },
    from: function (r) {
      return {
        id: Number(r.id), userId: Number(r.user_id),
        type: r.type, typeText: r.type_text,
        direction: Number(r.direction), directionText: r.direction_text,
        bucket: r.bucket || '',
        amount: Number(r.amount), balanceAfter: Number(r.balance_after),
        baseFen: Number(r.base_fen), loveRate: Number(r.love_rate),
        refNo: r.ref_no, remark: r.remark, createTime: r.create_time,
        expireAt: Number(r.expire_at || 0),
      };
    },
  },
  /*
   * 跨端一致性（2026-11-03）新增两张只增表。
   * order_status_log：状态变更流水，跨端不一致时用来定位「谁在何时把状态改成了什么」；
   * stock_rollback_log：库存回滚流水，取消/退款回滚的幂等证据（防重复回滚导致库存虚增）。
   * 两张表 id 均为 AUTO_INCREMENT，写回时不带 id（由数据库生成）。
   */
  {
    collection: 'orderStatusLogs', table: 'order_status_log', pk: 'id',
    to: function (l) {
      return {
        order_no: l.orderNo || '', from_status: Number(l.fromStatus),
        to_status: Number(l.toStatus), trigger_end: l.triggerEnd || '',
        operator_id: Number(l.operatorId || 0), biz_seq: l.bizSeq || '',
        remark: l.remark || '', created_at: l.createdAt || '',
      };
    },
    from: function (r) {
      return {
        id: Number(r.id), orderNo: r.order_no,
        fromStatus: Number(r.from_status), toStatus: Number(r.to_status),
        triggerEnd: r.trigger_end, operatorId: Number(r.operator_id),
        bizSeq: r.biz_seq || '', remark: r.remark || '', createdAt: r.created_at,
      };
    },
  },
  {
    collection: 'stockRollbackLogs', table: 'stock_rollback_log', pk: 'id',
    to: function (s) {
      return {
        order_no: s.orderNo || '', goods_id: Number(s.goodsId || 0), sku_id: Number(s.skuId || 0),
        qty: Number(s.qty || 0), reason: s.reason || '', created_at: s.createdAt || '',
      };
    },
    from: function (r) {
      return {
        id: Number(r.id), orderNo: r.order_no, goodsId: Number(r.goods_id),
        skuId: Number(r.sku_id), qty: Number(r.qty), reason: r.reason, createdAt: r.created_at,
      };
    },
  },
  {
    collection: 'storyVideoGoods', table: 'story_video_goods',
    pk: 'id',
    to: function (link) {
      return {
        id: link.id,
        story_video_id: link.storyVideoId, goods_id: link.goodsId,
        relation_type: link.relationType || 'related', sort: Number(link.sort || 0),
        create_time: link.createTime || '',
      };
    },
    from: function (r) {
      return {
        id: Number(r.id),
        storyVideoId: Number(r.story_video_id), goodsId: Number(r.goods_id),
        relationType: r.relation_type || 'related', sort: Number(r.sort || 0),
        createTime: r.create_time || '',
      };
    },
  },
  {
    collection: 'goodsQualificationBindings', table: 'goods_qualification_bindings',
    pk: 'id',
    to: function (link) {
      return {
        id: link.id,
        goods_id: link.goodsId, qualification_id: link.qualificationId,
        source_type: link.sourceType || 'farmer', create_time: link.createTime || '',
      };
    },
    from: function (r) {
      return {
        id: Number(r.id),
        goodsId: Number(r.goods_id), qualificationId: Number(r.qualification_id),
        sourceType: r.source_type || 'farmer', createTime: r.create_time || '',
      };
    },
  },
  {
    // 商品多媒体（《商品详情处理方案》第二阶段）：
    // goods_id=0 表示运营端刚上传、商品还没保存的草稿行，保存商品时再挂上去。
    collection: 'goodsMedia', table: 'goods_media', pk: 'id',
    to: function (m) {
      return {
        id: m.id || undefined,
        goods_id: Number(m.goodsId || 0),
        media_type: m.mediaType || 'image',
        role_type: m.roleType || 'gallery',
        url: m.url || '',
        poster_url: m.posterUrl || '',
        thumbnail_url: m.thumbnailUrl || '',
        duration_ms: Number(m.durationMs || 0),
        width: Number(m.width || 0),
        height: Number(m.height || 0),
        size_bytes: Number(m.sizeBytes || 0),
        mime_type: m.mimeType || '',
        sort: Number(m.sort || 0),
        status: m.status || 'ready',
        error_message: m.errorMessage || '',
        source_url: m.sourceUrl || '',
        // 2026-11-26（P2）：内容指纹，秒传去重用；必须在 to/from 两侧都落地，
        // 否则 MySQL 下 checksum 会被静默丢弃，秒传永远命中不了。
        checksum: String(m.checksum || '').toLowerCase().slice(0, 64),
        uploader_admin_id: Number(m.uploaderAdminId || 0),
        attempt_count: Number(m.attemptCount || 0),
        lease_until: Number(m.leaseUntil || 0),
        create_time: m.createTime || '',
        update_time: m.updateTime || '',
      };
    },
    from: function (r) {
      return {
        id: Number(r.id),
        goodsId: Number(r.goods_id || 0),
        mediaType: r.media_type || 'image',
        roleType: r.role_type || 'gallery',
        url: r.url || '',
        posterUrl: r.poster_url || '',
        thumbnailUrl: r.thumbnail_url || '',
        durationMs: Number(r.duration_ms || 0),
        width: Number(r.width || 0),
        height: Number(r.height || 0),
        sizeBytes: Number(r.size_bytes || 0),
        mimeType: r.mime_type || '',
        sort: Number(r.sort || 0),
        status: r.status || 'ready',
        errorMessage: r.error_message || '',
        sourceUrl: r.source_url || '',
        checksum: String(r.checksum || '').toLowerCase(),
        uploaderAdminId: Number(r.uploader_admin_id || 0),
        attemptCount: Number(r.attempt_count || 0),
        leaseUntil: Number(r.lease_until || 0),
        createTime: r.create_time || '',
        updateTime: r.update_time || '',
      };
    },
  },
];

const BY_COLLECTION = {};
SPECS.forEach(function (s) { BY_COLLECTION[s.collection] = s; });

// 单实体（非集合）映射
// user 已随多用户改造（A3，2026-10-28）移入 SPECS（collection: 'users'）
function emptyFarmerSelf() {
  return {
    farmerId: 0,
    userId: 0,
    name: '',
    contactName: '',
    phone: '',
    region: [],
    regionText: '',
    disabilityType: '',
    disabilityLevel: 0,
    manageType: '',
    certStatus: -1,
    submitTime: 0,
    certTime: 0,
    rejectReason: '',
    materialDeleted: false,
    materials: [],
  };
}

const SINGLE_SPECS = {
  farmerSelf: {
    table: 'farmer_profiles', pk: 'user_id',
    to: function (f) {
      return {
        user_id: f.userId || 1, farmer_id: f.farmerId, name: f.name || '',
        contact_name: f.contactName || '', phone: f.phone || '', region: JSON.stringify(f.region || []),
        region_text: f.regionText || '', disability_type: f.disabilityType || '',
        disability_level: Number(f.disabilityLevel || 0),
        manage_type: f.manageType || '', cert_status: f.certStatus,
        submit_time: f.submitTime || 0, cert_time: f.certTime || 0,
        reject_reason: f.rejectReason || '', material_deleted: f.materialDeleted ? 1 : 0,
        materials: JSON.stringify(f.materials || []),
      };
    },
    from: function (r) {
      return {
        userId: r.user_id, farmerId: r.farmer_id, name: r.name, contactName: r.contact_name,
        phone: r.phone, region: parseJson(r.region, []), regionText: r.region_text,
        disabilityType: r.disability_type, disabilityLevel: Number(r.disability_level || 0),
        manageType: r.manage_type, certStatus: r.cert_status,
        submitTime: Number(r.submit_time), certTime: Number(r.cert_time),
        rejectReason: r.reject_reason, materialDeleted: !!r.material_deleted,
        materials: parseJson(r.materials, []),
      };
    },
  },
};

// ------------------------------------------------------------------ 读作用域

async function buildSnapshotTemplate() {
  const startedAt = Date.now();
  const template = await withRetry(buildSnapshotTemplateOnce, 3);
  recordSnapshotMetrics(template, Date.now() - startedAt);
  return template;
}

/** 汇总一份快照的实际体量（行数是 OOM 风险最直接的代理指标，且无需额外序列化开销） */
function recordSnapshotMetrics(template, buildMs) {
  let rows = 0;
  let tables = 0;
  Object.keys(template || {}).forEach(function (key) {
    const value = template[key];
    if (!Array.isArray(value)) return;
    tables += 1;
    rows += value.length;
  });
  snapshotMetrics.rows = rows;
  snapshotMetrics.tables = tables;
  snapshotMetrics.buildMs = buildMs;
  snapshotMetrics.builds += 1;
  snapshotMetrics.at = Date.now();
  if (rows > snapshotMetrics.peakRows) snapshotMetrics.peakRows = rows;
}

async function buildSnapshotTemplateOnce() {
  const seed = buildSeed();
  const d = Object.assign({}, seed);
  const conn = await getPool().getConnection();
  let healthy = false;
  try {
    for (let i = 0; i < SPECS.length; i++) {
      const spec = SPECS[i];
      /*
       * tier=none：不进快照。
       * 必须 delete 而不是留一个 [] 占位：
       *   1) 读路径的显式抛错由 track.js 的 get 陷阱按属性名负责，留不留 [] 都会抛；
       *      但 structuredClone / Object.assign({}, snapshot) / importSnapshot
       *      会真的去枚举并读取这个键，留 [] 会让它们读到一个"看起来空"的集合，
       *      与「这个集合没有载入」的语义不符；
       *   2) readScope 用「模板里是否存在该键」来补 absent 集合，
       *      留 [] 会让这个判定失效。
       */
      if (snapshotTiers.tierOf(spec.collection) === 'none') {
        delete d[spec.collection];
        continue;
      }
      /*
       * tier=window：只载入最近 N 行（按主键倒序）。
       *
       * 为什么用 ORDER BY pk DESC LIMIT ? 而不是 id > MAX(id) - ?：
       *   AUTO_INCREMENT 有回滚空洞时后者会返回少于 N 行，
       *   让"载入行数 = 窗口行数"这类断言不稳定。
       *
       * 为什么只允许 pk=id：windowRows 语义是"最近 N 行"，非自增主键
       * 无法定义"最近"。这类集合若被配置成 window 属于误配，
       * 直接抛错比静默按错误语义载入安全。
       */
      if (snapshotTiers.tierOf(spec.collection) === 'window') {
        if (spec.pk !== 'id') {
          throw new Error('快照分级误配：集合 ' + spec.collection + ' 的主键不是 id，不支持 window 分级');
        }
        const n = snapshotTiers.windowRows();
        const [winRows] = await conn.query(
          'SELECT * FROM `' + spec.table + '` ORDER BY `' + spec.pk + '` DESC LIMIT ?',
          [n]
        );
        d[spec.collection] = winRows.map(spec.from);
        continue;
      }
      const [rows] = await conn.query('SELECT * FROM `' + spec.table + '`');
      d[spec.collection] = rows.map(spec.from);
    }

    // 空表就是空集合；不能再回填演示账号，否则“清空用户”在 MySQL 下会复活。
    d.users = Array.isArray(d.users) ? d.users : [];
    const [profileRows] = await conn.query('SELECT * FROM `farmer_profiles` LIMIT 1');
    // 历史单例无行时必须为空档案，不能回退到种子 userId=1。
    // 否则生产清库后会自动“绑定”到 1 号用户，旧接口会把它当成本人农户。
    d.farmerSelf = profileRows.length ? SINGLE_SPECS.farmerSelf.from(profileRows[0]) : emptyFarmerSelf();

    // 关联表回填（角色权限 / 账号角色）
    const [permRows] = await conn.query('SELECT * FROM `role_permissions`');
    const byRole = {};
    permRows.forEach(function (r) { (byRole[r.role_code] = byRole[r.role_code] || []).push(r.permission); });
    d.roles.forEach(function (r) { r.permissions = byRole[r.roleCode] || []; });

    const [adminRoleRows] = await conn.query('SELECT * FROM `admin_roles`');
    const byAdmin = {};
    adminRoleRows.forEach(function (r) { (byAdmin[r.admin_id] = byAdmin[r.admin_id] || []).push(r.role_code); });
    d.adminUsers.forEach(function (a) { a.roleCodes = byAdmin[a.adminId] || []; });

    // SKU 挂回商品
    const byGoods = {};
    d.skus.slice().sort(function (a, b) { return a.skuId - b.skuId; })
      .forEach(function (s) { (byGoods[s.goodsId] = byGoods[s.goodsId] || []).push(s); });
    d.goods.forEach(function (g) { g.skus = byGoods[g.goodsId] || []; });

    // 订单明细挂回订单
    const [itemRows] = await conn.query('SELECT * FROM `order_items`');
    const itemsByOrder = {};
    itemRows.forEach(function (r) {
      (itemsByOrder[r.order_no] = itemsByOrder[r.order_no] || []).push({
        goodsId: r.goods_id, skuId: r.sku_id, goodsName: r.goods_name, spec: r.spec, image: r.image,
        price: Number(r.price), qty: r.qty, farmerId: r.farmer_id, farmerName: r.farmer_name,
        farmerIncome: Number(r.farmer_income), shopId: Number(r.shop_id || 0),
      });
    });
    d.orders.forEach(function (o) { o.items = itemsByOrder[o.orderNo] || []; });

    // 序号与幂等键
    const [seqRows] = await conn.query('SELECT * FROM `sequences`');
    d.seq = Object.assign({}, seed.seq);
    seqRows.forEach(function (r) { d.seq[r.name] = r.value; });
    /*
     * 流水 ID 兜底（2026-11-24）：序列值若小于表内实际 MAX(id)（迁移遗漏、
     * 手工导数据、或 M3 窗口化后序列被回退），下一笔插入就会撞主键。
     * 每次构建快照都取一次真实 MAX，只用于抬高内存基准，不写回 sequences ——
     * 不产生额外写事务，也不与并发提交争 sequences 行锁。
     */
    const [logMaxRows] = await conn.query('SELECT COALESCE(MAX(`id`), 0) AS `maxId` FROM `order_status_log`');
    const logMaxId = Number((logMaxRows[0] && logMaxRows[0].maxId) || 0);
    if (logMaxId > Number(d.seq.orderStatusLog || 0)) {
      d.seq.orderStatusLog = logMaxId;
    }
    const [idemRows] = await conn.query('SELECT * FROM `idempotents`');
    d.idempotents = {};
    idemRows.forEach(function (r) { d.idempotents[r.idempotent_key] = r.order_no; });

    // 审计类表不进快照（数据量会持续增长，读接口直接查库分页）
    d.auditLogs = [];
    d.materialLogs = [];
    d.trackEvents = [];

    healthy = true;
    return d;
  } finally {
    // KeepAlive 仍可能碰到服务端主动断开的空闲连接：错误连接必须销毁，
    // release 回池只会让下一个请求继续命中同一个 closed state。
    if (healthy) conn.release();
    else conn.destroy();
  }
}

async function getSnapshotTemplate(useCache) {
  const now = Date.now();
  if (useCache && snapshotCache && now - snapshotCacheAt <= SNAPSHOT_CACHE_MS) {
    return snapshotCache;
  }
  if (useCache && snapshotLoading) return snapshotLoading;

  const generation = snapshotGeneration;
  const loading = buildSnapshotTemplate().then(function (template) {
    // 过期代际：构建期间已有写操作清空缓存，这份旧快照不能再回填
    if (generation === snapshotGeneration) {
      snapshotCache = template;
      snapshotCacheAt = Date.now();
    }
    if (snapshotLoading === loading) snapshotLoading = null;
    return template;
  }).catch(function (error) {
    if (snapshotLoading === loading) snapshotLoading = null;
    throw error;
  });
  if (useCache) snapshotLoading = loading;
  return loading;
}

async function readScope(options) {
  const useCache = SNAPSHOT_CACHE_MS > 0 && (!options || options.cache !== false);
  const template = await getSnapshotTemplate(useCache);

  // 硬闸（默认关闭）：超限时明确返回可重试错误，而不是让进程吃到 OOM 被杀。
  if (SNAPSHOT_MAX_ROWS > 0 && snapshotMetrics.rows > SNAPSHOT_MAX_ROWS) {
    const error = new Error('服务繁忙，请稍后重试');
    error.code = 50301;
    error.biz = true;
    throw error;
  }

  // 模板只读；每个请求克隆后再挂变更代理，避免并发请求共享可变对象。
  const cloneStartedAt = Date.now();
  const d = typeof structuredClone === 'function'
    ? structuredClone(template)
    : JSON.parse(JSON.stringify(template));
  snapshotMetrics.cloneMs = Date.now() - cloneStartedAt;
  snapshotMetrics.clones += 1;
  d.auditLogs = [];
  d.materialLogs = [];
  d.trackEvents = [];
  const tracker = trackSnapshot(d);
  /*
   * 不进快照的集合 = 环境变量判定为 none 的 ∪ 模板里实际不存在的。
   *
   * 为什么要并上"模板里不存在"：模板按构建时的 tier 生成，而 absent 是每次请求现算。
   * 若有人运行期把 XZ_SNAPSHOT_TIER_* 从 none 改回 live（不重启），模板里仍然没有这个键，
   * 但 absent 已经放行 —— 读到 undefined、被 rowsOf 兜成 []，判重静默失效。
   * 取并集让这个窗口期朝"抛错"的方向失败，而不是朝"静默放过重复"的方向失败。
   */
  const absent = snapshotTiers.absentOf(SPECS.map(function (s) { return s.collection; }));
  SPECS.forEach(function (s) {
    if (!(s.collection in template)) absent.add(s.collection);
  });
  const root = wrapSnapshot(d, tracker, absent);
  /*
   * 事务内钩子（2026-11-24，spec-arch-optimization v1.3 §6.1）
   *
   * 用途：把「幂等判定」和「业务写」放进同一个事务。
   * 放在 readScope 而非各路由：判重必须在 commitOnce 自己的事务里，
   * 另开连接做 INSERT IGNORE 会拆掉原子性 —— 业务校验失败时留下
   * processed 事件却没有入账，微信重试被判重复返回 200，钱到单未付。
   *
   * hooks 由 commitOnce 在 beginTransaction 之后、任何业务写之前执行；
   * 任一钩子抛错 → 整事务回滚，且钩子里的写入一并撤销。
   *
   * 钩子的两条硬约束（写在这里，因为看钩子代码的人不会去看 commitScope）：
   *   1) **必须幂等**。commitScope 外面套了 withRetry，遇到死锁/锁等待会整事务重跑，
   *      钩子因此可能被执行最多 3 次。数据库写入会随第一次回滚消失，
   *      但钩子里的进程内副作用（计数器、发通知、外部调用）不会被撤销。
   *   2) **不得在钩子内再登记钩子**。mysql 侧按 pending.length 边跑边读，
   *      JSON 侧用定长 reduce —— 两驱动对「钩子里新登记的钩子」行为不同，别依赖它。
   */
  const hooks = [];
  let committed = false;
  let committing = null;
  return {
    data: root,
    tracker: tracker,
    /** 登记一个在本次提交事务内执行的回调；抛错则整事务回滚（同步登记） */
    inTransaction: function (fn) {
      if (typeof fn !== 'function') throw new Error('inTransaction 需要函数');
      hooks.push(fn);
    },
    commit: function () {
      // 幂等：同一个请求可能先因越权/权限不足提交一次，再走正常结束路径
      if (committed) return Promise.resolve();
      /*
       * 并发重入必须共用同一个提交：否则会开两个事务，第二路钩子拿到
       * affectedRows=0 被判「重复回调」，反过来把已经成功的请求变成错误响应；
       * 更隐蔽的是 A 的 tracker.reset() 可能插在 B 遍历脏集合的中途，
       * 造成部分数据未写回。
       */
      if (committing) return committing;
      committing = commitScope(d, tracker, hooks).then(function () {
        committed = true;
      }).catch(function (e) {
        // 失败可重试：commitOnce 内部已 rollback，pending 未被清空，重跑钩子是安全的
        committing = null;
        throw e;
      });
      return committing;
    },
  };
}

// ------------------------------------------------------------------ 写回

/**
 * 写回单个实体
 *
 * 带 cas 的集合（orders）先做一次「按读到的版本号抢占」的 UPDATE：
 *   UPDATE orders SET version = ? WHERE order_no = ? AND version = ?
 * 抢占不到（affectedRows = 0）说明本进程读快照之后，别的实例/定时任务已经改过这单，
 * 此时若继续覆盖写就会把别人的状态变更抹掉 —— 直接抛冲突，让上层事务回滚。
 * 新单没有 _versionLoaded（不是从库里读出来的），跳过 CAS 走纯插入。
 */
async function writeEntity(conn, spec, entity) {
  const row = spec.to(entity);
  if (spec.cas) {
    const loaded = entity[spec.cas.loadedField];
    if (loaded !== undefined && loaded !== null) {
      const [res] = await conn.query(spec.cas.sql, [row.version, row[spec.pk], loaded]);
      if (!res || res.affectedRows !== 1) {
        throw require('../http').bizError(40905, '订单已被其它端变更（乐观锁冲突），请刷新后重试');
      }
    }
  }
  const cols = Object.keys(row);
  const values = cols.map(function (c) { return row[c] === undefined ? null : row[c]; });
  await conn.query(
    'INSERT INTO `' + spec.table + '` (`' + cols.join('`,`') + '`) VALUES (?) ' +
    'ON DUPLICATE KEY UPDATE ' + cols.filter(function (c) { return c !== spec.pk; })
      .map(function (c) { return '`' + c + '`=VALUES(`' + c + '`)'; }).join(', ') +
      (cols.length === 1 ? ' `' + spec.pk + '`=`' + spec.pk + '`' : ''),
    [values]
  );
  if (spec.children) {
    for (let i = 0; i < spec.children.length; i++) {
      const child = spec.children[i];
      const keyValue = row[child.keyColumn];
      await conn.query('DELETE FROM `' + child.table + '` WHERE `' + child.keyColumn + '` = ?', [keyValue]);
      const childRows = child.rows(entity);
      if (childRows.length) {
        await conn.query('INSERT INTO `' + child.table + '` (`' + child.columns.join('`,`') + '`) VALUES ?', [childRows]);
      }
    }
  }
}

/** 列名 → 内存字段名（snake_case → camelCase）：shop_id → shopId */
function toCamel(col) {
  return String(col).replace(/_([a-z0-9])/g, function (m, c) { return c.toUpperCase(); });
}

/**
 * 取实体主键值（内存字段名）。
 *
 * 早期实现是一张**写死的列名映射表**，只覆盖了 v0.4 之前的集合；v0.4 新增的
 * shops / agents / distributors / merchantSettlements 没有登记，导致
 * `byPk` 用 undefined 作键、这些集合的写回被静默跳过（运营端新建门店不落库）。
 * 这里改成按列名推导 camelCase，任何新集合都自动适配。
 */
function pkValue(entity, spec) {
  if (!entity) return undefined;
  const col = spec.pk;
  if (entity[col] !== undefined) return entity[col];
  return entity[toCamel(col)];
}

async function commitScope(d, tracker, hooks) {
  const pending = hooks || [];
  // 只读请求直接返回：不开启事务，避免与定时任务/其它实例无谓争锁。
  // 注意必须把 pending 算进来：只登记了钩子、业务数据没变的请求
  // （如回调只写幂等事件）也必须开事务提交。
  const hasChanges = Object.keys(COLLECTION_PK).some(function (c) {
    return tracker.dirty(c).length || tracker.deleted(c).length;
  }) || tracker.dirty('user').length || tracker.dirty('farmerSelf').length ||
    tracker.dirty('seq').length || tracker.dirty('idempotents').length ||
    (d.auditLogs && d.auditLogs.length) || (d.materialLogs && d.materialLogs.length) ||
    // 埋点走独立的 track_events 批量 INSERT，不在 COLLECTION_PK 里；
    // 不把它算进“有变更”，track/batch 的 ctx.save() 会直接返回，足迹永远不落库。
    (d.trackEvents && d.trackEvents.length) ||
    pending.length > 0;
  if (!hasChanges) return;

  return withRetry(function () { return commitOnce(d, tracker, pending); });
}

async function commitOnce(d, tracker, hooks) {
  const pending = hooks || [];
  const conn = await getPool().getConnection();
  let healthy = false;
  try {
    await conn.beginTransaction();

    /*
     * 0) 事务内钩子：必须排在所有业务写之前。
     *    典型用途是支付/退款回调的幂等判定（INSERT IGNORE，affectedRows=0 即重复）。
     *    放在业务写之后再判定，重复请求会先把订单/台账改一遍再回滚，白白放大锁争用；
     *    放在事务外判定则会拆掉原子性。
     */
    for (let i = 0; i < pending.length; i++) {
      await pending[i]({ kind: 'mysql', conn: conn });
    }

    // 1) 删除（先子表后父表）
    for (let i = 0; i < SPECS.length; i++) {
      const spec = SPECS[i];
      const deleted = tracker.deleted(spec.collection);
      const dirty = tracker.dirty(spec.collection);
      // 集合整体替换时，被移除的实体由 trackCollection 的 length 拦截处理
      const pks = deleted.filter(function (pk) { return dirty.indexOf(pk) === -1; });
      if (!pks.length) continue;
      if (spec.children) {
        for (let c = 0; c < spec.children.length; c++) {
          const child = spec.children[c];
          const childCol = child.keyColumn === spec.pk ? child.keyColumn : null;
          if (childCol) {
            await conn.query('DELETE FROM `' + child.table + '` WHERE `' + childCol + '` IN (?)', [pks]);
            continue;
          }
          // 子表用父表主键以外的列（如 role_permissions.role_code）
          await conn.query(
            'DELETE FROM `' + child.table + '` WHERE `' + child.keyColumn + '` IN ' +
            '(SELECT `' + spec.pk + '` FROM `' + spec.table + '` WHERE `' + spec.pk + '` IN (?))',
            [pks]
          );
        }
      }
      await conn.query('DELETE FROM `' + spec.table + '` WHERE `' + spec.pk + '` IN (?)', [pks]);
    }

    // 2) 写入脏实体（父表先，子表随实体一起处理）
    for (let i = 0; i < SPECS.length; i++) {
      const spec = SPECS[i];
      const dirty = tracker.dirty(spec.collection);
      if (!dirty.length) continue;
      const list = d[spec.collection] || [];
      const byPk = {};
      list.forEach(function (entity) { byPk[String(pkValue(entity, spec))] = entity; });
      const gone = tracker.deleted(spec.collection);
      for (let k = 0; k < dirty.length; k++) {
        const entity = byPk[dirty[k]];
        if (!entity) {
          /*
           * 标脏时的主键在当前集合里找不到：正常情况是「实体被删掉了」。
           * 另一种情况是**主键被改过**（例如事务钩子里把快照 id 换成库内原子分配的 id）——
           * 那样这一行会被静默丢弃，接口返回成功、库里没有数据。
           * 2026-11-25 代管邀请码就踩了这个坑（返回了 code，库里一行没有）。
           * 这里留一行告警，别再让同类问题靠猜。
           */
          if (gone.indexOf(dirty[k]) === -1) {
            require('../logger').warn('脏实体按主键找不到，已跳过写入（疑似提交前改了主键）', {
              collection: spec.collection, pk: dirty[k], table: spec.table,
            });
          }
          continue;
        }
        await writeEntity(conn, spec, entity);
      }
    }

    // 3) 单实体（农户档案；用户已随多用户改造 A3 移入 SPECS 集合保存）
    const profileDirty = tracker.dirty('farmerSelf');
    if (profileDirty.length) {
      // 空档案表示“没有绑定任何用户”，删除遗留单例行；不要用 userId=0 写一行，
      // 旧映射会把 0 兜底成 1，导致解绑后仍绑定到 1 号用户。
      if (!Number(d.farmerSelf && d.farmerSelf.userId)) {
        await conn.query('DELETE FROM `farmer_profiles`');
      } else {
        await writeEntity(conn, SINGLE_SPECS.farmerSelf, d.farmerSelf);
      }
    }

    // 4) 序号
    const seqDirty = tracker.dirty('seq');
    if (seqDirty.length) {
      const rows = seqDirty.map(function (name) { return [name, d.seq[name] || 0]; });
      await conn.query('INSERT INTO `sequences` (`name`,`value`) VALUES ? ON DUPLICATE KEY UPDATE `value`=VALUES(`value`)', [rows]);
    }

    // 5) 幂等键
    const idemDirty = tracker.dirty('idempotents');
    if (idemDirty.length) {
      const rows = idemDirty.map(function (k) { return [k, d.idempotents[k]]; });
      /*
       * 并发幂等（2026-11-03）：这里必须是**纯 INSERT**，不能用 ON DUPLICATE KEY UPDATE。
       *
       * 判重发生在业务代码里读「请求级快照」（mp.trade.js create 开头），而两个并发请求
       * 各自 load 的快照都还没有这个 key —— 于是同时走到建单，最后各自提交，
       * 同一 idempotentKey 生成了 N 笔订单。前端的 submitting 锁挡得住手点，
       * 挡不住弱网重试 / 云测并发 / 多端同时提交。
       *
       * 改成纯 INSERT 后：先提交的事务占住主键，后提交的事务在这里撞
       * ER_DUP_ENTRY，整个事务回滚（订单也不会落库），只留下一笔。
       */
      await conn.query('INSERT INTO `idempotents` (`idempotent_key`,`order_no`) VALUES ?', [rows]);
    }

    // 6) 审计类表：只增不删（快照里本次新增的行写入库；历史行不回读、不删除）
    const auditRows = (d.auditLogs || []).map(function (l) {
      return {
        id: l.id || l.logId, admin_id: l.adminId || 0, admin_name: l.adminName || '',
        module: l.module || '', action: l.action || '', target_id: l.targetId || '',
        target_desc: l.targetDesc || l.target || '', before_json: l.beforeJson || '{}',
        after_json: l.afterJson || '{}', ip: l.ip || '', location: l.location || '',
        alert: l.alert ? 1 : 0, create_time: l.createTime || l.timeText || '', ts: l.time || Date.now(),
      };
    });
    if (auditRows.length) {
      const cols = Object.keys(auditRows[0]);
      await conn.query(
        'INSERT IGNORE INTO `operation_logs` (`' + cols.join('`,`') + '`) VALUES ?',
        [auditRows.map(function (r) { return cols.map(function (c) { return r[c] === undefined ? null : r[c]; }); })]
      );
    }
    const matRows = (d.materialLogs || []).map(function (l) {
      return {
        id: l.id || l.logId, farmer_id: l.farmerId, farmer_name: l.farmerName || '',
        admin_id: l.adminId || 0, admin_name: l.adminName || '', material_type: l.materialType || '',
        material_name: l.materialName || '', action: l.action || 'view', purpose: l.purpose || '',
        ip: l.ip || '', location: l.location || '', create_time: l.createTime || l.timeText || '',
        ts: l.time || Date.now(),
      };
    });
    if (matRows.length) {
      const cols = Object.keys(matRows[0]);
      await conn.query(
        'INSERT IGNORE INTO `material_logs` (`' + cols.join('`,`') + '`) VALUES ?',
        [matRows.map(function (r) { return cols.map(function (c) { return r[c] === undefined ? null : r[c]; }); })]
      );
    }
    const trackRows = (d.trackEvents || []).map(function (e) {
      return [e.event, JSON.stringify(e.params || {}), e.page || '', e.ts || Date.now(), e.userId || 0];
    });
    if (trackRows.length) {
      await conn.query('INSERT INTO `track_events` (`event`,`params`,`page`,`ts`,`user_id`) VALUES ?', [trackRows]);
    }

    await conn.commit();
    // 钩子只对本事务生效。不清空的话，上层重复触发 commit() 会拿同一批钩子
    // 再插一次 → affectedRows=0 → 被误判为「重复回调」而回滚正常请求。
    pending.length = 0;
    healthy = true;
    tracker.reset();
    invalidateSnapshotCache();
  } catch (e) {
    try {
      await conn.rollback();
    } catch (e2) {}
    /*
     * 幂等判定为重复时必须原样上抛：它带 duplicate=true，
     * app.js 会把它映射成「HTTP 200 + {duplicate:true}」（对渠道方即"已处理"）。
     * 若被下面的 1062 分支改写成 40901，微信会当成失败一直重推。
     */
    if (e && e.duplicate === true) throw e;
    /*
     * 唯一键冲突转成可读的业务错误：
     *   idempotents → 同一幂等键并发下单，整单已回滚，提示用户不要重复提交
     *   其它（shops.farmer_id 等）→ 主体重复绑定
     * 不转成业务错误的话前端只会拿到一个 50000「服务器内部错误」，
     * 用户以为失败了再点一次，反而制造更多重复请求。
     */
    if (e && Number(e.errno) === 1062) {
      const msg = String(e.message || '');
      if (msg.indexOf('idempotents') > -1) {
        throw require('../http').bizError(40906, '订单正在处理中，请勿重复提交');
      }
      throw require('../http').bizError(40901, '数据重复冲突，请刷新后重试');
    }
    throw e;
  } finally {
    if (healthy) conn.release();
    else conn.destroy();
  }
}

// ------------------------------------------------------------------ 直查接口（不走快照）

async function query(sql, params) {
  const [rows] = await getPool().query(sql, params || []);
  return rows;
}

async function countMerchantViewsToday(farmerId, goodsIds, startTs, endTs) {
  const ids = (goodsIds || [])
    .map(function (id) { return Number(id) || 0; })
    .filter(function (id) { return id > 0; });
  const conditions = [
    "(`event` IN ('page_view','store_view') AND " +
    "CAST(JSON_UNQUOTE(JSON_EXTRACT(`params`, '$.farmerId')) AS UNSIGNED) = ?)",
  ];
  if (ids.length) {
    conditions.push(
      "(`event` = 'goods_detail_view' AND " +
      "CAST(JSON_UNQUOTE(JSON_EXTRACT(`params`, '$.goodsId')) AS UNSIGNED) IN (" +
      ids.map(function () { return '?'; }).join(',') + '))'
    );
  }
  const rows = await query(
    'SELECT COUNT(*) AS n FROM `track_events` WHERE `ts` >= ? AND `ts` < ? AND (' +
    conditions.join(' OR ') + ')',
    [Number(startTs), Number(endTs), Number(farmerId || 0)].concat(ids)
  );
  return Number(rows && rows[0] && rows[0].n || 0);
}

async function listUserTrackEvents(userId, events, startTs, limit) {
  const names = (events || []).map(String).filter(Boolean);
  if (!names.length) return [];
  const rows = await query(
    'SELECT `event`,`params`,`ts` FROM `track_events` WHERE `user_id` = ? AND `ts` >= ? ' +
    'AND `event` IN (' + names.map(function () { return '?'; }).join(',') + ') ' +
    'ORDER BY `ts` DESC LIMIT ?',
    [Number(userId || 0), Number(startTs || 0)].concat(names)
      .concat([Math.max(1, Math.min(1000, Number(limit) || 200))])
  );
  return rows.map(function (row) {
    return {
      event: row.event,
      params: typeof row.params === 'string' ? JSON.parse(row.params || '{}') : (row.params || {}),
      ts: Number(row.ts || 0),
    };
  });
}

/** 分页查询 + 总数（审计日志等大表专用） */
async function queryPage(sql, countSql, params, pageNum, pageSize) {
  const pn = Math.max(1, parseInt(pageNum, 10) || 1);
  const ps = Math.min(50, Math.max(1, parseInt(pageSize, 10) || 20));
  const [rows] = await getPool().query(sql + ' LIMIT ' + ps + ' OFFSET ' + ((pn - 1) * ps), params || []);
  const [countRows] = await getPool().query(countSql, params || []);
  const total = countRows.length ? Number(countRows[0].n) : 0;
  return { list: rows, total: total, pageNum: pn, pageSize: ps, hasMore: pn * ps < total };
}

/**
 * 支付/退款回调事件查询（2026-11-24）
 *
 * 该集合已降为 tier=none，不在请求级快照里，读取必须走这里。
 * 与 listOperationLogs 同一定位：审计/回归断言用，不参与业务主链路。
 */
async function listNotifyEvents(q) {
  const opt = q || {};
  const where = [];
  const params = [];
  if (opt.orderNo) {
    where.push('`order_no` = ?');
    params.push(String(opt.orderNo));
  }
  const limit = Math.min(500, Math.max(1, Number(opt.limit) || 100));
  /*
   * UNION 归档表（M5）：超过 6 个月的事件已搬到 payment_notify_events_archive。
   * 审计追查「这笔回调当年为什么没入账」往往就在半年之后，所以归档表必须可查。
   */
  const whereSql = where.length ? ' WHERE ' + where.join(' AND ') : '';
  /*
   * LIMIT 必须下推到两个分支：写成「先 UNION ALL 再排序 LIMIT」时，
   * MySQL 要把两张表的全部命中行合并排序，事件表百万级时会拖慢回调排查。
   */
  const [rows] = await getPool().query(
    'SELECT * FROM (' +
      '(SELECT * FROM `payment_notify_events`' + whereSql +
        ' ORDER BY `create_time` DESC LIMIT ?) ' +
      'UNION ALL ' +
      '(SELECT * FROM `payment_notify_events_archive`' + whereSql +
        ' ORDER BY `create_time` DESC LIMIT ?)' +
      ') u ORDER BY `create_time` DESC LIMIT ?',
    params.concat([limit]).concat(params).concat([limit, limit])
  );
  return rows.map(function (r) {
    return {
      eventId: r.event_id,
      provider: r.provider,
      eventType: r.event_type,
      orderNo: r.order_no,
      transactionId: r.transaction_id,
      amountFen: Number(r.amount_fen || 0),
      payload: r.payload,
      status: r.status,
      message: r.message,
      createTime: Number(r.create_time || 0),
      processTime: Number(r.process_time || 0),
    };
  });
}

/**
 * 订单状态流水查询（2026-11-24，M3 窗口化配套）
 *
 * order_status_log 已降为 tier=window，快照只留最近 XZ_SNAPSHOT_WINDOW_ROWS 行。
 * 窗口外老订单的流水只能从这里取。
 *
 * ⚠️ 调用方必须做「快照 ∪ 查库」的并集，不能只查库：
 *   1) 快照里含本请求已改但**尚未提交**的流水
 *      （如商家审核退款 → ctx.save() → 立刻返回订单详情，此时查库看不到这条）；
 *   2) 查库拿到窗口外的历史。
 *   只查库漏 1)，只查快照漏 2)。
 *
 * 取最新 N 条后按 id 正序返回：单订单流水通常 <20 条，上限只是防御，
 * 真触顶时保留最近记录比保留最早记录更有用。
 */
async function listOrderStatusLogs(q) {
  const opt = q || {};
  const orderNo = String(opt.orderNo || '');
  if (!orderNo) return [];
  const spec = BY_COLLECTION.orderStatusLogs;
  if (!spec) throw new Error('内部错误：SPECS 中缺少 orderStatusLogs 定义');
  const limit = Math.min(500, Math.max(1, Number(opt.limit) || 200));
  /*
   * UNION 归档表（M5）：超过保留期的流水已被 archive_logs.js 搬到
   * order_status_log_archive。不 UNION 的话，老订单详情会丢掉一年前的流水 ——
   * 「归档 ≠ 删除」这条契约必须在读路径上兑现。
   * 归档表由 init 阶段 CREATE TABLE IF NOT EXISTS 保证存在（空表也无害）。
   */
  const [rows] = await getPool().query(
    'SELECT * FROM (' +
      '(SELECT * FROM `order_status_log` WHERE `order_no` = ? ORDER BY `id` DESC LIMIT ?) ' +
      'UNION ALL ' +
      '(SELECT * FROM `order_status_log_archive` WHERE `order_no` = ? ORDER BY `id` DESC LIMIT ?)' +
      ') u ORDER BY `id` DESC LIMIT ?',
    [orderNo, limit, orderNo, limit, limit]
  );
  /* 外层是 DESC 取最近 N 条，返回给业务侧按时间正序（既有契约） */
  return rows.slice().reverse().map(spec.from);
}

/**
 * 平台可提现余额（DB 聚合版，2026-11-24 M4）
 *
 * 与 `ledgerMetrics.fromRows()`（内存遍历）口径完全一致，靠 smoke_ledger_metrics.js
 * 的对拍用例锁死 —— 两边任何一处改动都必须让对拍保持通过。
 *
 * ⚠️ 用途限制：本方法走独立连接，**看不到同请求事务内尚未提交的台账写入**。
 *    只用于「展示/报表」这类只读场景（财务页汇总）。
 *    资金审计 scan() 必须用内存版 balanceMetrics(d)，因为它的 27 处交叉校验
 *    要和快照里的订单/退款同源，换源会让校验结果与快照不一致。
 */
/**
 * 台账聚合（可提现余额口径）。
 *
 * @param {number} [maxId] 只统计 `id <= maxId` 的行。
 *   P2-1（2026-11-25）：财务页同一个响应里同时展示「可提现余额」（本方法，实时查库）
 *   和「累计收款/明细合计/借贷是否平衡」（内存快照，GET 走 1s 缓存）。
 *   台账只增不删，所以按 id 上界截断就能拿到**与快照完全相同的行集** ——
 *   否则一次写入后的 1 秒内，运营刷新会看到「余额已含这笔、明细不含」的差额，
 *   而且「平衡结论」用快照口径、展示数字用 DB 口径，自相矛盾。
 *   缺省不加上界，保持旧调用点（资金审计等只看实时值的地方）行为不变。
 */
async function ledgerMetrics(maxId) {
  const ledgerMetricsCalc = require('../ledgerMetrics');
  const cap = Number(maxId || 0);
  const where = cap > 0 ? ' WHERE `id` <= ' + cap : '';
  const [aggRows] = await getPool().query(
    /*
     * direction 收敛口径必须与内存版逐字一致：内存版是
     *   const direction = Number(r.direction) === -1 ? -1 : 1;
     * 即「非 -1 一律当 1」。表上没有 CHECK 约束，一旦有人手工写入 0 或 2，
     * 用 `SUM(direction * amount_fen)` 会和内存版算出不同的链和，
     * 于是「余额链是否平衡」这个审计结论会随驱动不同而不同。
     */
    'SELECT ' +
      'COALESCE(SUM(CASE WHEN `direction` = -1 THEN 0 ELSE `amount_fen` END), 0) AS `total_in`, ' +
      'COALESCE(SUM(CASE WHEN `direction` = -1 THEN `amount_fen` ELSE 0 END), 0) AS `total_out`, ' +
      'COALESCE(SUM(CASE WHEN `direction` = -1 THEN -`amount_fen` ELSE `amount_fen` END), 0) AS `chain_sum`, ' +
      'COALESCE(SUM(CASE WHEN `biz_type` = \'order_in\' AND `direction` <> -1 THEN `amount_fen` ELSE 0 END), 0) AS `order_in`, ' +
      'COALESCE(SUM(CASE WHEN `biz_type` = \'refund_out\' AND `direction` = -1 THEN `amount_fen` ELSE 0 END), 0) AS `refund_out`, ' +
      'COALESCE(SUM(CASE WHEN `biz_type` = \'platform_fee\' AND `direction` = -1 THEN `amount_fen` ELSE 0 END), 0) AS `fee_out`, ' +
      'COALESCE(SUM(CASE WHEN `biz_type` = \'platform_fee\' AND `direction` <> -1 THEN `amount_fen` ELSE 0 END), 0) AS `fee_rev`, ' +
      'COALESCE(SUM(CASE WHEN `direction` = -1 AND `amount_fen` > 0 ' +
        'AND `biz_type` IN (\'love_exchange_out\',\'withdraw\',\'dist_commission\') ' +
        'THEN `amount_fen` ELSE 0 END), 0) AS `other_out`, ' +
      'COALESCE(SUM(CASE WHEN `biz_type` = \'adjust\' AND `direction` = -1 THEN `amount_fen` ELSE 0 END), 0) AS `adjust_out`, ' +
      'COALESCE(SUM(CASE WHEN `biz_type` = \'adjust\' AND `direction` <> -1 THEN `amount_fen` ELSE 0 END), 0) AS `other_in` ' +
      'FROM `platform_ledger`' + where
  );
  const a = aggRows[0] || {};

  /* 余额链末条：不能依赖顺序，按最大 id 取（与内存版同口径）；同样受 maxId 上界约束 */
  const [lastRows] = await getPool().query(
    'SELECT `balance_fen` FROM `platform_ledger`' + where + ' ORDER BY `id` DESC LIMIT 1'
  );
  const lastBalanceFen = lastRows.length ? Number(lastRows[0].balance_fen || 0) : 0;

  /*
   * 已打款结算：sourceType 缺省视为 income。
   * 必须用 NULLIF 去掉空串 —— 内存版写的是 (row.sourceType || 'income')，
   * 空串是 falsy 会回退到 'income'；直接 COALESCE(source_type,'income') 只处理 NULL，
   * 空串会被当成"非 income"漏掉（对拍用例 smoke_ledger_metrics 专门钉了这一条）。
   */
  const [paidRows] = await getPool().query(
    'SELECT COALESCE(SUM(`actual_fen`), 0) AS `paid` FROM `merchant_settlements` ' +
      'WHERE COALESCE(NULLIF(`source_type`, \'\'), \'income\') = \'income\' AND `status` IN (2, 3)'
  );
  const merchantPaidFen = paidRows.length ? Number(paidRows[0].paid || 0) : 0;

  return ledgerMetricsCalc.compose({
    chainSumFen: Number(a.chain_sum || 0),
    lastBalanceFen: lastBalanceFen,
    totalInFen: Number(a.total_in || 0),
    totalOutFen: Number(a.total_out || 0),
    orderInFen: Number(a.order_in || 0),
    refundOutFen: Number(a.refund_out || 0),
    platformFeeOutFen: Number(a.fee_out || 0),
    platformFeeReverseFen: Number(a.fee_rev || 0),
    /* 内存版把 adjust 出账和 love_exchange/withdraw/dist 一起累加进 otherCashOutFen */
    otherCashOutFen: Number(a.other_out || 0) + Number(a.adjust_out || 0),
    otherCashInFen: Number(a.other_in || 0),
    merchantPaidFen: merchantPaidFen,
  });
}

/** 操作日志分页查询（审计表数据量大，直接用 SQL 分页，不进请求快照） */
async function listOperationLogs(q) {
  const where = [];
  const params = [];
  if (q.module && q.module !== 'all') {
    where.push('o.`module` = ?');
    params.push(q.module);
  }
  if (q.keyword) {
    where.push('(o.`admin_name` LIKE ? OR COALESCE(rr.`target_desc`, o.`target_desc`) LIKE ? OR o.`action` LIKE ?)');
    const kw = '%' + q.keyword + '%';
    params.push(kw, kw, kw);
  }
  if (q.timeRange && q.timeRange !== 'all') {
    const days = q.timeRange === 'today' ? 1 : q.timeRange === '7d' ? 7 : q.timeRange === '30d' ? 30 : 0;
    if (days) {
      where.push('o.`ts` >= ?');
      params.push(Date.now() - days * 86400000);
    } else if (q.timeRange === 'month') {
      const d = new Date();
      where.push('o.`create_time` >= ?');
      params.push(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-01');
    }
  }
  const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const page = await queryPage(
    'SELECT o.*, rr.`target_desc` AS redacted_target_desc,' +
      ' rr.`before_json` AS redacted_before_json, rr.`after_json` AS redacted_after_json' +
      ' FROM `operation_logs` o' +
      ' LEFT JOIN `operation_log_redactions` rr ON rr.`id` = (' +
      'SELECT MAX(r.`id`) FROM `operation_log_redactions` r WHERE r.`log_id` = o.`id`)' +
      clause + ' ORDER BY o.`id` DESC',
    'SELECT COUNT(*) AS n FROM `operation_logs` o' +
      ' LEFT JOIN `operation_log_redactions` rr ON rr.`id` = (' +
      'SELECT MAX(r.`id`) FROM `operation_log_redactions` r WHERE r.`log_id` = o.`id`)' + clause,
    params, q.pageNum, q.pageSize
  );
  page.list = page.list.map(function (r) {
    return {
      id: r.id, logId: r.id, adminId: r.admin_id, adminName: r.admin_name, module: r.module,
      action: r.action, targetId: r.target_id,
      targetDesc: r.redacted_target_desc === null || r.redacted_target_desc === undefined
        ? r.target_desc : r.redacted_target_desc,
      beforeJson: r.redacted_before_json === null || r.redacted_before_json === undefined
        ? r.before_json : r.redacted_before_json,
      afterJson: r.redacted_after_json === null || r.redacted_after_json === undefined
        ? r.after_json : r.redacted_after_json,
      ip: r.ip, location: r.location,
      alert: !!r.alert, createTime: r.create_time, time: Number(r.ts), timeText: r.create_time,
      target: r.redacted_target_desc === null || r.redacted_target_desc === undefined
        ? r.target_desc : r.redacted_target_desc,
      detail: r.action,
    };
  });
  return page;
}

/** 材料访问记录分页查询 */
async function listMaterialLogs(q) {
  const where = [];
  const params = [];
  if (q.farmerId !== undefined && q.farmerId !== null && q.farmerId !== '') {
    where.push('`farmer_id` = ?');
    params.push(Number(q.farmerId));
  }
  if (q.keyword) {
    where.push('(`farmer_name` LIKE ? OR `admin_name` LIKE ?)');
    const kw = '%' + q.keyword + '%';
    params.push(kw, kw);
  }
  const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const page = await queryPage(
    'SELECT * FROM `material_logs`' + clause + ' ORDER BY `id` DESC',
    'SELECT COUNT(*) AS n FROM `material_logs`' + clause,
    params, q.pageNum, q.pageSize
  );
  page.list = page.list.map(function (r) {
    return {
      id: r.id, logId: r.id, farmerId: r.farmer_id, farmerName: r.farmer_name,
      adminId: r.admin_id, adminName: r.admin_name, materialType: r.material_type,
      materialName: r.material_name, action: r.action, purpose: r.purpose,
      ip: r.ip, location: r.location, createTime: r.create_time, time: Number(r.ts),
    };
  });
  return page;
}

// ------------------------------------------------------------------ 生命周期

async function init() {
  await ensureDomainTables();
  await ensureColumns();
  await ensureColumnTypes();
  await ensureIndexes();
  try {
    const rows = await query(
      'SELECT COUNT(*) AS n FROM information_schema.`tables` WHERE `table_schema` = ?',
      [config.mysql.database]
    );
    if (!rows.length || Number(rows[0].n) === 0) {
      throw new Error('数据库 ' + config.mysql.database + ' 里没有任何表，请先执行：node tools/setup_mysql.js');
    }
  } catch (e) {
    if (e && e.message && (e.message.indexOf('没有任何表') > -1)) throw e;
    throw new Error('MySQL 连接失败（' + config.mysql.user + '@' + config.mysql.host + ':' + config.mysql.port + '/' +
      config.mysql.database + '）：' + (e && e.message) +
      '\n  处理方式：① 在 server/.env 配置正确的 DB_USER / DB_PASSWORD；② 或先用 DB_DRIVER=json 走文件存储。');
  }
  await ensureBuiltInPermissions();
  await migrateMessageScopes();
  return true;
}

/**
 * 站内信 scope 回填（2026-11-12）
 *
 * messages.scope 是后加的列，老库一律落到默认值 'user'；如果不回填，
 * 升级后商家工作台会突然「一条历史经营消息都没有」。这里按业务特征把历史行
 * 归到 merchant，而不是无差别全改：
 *   - type=goods / cert：只有商家侧会收到（商品审核、故事视频、认证/门店审核）；
 *   - 商家通知的 noticeKey 前缀（订单、售后、结算、视频加热、资质…）；
 *   - 商家爱心值到账（捐赠到账 / 视频加热退回）用标题前缀兜底（这些推送没有 key）。
 * 买家侧同名类型（order / fund）不在此列，保持 user 不变。
 */
async function migrateMessageScopes() {
  try {
    const res = await query(
      'UPDATE `messages` SET `scope` = \'merchant\' WHERE `scope` <> \'merchant\' AND (' +
        "`type` IN ('goods', 'cert')" +
        " OR `notice_key` LIKE 'settle:%'" +
        " OR `notice_key` LIKE 'pay-merchant:%'" +
        " OR `notice_key` LIKE 'refund-request-merchant:%'" +
        " OR `notice_key` LIKE 'shop-audit:%'" +
        " OR `notice_key` LIKE 'shop-status:%'" +
        " OR `notice_key` LIKE 'exposure-paid:%'" +
        " OR `notice_key` LIKE 'goods-offline:%'" +
        " OR `notice_key` LIKE 'qualification:%'" +
        " OR `notice_key` LIKE 'video:%'" +
        " OR `notice_key` LIKE 'video-action:%'" +
        " OR (`type` = 'fund' AND (`title` LIKE '爱心捐赠到账%'" +
        "   OR `title` LIKE '公益积分到账%' OR `title` LIKE '视频加热%'))" +
      ')'
    );
    const affected = Number(res && res.affectedRows || 0);
    if (affected > 0) {
      console.log('[store:mysql] 数据迁移：messages.scope 回填商家消息 ' + affected + ' 条');
    }
  } catch (e) {
    // 首次建库（messages 还不存在）或极老库缺 notice_key：忽略，下一次启动再试
  }
}

/**
 * 内置角色的新权限属于数据迁移，不需要改表结构。
 * 老库只跑 --schema-only 时不会重灌 seed，因此这里幂等补上；
 * INSERT IGNORE 不会覆盖运营已手工撤回的自定义权限，只补内置角色缺的基线项。
 */
async function ensureBuiltInPermissions() {
  // 2026-11-12：公益时长改为「购物自动发放 + 运营发放」，运营专员默认获得发放权限。
  // 老库只跑 --schema-only 时不会重灌 seed，这里幂等补上；INSERT IGNORE 不覆盖已撤回的自定义权限。
  const grants = [
    ['OPERATOR', 'farmer:farmer:save'],
    ['OPERATOR', 'fund:duration:view'],
    ['OPERATOR', 'fund:duration:edit'],
    ['OPERATOR', 'fund:duration:grant'],
    // 2026-11-12：运营端结算 / 支付台账 / 分账配置三个页面此前 403，
    // 因为 OPERATOR 只有写入类权限、缺只读码。这里补基线（仍不含确认/冲正/改配置）。
    ['OPERATOR', 'settlement:settlement:view'],
    ['OPERATOR', 'finance:ledger:view'],
    ['OPERATOR', 'fund:settlement:view'],
    // 2026-11-13：现有运营账号的客服与用户检索能力。只跑 schema-only 时
    // 不会重灌 seed，必须在这里补，否则新菜单和完整收件入口会持续 403。
    ['OPERATOR', 'order:contact:view'],
    ['OPERATOR', 'user:user:view'],
    /*
     * 2026-12-04：内容审核（A40）从 goods:goods:view 拆出专属权限码，
     * 以及风控大盘（P2）的只读码。
     * 老库只跑 --schema-only 时不会重灌 seed，不在这里补的话：
     *   - 运营打开 A40 直接 40302（平台上原本靠 goods:goods:view 才进得去）；
     *   - 风控大盘接口一律 403（fund:risk:view 从未落过库）。
     */
    ['OPERATOR', 'content:audit:view'],
    ['OPERATOR', 'content:audit:edit'],
    ['AUDITOR', 'fund:risk:view'],
  ];
  try {
    /**
     * 商家(AU)角色必须**连角色行一起**自愈（2026-11-13）。
     *
     * 老库只跑 `--schema-only` 时不会重灌 seed，而 AU 是后加进 seed 的角色：
     * 一旦 roles / role_permissions 里没有它，商家账号照样能登录（归属与 AU 角色码都在），
     * 但 permissionsOf 解析出空数组 → 前端路由守卫对每个商家页都判 403，
     * 表现为「激活码激活成功、一登录就 403」。这类故障安静且致命，不能指望运营记得跑手工 SQL。
     *
     * 只补缺的基线项（INSERT IGNORE）。AU 的基线是商家端「能登录」的前提：
     * 缺 merchant:merchant:view 时整个商家端都会 403，所以这里按基线自愈，
     * 而不是像普通自定义角色那样允许运营把基线项撤空。
     */
    const auRows = await query("SELECT `id`, `status` FROM `roles` WHERE `role_code` = 'AU'");
    if (!auRows.length) {
      // 多实例同时启动时可能都判「缺角色」→ 用 INSERT IGNORE 让后到者静默失败，
      // 不能因为并发的重复键把启动流程打挂（role_code 有唯一键兜底）
      await query(
        'INSERT IGNORE INTO `roles` (`id`, `role_code`, `role_name`, `builtin`, `status`, `remark`) ' +
        "SELECT COALESCE(MAX(`id`), 0) + 1, 'AU', '商家', 0, 1, ? FROM `roles`",
        ['店铺商家 / 助残农户：只看自己这家店，负责上货、发货、售后、看经营与结算']
      );
      console.log('[store:mysql] 数据修复：缺失商家(AU)角色 → 已补建');
    } else if (Number(auRows[0].status) !== 1) {
      console.warn('[store:mysql] 商家(AU)角色已被停用（status=' + auRows[0].status +
        '）→ 所有商家登录后都会 403，请确认这是有意配置');
    }
    // 2026-11-16 文案统一：门店 → 店铺（只改展示备注，不动角色码与权限）
    await query(
      "UPDATE `roles` SET `remark` = ? WHERE `role_code` = 'AU' AND `remark` LIKE '门店%'",
      ['店铺商家 / 助残农户：只看自己这家店，负责上货、发货、售后、看经营与结算']
    );

    const AU_PERMISSIONS = [
      'merchant:merchant:view', 'merchant:shop:save',
      'goods:goods:view', 'goods:goods:save', 'goods:goods:status',
      'order:order:view', 'order:order:urge', 'order:order:aftersale', 'order:fulfill:accept',
      'order:contact:view',
    ];
    let addedAu = 0;
    for (let i = 0; i < AU_PERMISSIONS.length; i++) {
      const res = await query(
        'INSERT IGNORE INTO `role_permissions` (`role_code`, `permission`) VALUES (?, ?)',
        ['AU', AU_PERMISSIONS[i]]
      );
      if (res && Number(res.affectedRows) > 0) addedAu += 1;
    }
    if (addedAu) {
      console.log('[store:mysql] 数据修复：商家(AU)角色补基线权限 ' + addedAu + ' 项');
    }

    /**
     * 有归属却没有 AU 角色码的账号：merchantScope 已经把它当商家（数据域收窄到本店），
     * 但权限层拿不到任何商家权限码 → 登录后首页 403。
     * 归属即商家，这里把角色补齐，挡住「运营编辑账号时误删 AU」造成的历史脏数据。
     */
    const orphanMerchants = await query(
      'SELECT `admin_id`, `account` FROM `admin_users` ' +
      'WHERE (`shop_id` > 0 OR `farmer_id` > 0) ' +
      "AND `admin_id` NOT IN (SELECT `admin_id` FROM `admin_roles` WHERE `role_code` = 'AU')"
    );
    for (let i = 0; i < orphanMerchants.length; i++) {
      await query(
        'INSERT IGNORE INTO `admin_roles` (`admin_id`, `role_code`) VALUES (?, ?)',
        [orphanMerchants[i].admin_id, 'AU']
      );
    }
    if (orphanMerchants.length) {
      console.log('[store:mysql] 数据修复：' + orphanMerchants.length +
        ' 个有归属的商家账号缺 AU 角色 → 已补齐（' +
        orphanMerchants.slice(0, 5).map(function (a) { return a.account; }).join('、') +
        (orphanMerchants.length > 5 ? ' 等' : '') + '）');
    }

    for (let i = 0; i < grants.length; i++) {
      await query(
        'INSERT IGNORE INTO `role_permissions` (`role_code`, `permission`) VALUES (?, ?)',
        grants[i]
      );
    }
  } catch (e) {
    if (!e || Number(e.errno) !== 1146) throw e;
  }
}

/**
 * 结构迁移：为已存在的库补齐后加的列（幂等）
 *
 * 为什么必须有：schema.sql 里全是 `CREATE TABLE IF NOT EXISTS`，对**已建好的表**完全不生效。
 * 表能补上（新表会建），但「给老表加一列」这件事 IF NOT EXISTS 管不了 ——
 * 老库升级后会缺列，代码读不到就当作 undefined，表现为「功能静默失效」而不是报错。
 * 每新增一列，这里都要登记一次（新装用户走 schema.sql，老库走这里）。
 */
const COLUMN_MIGRATIONS = [
  {
    table: 'settlement_snapshots',
    columns: [
      {
        name: 'no_referrer_owner',
        ddl: "ADD COLUMN `no_referrer_owner` VARCHAR(16) NOT NULL DEFAULT 'legacy'",
      },
      {
        // 2026-11-24：三科目取整尾差的审计留痕。record() 一直在写这个字段，
        // 但表里没列、映射也没带 —— 种子里快照为空时暴露不出来，一旦有数据
        // audit_roundtrip 立刻报「业务写了、映射没带」。属金额留痕，不能丢。
        name: 'rounding_fen',
        ddl: 'ADD COLUMN `rounding_fen` INT NOT NULL DEFAULT 0',
      },
    ],
  },
  {
    /*
     * 2026-12-03：平台设置新增「内容运营 + 客服公示」18 列。
     * 这些列缺失时，运营在 A45 改的文案/客服信息会在写回时被映射静默丢弃
     * （to() 只取它认识的列），线上表现是「保存成功但 C 端不生效」。
     */
    table: 'platform_settings',
    columns: [
      { name: 'launch_slogan_top', ddl: "ADD COLUMN `launch_slogan_top` VARCHAR(120) NOT NULL DEFAULT ''" },
      { name: 'launch_hero_title', ddl: "ADD COLUMN `launch_hero_title` VARCHAR(40) NOT NULL DEFAULT ''" },
      { name: 'launch_hero_side', ddl: "ADD COLUMN `launch_hero_side` VARCHAR(120) NOT NULL DEFAULT ''" },
      { name: 'launch_note1', ddl: "ADD COLUMN `launch_note1` VARCHAR(40) NOT NULL DEFAULT ''" },
      { name: 'launch_note2', ddl: "ADD COLUMN `launch_note2` VARCHAR(40) NOT NULL DEFAULT ''" },
      { name: 'launch_note3', ddl: "ADD COLUMN `launch_note3` VARCHAR(40) NOT NULL DEFAULT ''" },
      { name: 'launch_go_text', ddl: "ADD COLUMN `launch_go_text` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'launch_foot_tip', ddl: "ADD COLUMN `launch_foot_tip` VARCHAR(80) NOT NULL DEFAULT ''" },
      { name: 'app_subtitle', ddl: "ADD COLUMN `app_subtitle` VARCHAR(80) NOT NULL DEFAULT ''" },
      { name: 'cert_slogan', ddl: "ADD COLUMN `cert_slogan` VARCHAR(80) NOT NULL DEFAULT ''" },
      { name: 'cert_hero_slogan', ddl: "ADD COLUMN `cert_hero_slogan` VARCHAR(48) NOT NULL DEFAULT ''" },
      { name: 'cert_copy_tpl', ddl: "ADD COLUMN `cert_copy_tpl` VARCHAR(240) NOT NULL DEFAULT ''" },
      { name: 'stay_tip_suffix', ddl: "ADD COLUMN `stay_tip_suffix` VARCHAR(80) NOT NULL DEFAULT ''" },
      { name: 'splash_campaign_url', ddl: "ADD COLUMN `splash_campaign_url` VARCHAR(512) NOT NULL DEFAULT ''" },
      { name: 'splash_campaign_enabled', ddl: 'ADD COLUMN `splash_campaign_enabled` TINYINT NOT NULL DEFAULT 0' },
      { name: 'service_phone', ddl: "ADD COLUMN `service_phone` VARCHAR(48) NOT NULL DEFAULT ''" },
      { name: 'service_wechat', ddl: "ADD COLUMN `service_wechat` VARCHAR(128) NOT NULL DEFAULT ''" },
      { name: 'service_qr_url', ddl: "ADD COLUMN `service_qr_url` VARCHAR(512) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 2026-11-12：资金对账告警只给超管看（target_role='SUPER_ADMIN'）。
    // 老库缺列时写回会静默丢字段，导致告警对所有运营可见。
    table: 'admin_messages',
    columns: [
      { name: 'target_role', ddl: "ADD COLUMN `target_role` VARCHAR(32) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 2026-11-12：公益时长从「爱心值兑换单」升级为通用账本（购物自动发放/运营发放/退款收回）。
    // 老库缺这些列时，新口径的发放记录写入会静默丢字段，必须登记自愈。
    table: 'duration_orders',
    columns: [
      { name: 'source', ddl: "ADD COLUMN `source` VARCHAR(24) NOT NULL DEFAULT 'love_exchange'" },
      { name: 'direction', ddl: 'ADD COLUMN `direction` TINYINT NOT NULL DEFAULT 1' },
      { name: 'ref_no', ddl: "ADD COLUMN `ref_no` VARCHAR(64) NOT NULL DEFAULT ''" },
      { name: 'remark', ddl: "ADD COLUMN `remark` VARCHAR(255) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 2026-11-13：换零钱补收款账户。老库缺这四列时，兑换单写入会静默丢收款信息，
    // 表现为「用户填了账号、后台看不到」—— 而这张单本来是打不出去的，必须自愈。
    table: 'love_exchanges',
    columns: [
      { name: 'payee_type', ddl: "ADD COLUMN `payee_type` VARCHAR(16) NOT NULL DEFAULT ''" },
      { name: 'payee_name', ddl: "ADD COLUMN `payee_name` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'payee_account', ddl: "ADD COLUMN `payee_account` VARCHAR(64) NOT NULL DEFAULT ''" },
      { name: 'payee_phone', ddl: "ADD COLUMN `payee_phone` VARCHAR(20) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 2026-11-16：故事页捐赠弹层支持祝福语。老库缺列时祝福语写入会静默丢失。
    table: 'donations',
    columns: [
      { name: 'blessing', ddl: "ADD COLUMN `blessing` VARCHAR(200) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 2026-11-16：评价从「只读展示」升级为买家可写、商家可回复。
    // 老库缺这些列时，新评价与回复写入会静默丢字段（C 端提交成功却查不到）。
    table: 'reviews',
    columns: [
      { name: 'order_no', ddl: "ADD COLUMN `order_no` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'sku_id', ddl: 'ADD COLUMN `sku_id` INT NOT NULL DEFAULT 0' },
      { name: 'shop_id', ddl: 'ADD COLUMN `shop_id` INT NOT NULL DEFAULT 0' },
      { name: 'farmer_id', ddl: 'ADD COLUMN `farmer_id` INT NOT NULL DEFAULT 0' },
      { name: 'goods_name', ddl: "ADD COLUMN `goods_name` VARCHAR(128) NOT NULL DEFAULT ''" },
      { name: 'goods_image', ddl: "ADD COLUMN `goods_image` VARCHAR(512) NOT NULL DEFAULT ''" },
      { name: 'reply_content', ddl: "ADD COLUMN `reply_content` VARCHAR(500) NOT NULL DEFAULT ''" },
      { name: 'reply_time', ddl: "ADD COLUMN `reply_time` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'reply_by_name', ddl: "ADD COLUMN `reply_by_name` VARCHAR(64) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 2026-11-12：站内信分买家/商家两端。老库缺列时读写 scope 会 500，必须自愈。
    table: 'messages',
    columns: [
      { name: 'scope', ddl: "ADD COLUMN `scope` VARCHAR(16) NOT NULL DEFAULT 'user'" },
    ],
  },
  {
    // 2026-11-06：merchantSettlements 改为唯一新主账，补齐确认/打款/结清证据链。
    table: 'merchant_settlements',
    columns: [
      { name: 'order_no', ddl: "ADD COLUMN `order_no` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'source_type', ddl: "ADD COLUMN `source_type` VARCHAR(24) NOT NULL DEFAULT 'income'" },
      { name: 'reverse_of', ddl: "ADD COLUMN `reverse_of` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'confirm_operator_id', ddl: 'ADD COLUMN `confirm_operator_id` INT NOT NULL DEFAULT 0' },
      { name: 'confirm_time', ddl: "ADD COLUMN `confirm_time` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'pay_operator_id', ddl: 'ADD COLUMN `pay_operator_id` INT NOT NULL DEFAULT 0' },
      { name: 'paid_time', ddl: "ADD COLUMN `paid_time` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'state_history', ddl: 'ADD COLUMN `state_history` JSON NULL' },
      { name: 'freight_fen', ddl: 'ADD COLUMN `freight_fen` BIGINT NOT NULL DEFAULT 0' },
      { name: 'charity_fee_fen', ddl: 'ADD COLUMN `charity_fee_fen` BIGINT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'payment_transactions',
    columns: [
      { name: 'sub_mchid', ddl: "ADD COLUMN `sub_mchid` VARCHAR(32) NOT NULL DEFAULT ''" },
    ],
  },
  {
    table: 'orders',
    columns: [
      { name: 'payment_mode', ddl: "ADD COLUMN `payment_mode` VARCHAR(16) NOT NULL DEFAULT ''" },
      { name: 'payment_status', ddl: "ADD COLUMN `payment_status` VARCHAR(24) NOT NULL DEFAULT 'unpaid'" },
      { name: 'out_trade_no', ddl: "ADD COLUMN `out_trade_no` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'transaction_id', ddl: "ADD COLUMN `transaction_id` VARCHAR(64) NOT NULL DEFAULT ''" },
      { name: 'prepay_id', ddl: "ADD COLUMN `prepay_id` VARCHAR(64) NOT NULL DEFAULT ''" },
      // 下单/状态机映射已读取这些列，老库缺失会让每次创建订单在 COMMIT 时返回 500。
      { name: 'version', ddl: 'ADD COLUMN `version` INT NOT NULL DEFAULT 0' },
      { name: 'status_before_refund', ddl: 'ADD COLUMN `status_before_refund` TINYINT NOT NULL DEFAULT -1' },
      { name: 'discount_fen', ddl: 'ADD COLUMN `discount_fen` BIGINT NOT NULL DEFAULT 0' },
      { name: 'deduct_fen', ddl: 'ADD COLUMN `deduct_fen` BIGINT NOT NULL DEFAULT 0' },
      { name: 'discount_detail', ddl: 'ADD COLUMN `discount_detail` JSON NULL' },
      { name: 'freight_detail', ddl: 'ADD COLUMN `freight_detail` JSON NULL' },
    ],
  },
  {
    // 订单明细落门店快照是商家行级隔离和退款归属的前置字段。
    // 老库缺列时下单事务会在写 order_items 时 500，主单也会整体回滚。
    table: 'order_items',
    columns: [
      { name: 'shop_id', ddl: 'ADD COLUMN `shop_id` INT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'farmer_income',
    columns: [
      { name: 'entry_type', ddl: "ADD COLUMN `entry_type` VARCHAR(24) NOT NULL DEFAULT 'income'" },
      { name: 'refund_no', ddl: "ADD COLUMN `refund_no` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'original_income_id', ddl: 'ADD COLUMN `original_income_id` INT NOT NULL DEFAULT 0' },
    ],
  },
  {
    // 多用户改造（A3，2026-10-28）：inviterBindTime 一直在 JSON 里有、表里没有（静默丢字段）
    table: 'mp_users',
    columns: [
      { name: 'inviter_bind_time', ddl: 'ADD COLUMN `inviter_bind_time` BIGINT NOT NULL DEFAULT 0' },
      // P1-4（2026-11-25）：认领标记。缺列 → to()/from() 读写 claimable 直接报 Unknown column，
      // 登录链路整体 500，所以必须登记自愈。
      { name: 'claimable', ddl: 'ADD COLUMN `claimable` TINYINT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'admin_users',
    columns: [
      { name: 'mfa_secret', ddl: "ADD COLUMN `mfa_secret` VARCHAR(64) NOT NULL DEFAULT ''" },
      { name: 'fail_count', ddl: 'ADD COLUMN `fail_count` INT NOT NULL DEFAULT 0' },
      { name: 'locked_until', ddl: 'ADD COLUMN `locked_until` BIGINT NOT NULL DEFAULT 0' },
      { name: 'password_updated_at', ddl: "ADD COLUMN `password_updated_at` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'token_version', ddl: 'ADD COLUMN `token_version` INT NOT NULL DEFAULT 0' },
      // 商家端数据域（2026-11-03）：merchantScope 靠这两列判断「这是谁家的店」。
      // 老库缺列时 admin.shopId 恒为 0 → 商家账号被判 kind='unbound' → 40304，
      // 商品/订单/发货全不可用，表现为「商家端登录得上但什么都干不了」，必须登记自愈。
      { name: 'shop_id', ddl: 'ADD COLUMN `shop_id` INT NOT NULL DEFAULT 0' },
      { name: 'farmer_id', ddl: 'ADD COLUMN `farmer_id` INT NOT NULL DEFAULT 0' },
      // 商家账号开通（2026-11-05）：审核通过即建号，密码不落库、靠一次性激活码首设。
      // 老库缺这两列时激活码写进去就丢，商家永远登不进去（静默失效，必须自愈）。
      { name: 'activate_code', ddl: "ADD COLUMN `activate_code` VARCHAR(64) NOT NULL DEFAULT ''" },
      { name: 'activate_expire_at', ddl: 'ADD COLUMN `activate_expire_at` BIGINT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'freight_templates',
    columns: [
      { name: 'packaging_weight_g', ddl: 'ADD COLUMN `packaging_weight_g` INT NOT NULL DEFAULT 0' },
      { name: 'region_rules', ddl: 'ADD COLUMN `region_rules` JSON NULL' },
      // 免运费开关：老库启动时自动补列，默认 0（照常收运费），无需手工跑迁移
      { name: 'free_shipping', ddl: 'ADD COLUMN `free_shipping` TINYINT NOT NULL DEFAULT 0' },
    ],
  },
  {
    // 门店的商家后台归属人。此前只有 JSON 快照里有 ownerAdminId，表里没这列，
    // MySQL 驱动按脏实体写回时直接丢弃 → 「运营开通了账号，刷新又没了」。
    table: 'shops',
    columns: [
      // 老库曾缺这两列：读取时静默变成 0，导致「农户有商品、却永远找不到门店」，
      // 视频绑定和履约都会报“商家门店不存在”。
      { name: 'farmer_id', ddl: 'ADD COLUMN `farmer_id` INT NULL DEFAULT NULL' },
      { name: 'owner_admin_id', ddl: 'ADD COLUMN `owner_admin_id` INT NOT NULL DEFAULT 0' },
      { name: 'wechat_sub_mchid', ddl: "ADD COLUMN `wechat_sub_mchid` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'freight_template_id', ddl: 'ADD COLUMN `freight_template_id` INT NOT NULL DEFAULT 0' },
      // 店铺设置确认时间：老库没有这列时，商家保存设置会被静默丢掉，
      // 表现为「明明设过运费，还是被当成没设置」—— 必须登记自愈
      { name: 'setup_time', ddl: 'ADD COLUMN `setup_time` BIGINT NOT NULL DEFAULT 0' },
      /*
       * 主体证照（2026-11-20）：上线审计发现 shops 表没有主体资质字段，
       * 《电商法》第二十七条要求的核验登记无法落地。缺列时运营端录不进去，
       * 而审核门禁又会把所有店铺拦下 —— 必须自愈。
       */
      { name: 'entity_type', ddl: "ADD COLUMN `entity_type` VARCHAR(24) NOT NULL DEFAULT ''" },
      { name: 'license_no', ddl: "ADD COLUMN `license_no` VARCHAR(64) NOT NULL DEFAULT ''" },
      { name: 'license_name', ddl: "ADD COLUMN `license_name` VARCHAR(128) NOT NULL DEFAULT ''" },
      { name: 'license_img', ddl: "ADD COLUMN `license_img` VARCHAR(512) NOT NULL DEFAULT ''" },
      { name: 'license_expire', ddl: "ADD COLUMN `license_expire` VARCHAR(16) NOT NULL DEFAULT ''" },
      { name: 'license_verified_at', ddl: 'ADD COLUMN `license_verified_at` BIGINT NOT NULL DEFAULT 0' },
      /*
       * 商家自助上传证照（2026-11-23）：商家提交 → 运营核验/驳回。
       * submit_at 用来把「商家刚交的新材料」排到运营队列前面；
       * reject_reason 是驳回原因，没有它商家只能看到「待核验」永远挂着。
       */
      { name: 'license_submit_at', ddl: 'ADD COLUMN `license_submit_at` BIGINT NOT NULL DEFAULT 0' },
      { name: 'license_reject_reason', ddl: "ADD COLUMN `license_reject_reason` VARCHAR(255) NOT NULL DEFAULT ''" },
      /*
       * 店铺公告（2026-12-07，设计稿 M44 底部橙条「冬季蜜源少，本月每日限 20 瓶」）：
       * 原来 shops 表没有这个字段，商家连一句「本月限量」都发布不出去。
       * 缺列时 mysqlStore 的整行写入会把 notice 静默丢弃（只写已登记的列），
       * 表现为「商家填了公告、刷新就没了」—— 必须登记自愈。
       */
      { name: 'notice', ddl: "ADD COLUMN `notice` VARCHAR(255) NOT NULL DEFAULT ''" },
      /*
       * 缺口 4（plans/008）：入驻审核结果。缺列时 shop.js 里 s.auditReason / s.auditTime
       * 写进去被静默丢弃，读回来恒为 '' —— 运营端店详情看不到驳回原因，
       * resubmit 幂等键退化成 Date.now()，重复提交会重复通知。
       * 注意与 license_reject_reason（证照核验驳回）是两回事。
       */
      { name: 'audit_reason', ddl: "ADD COLUMN `audit_reason` VARCHAR(255) NOT NULL DEFAULT ''" },
      { name: 'audit_time', ddl: "ADD COLUMN `audit_time` VARCHAR(32) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 分账改造 T4：佣金记录要能回答「这笔归属谁」——本人 / 上级，运营端据此展示 shareRoleText
    table: 'commission_records',
    columns: [
      { name: 'share_role', ddl: "ADD COLUMN `share_role` VARCHAR(16) NOT NULL DEFAULT ''" },
    ],
  },
  // pickup_records 迁移块已随自提下线删除（批次 4，2026-10-27）
  {
    // 冲正链：运营端靠 reverse_of 拦「同一笔重复冲正」，漏了这列防护会静默失效；
    // pay_channel 是打款通道留痕（本期恒 pending），一起补齐避免再漏
    table: 'platform_ledger',
    columns: [
      { name: 'reverse_of', ddl: 'ADD COLUMN `reverse_of` BIGINT NOT NULL DEFAULT 0' },
      { name: 'pay_channel', ddl: "ADD COLUMN `pay_channel` VARCHAR(16) NOT NULL DEFAULT 'pending'" },
    ],
  },
  {
    // 佣金打款凭证号（单轨本期恒空，留痕占位）
    table: 'commission_records',
    columns: [
      { name: 'settle_no', ddl: "ADD COLUMN `settle_no` VARCHAR(32) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 故事流视频通道：老库升级后这三列不存在，视频地址写进 scope 也存不下去，
    // 表现为「运营端填了视频，小程序永远看不到」的静默失效 —— 必须登记自愈
    table: 'farmers',
    columns: [
      { name: 'video_url', ddl: "ADD COLUMN `video_url` VARCHAR(512) NOT NULL DEFAULT ''" },
      { name: 'video_poster', ddl: "ADD COLUMN `video_poster` VARCHAR(512) NOT NULL DEFAULT ''" },
      { name: 'video_duration_sec', ddl: 'ADD COLUMN `video_duration_sec` INT NOT NULL DEFAULT 0' },
      { name: 'enroll_code', ddl: "ADD COLUMN `enroll_code` VARCHAR(16) NOT NULL DEFAULT ''" },
      { name: 'merchant_key', ddl: 'ADD COLUMN `merchant_key` VARCHAR(64) NULL DEFAULT NULL' },
    ],
  },
  {
    // 多租户（2026-11-06）：老库 farmers 没有 user_id / disability_level。
    // 少了 user_id，商家输码认领在 MySQL 下会被静默丢弃 —— 刷新后“店又不见了”。
    table: 'farmers',
    columns: [
      { name: 'user_id', ddl: 'ADD COLUMN `user_id` INT NULL DEFAULT NULL' },
      { name: 'disability_level', ddl: 'ADD COLUMN `disability_level` TINYINT NOT NULL DEFAULT 0' },
      { name: 'region_json', ddl: 'ADD COLUMN `region_json` JSON NULL' },
      { name: 'contact_name', ddl: "ADD COLUMN `contact_name` VARCHAR(64) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 历史单例 farmerSelf 也要能往返残疾等级（否则 audit_roundtrip 报“读不回来”）
    table: 'farmer_profiles',
    columns: [
      { name: 'disability_level', ddl: 'ADD COLUMN `disability_level` TINYINT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'messages',
    columns: [
      { name: 'goods_id', ddl: 'ADD COLUMN `goods_id` INT NOT NULL DEFAULT 0' },
    ],
  },
  {
    // 商品性质与资质（1105 会议）：加工食品必须在商品维度带证，工艺品免资质
    table: 'goods',
    columns: [
      // v0.4 就已进入 schema，但老库缺迁移会让商品列表直接报 unknown column。
      { name: 'weight_g', ddl: 'ADD COLUMN `weight_g` INT NOT NULL DEFAULT 0' },
      { name: 'goods_type', ddl: 'ADD COLUMN `goods_type` TINYINT NOT NULL DEFAULT 1' },
      { name: 'license_type', ddl: "ADD COLUMN `license_type` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'license_url', ddl: "ADD COLUMN `license_url` VARCHAR(512) NOT NULL DEFAULT ''" },
      { name: 'license_issuer', ddl: "ADD COLUMN `license_issuer` VARCHAR(128) NOT NULL DEFAULT ''" },
      { name: 'video_url', ddl: "ADD COLUMN `video_url` VARCHAR(512) NOT NULL DEFAULT ''" },
      { name: 'video_poster', ddl: "ADD COLUMN `video_poster` VARCHAR(512) NOT NULL DEFAULT ''" },
      { name: 'offline_reason', ddl: "ADD COLUMN `offline_reason` VARCHAR(255) NOT NULL DEFAULT ''" },
      { name: 'offline_suggestion', ddl: "ADD COLUMN `offline_suggestion` VARCHAR(500) NOT NULL DEFAULT ''" },
      { name: 'offline_by_admin_id', ddl: 'ADD COLUMN `offline_by_admin_id` INT NOT NULL DEFAULT 0' },
      { name: 'offline_by_name', ddl: "ADD COLUMN `offline_by_name` VARCHAR(64) NOT NULL DEFAULT ''" },
      { name: 'offline_time', ddl: "ADD COLUMN `offline_time` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'review_status', ddl: "ADD COLUMN `review_status` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'review_submit_time', ddl: "ADD COLUMN `review_submit_time` VARCHAR(32) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 爱心值三桶（1105 会议）：老库没有 bucket / 捐赠来源拆分列
    table: 'love_transactions',
    columns: [
      { name: 'bucket', ddl: "ADD COLUMN `bucket` VARCHAR(8) NOT NULL DEFAULT ''" },
      // L8 爱心值有效期：到期时间（毫秒时间戳），0=永久有效
      { name: 'expire_at', ddl: 'ADD COLUMN `expire_at` BIGINT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'donations',
    columns: [
      { name: 'gift_love', ddl: 'ADD COLUMN `gift_love` INT NOT NULL DEFAULT 0' },
      { name: 'cash_love', ddl: 'ADD COLUMN `cash_love` INT NOT NULL DEFAULT 0' },
      { name: 'merchant_gift_fen', ddl: 'ADD COLUMN `merchant_gift_fen` BIGINT NOT NULL DEFAULT 0' },
      { name: 'merchant_cash_fen', ddl: 'ADD COLUMN `merchant_cash_fen` BIGINT NOT NULL DEFAULT 0' },
      { name: 'target_project_id', ddl: 'ADD COLUMN `target_project_id` INT NOT NULL DEFAULT 0' },
      // P1（2026-11-30 R2/R3）：公益积分拆桶的台账列（映射见 donations spec）
      { name: 'welfare_love', ddl: 'ADD COLUMN `welfare_love` INT NOT NULL DEFAULT 0' },
      { name: 'merchant_welfare_fen', ddl: 'ADD COLUMN `merchant_welfare_fen` BIGINT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'charity_projects',
    columns: [
      { name: 'status', ddl: 'ADD COLUMN `status` TINYINT NOT NULL DEFAULT 1' },
      { name: 'recommended', ddl: 'ADD COLUMN `recommended` TINYINT NOT NULL DEFAULT 0' },
      { name: 'sort', ddl: 'ADD COLUMN `sort` INT NOT NULL DEFAULT 0' },
      { name: 'start_time', ddl: "ADD COLUMN `start_time` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'end_time', ddl: "ADD COLUMN `end_time` VARCHAR(32) NOT NULL DEFAULT ''" },
      // P1（2026-11-30 T3 字段契约）：项目审核四列，存量行默认=通过（0 待审 / 1 通过 / 2 驳回）
      { name: 'audit_status', ddl: 'ADD COLUMN `audit_status` TINYINT NOT NULL DEFAULT 1' },
      { name: 'audit_note', ddl: "ADD COLUMN `audit_note` VARCHAR(255) NOT NULL DEFAULT ''" },
      { name: 'audit_time', ddl: "ADD COLUMN `audit_time` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'audit_admin_name', ddl: "ADD COLUMN `audit_admin_name` VARCHAR(64) NOT NULL DEFAULT ''" },
      // L4 受益农户：逗号分隔 id 串，存量行空 = 未设置（不追溯）
      { name: 'beneficiary_farmer_ids', ddl: "ADD COLUMN `beneficiary_farmer_ids` VARCHAR(255) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 爱心值 P1（2026-11-30）：风控事件复核列。P0 建表时还没有这五列，老库必须补列，
    // 否则 B 端复核路由（routes/admin/risk.js）写 review_* 即报 unknown column。
    table: 'risk_events',
    columns: [
      { name: 'status', ddl: 'ADD COLUMN `status` TINYINT NOT NULL DEFAULT 0' },
      { name: 'review_note', ddl: "ADD COLUMN `review_note` VARCHAR(255) NOT NULL DEFAULT ''" },
      { name: 'review_admin_id', ddl: 'ADD COLUMN `review_admin_id` BIGINT NOT NULL DEFAULT 0' },
      { name: 'review_admin_name', ddl: "ADD COLUMN `review_admin_name` VARCHAR(64) NOT NULL DEFAULT ''" },
      { name: 'review_time', ddl: "ADD COLUMN `review_time` VARCHAR(32) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 曝光位停售现金、改爱心值（1105 会议）
    table: 'exposures',
    columns: [
      { name: 'pay_type', ddl: 'ADD COLUMN `pay_type` TINYINT NOT NULL DEFAULT 1' },
      { name: 'love_cost', ddl: 'ADD COLUMN `love_cost` INT NOT NULL DEFAULT 0' },
      { name: 'love_paid_welfare', ddl: 'ADD COLUMN `love_paid_welfare` INT NOT NULL DEFAULT 0' },
      { name: 'love_paid_cash', ddl: 'ADD COLUMN `love_paid_cash` INT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'categories',
    columns: [
      { name: 'parent_key', ddl: "ADD COLUMN `parent_key` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'nature_code', ddl: "ADD COLUMN `nature_code` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'level', ddl: 'ADD COLUMN `level` TINYINT NOT NULL DEFAULT 1' },
      { name: 'selectable', ddl: 'ADD COLUMN `selectable` TINYINT NOT NULL DEFAULT 1' },
      { name: 'qualification_policy_code', ddl: "ADD COLUMN `qualification_policy_code` VARCHAR(64) NOT NULL DEFAULT ''" },
      { name: 'status', ddl: 'ADD COLUMN `status` TINYINT NOT NULL DEFAULT 1' },
    ],
  },
  {
    table: 'goods',
    columns: [
      { name: 'primary_video_id', ddl: 'ADD COLUMN `primary_video_id` INT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'story_videos',
    columns: [
      { name: 'primary_goods_id', ddl: 'ADD COLUMN `primary_goods_id` INT NOT NULL DEFAULT 0' },
      { name: 'scope_type', ddl: "ADD COLUMN `scope_type` VARCHAR(24) NOT NULL DEFAULT 'farmer_story'" },
    ],
  },
  {
    // 2026-11-11：换零钱打款凭证 / 人工冲正并发抢占 / 商品视频草稿归属
    table: 'love_exchanges',
    columns: [
      { name: 'voucher_url', ddl: "ADD COLUMN `voucher_url` VARCHAR(512) NOT NULL DEFAULT ''" },
    ],
  },
  {
    table: 'platform_ledger',
    columns: [
      { name: 'adjusted_by', ddl: 'ADD COLUMN `adjusted_by` BIGINT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'goods_media',
    columns: [
      { name: 'uploader_admin_id', ddl: 'ADD COLUMN `uploader_admin_id` INT NOT NULL DEFAULT 0' },
      // 2026-11-26（P2）：秒传去重的内容指纹。老库必须补列，否则写入即报 unknown column。
      { name: 'checksum', ddl: "ADD COLUMN `checksum` VARCHAR(64) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 2026-11-11：站内信业务幂等键（重复操作不叠加消息）
    table: 'messages',
    columns: [
      { name: 'notice_key', ddl: "ADD COLUMN `notice_key` VARCHAR(128) NOT NULL DEFAULT ''" },
    ],
  },
  {
    table: 'admin_messages',
    columns: [
      { name: 'notice_key', ddl: "ADD COLUMN `notice_key` VARCHAR(128) NOT NULL DEFAULT ''" },
    ],
  },
  {
    // 2026-11-11：资金并发乐观锁（爱心值账户 / 结算快照 / 商家结算单）
    table: 'love_accounts',
    columns: [
      { name: 'version', ddl: 'ADD COLUMN `version` INT NOT NULL DEFAULT 0' },
      // 透支标记（2026-12-04）：见 schema.sql 同名列注释
      { name: 'overdraft', ddl: 'ADD COLUMN `overdraft` TINYINT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'settlement_snapshots',
    columns: [
      { name: 'version', ddl: 'ADD COLUMN `version` INT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'merchant_settlements',
    columns: [
      { name: 'version', ddl: 'ADD COLUMN `version` INT NOT NULL DEFAULT 0' },
    ],
  },
  {
    /*
     * 缺口 5（plans/008）：招商线索的秒级去重与倒序都要数值比较，
     * leads 表却只有 create_time 这个展示字符串。缺列时 mp.account.js 的
     * 24h 限频读回恒 0（同手机号可无限刷线索），admin/content.js 的倒序失效。
     */
    table: 'leads',
    columns: [
      { name: 'create_time_ms', ddl: 'ADD COLUMN `create_time_ms` BIGINT NOT NULL DEFAULT 0' },
    ],
  },
  {
    /*
     * 缺口 3（plans/008）：后台账号与小程序用户的绑定。
     * merchantOwnership.js 读 admin.mpUserId 判断「这个后台账号对应哪个微信用户」，
     * 命中则复用主店铺数据域 → 禁止购买本店商品。缺列时写入被静默丢弃，
     * 自购拦截对客服/子账号完全失效（可绕开风控刷单）。0 = 未绑定。
     */
    table: 'admin_users',
    columns: [
      { name: 'mp_user_id', ddl: 'ADD COLUMN `mp_user_id` BIGINT NOT NULL DEFAULT 0' },
    ],
  },
  /*
   * 问题6：老数据隔离。`data_version` = 1 新数据（默认）/ 0 老系统迁移数据。
   * 查询层（routes/admin/settlement.js 的 filterLegacy）默认只取 1，
   * 显式带 includeLegacy=1 才返回历史行并打 legacy 标记。
   * 默认值 1 保证已有业务行不会被当成迁移数据误伤。
   */
  {
    table: 'settlements',
    columns: [
      { name: 'data_version', ddl: 'ADD COLUMN `data_version` INT NOT NULL DEFAULT 1' },
    ],
  },
  {
    table: 'debts',
    columns: [
      { name: 'data_version', ddl: 'ADD COLUMN `data_version` INT NOT NULL DEFAULT 1' },
    ],
  },
  {
    table: 'merchant_settlements',
    columns: [
      { name: 'data_version', ddl: 'ADD COLUMN `data_version` INT NOT NULL DEFAULT 1' },
    ],
  },
  /*
   * 2026-12-04：v0.4 社区电商转型的列漏登记自愈（老库从 v0.3 升级时暴露）。
   *
   * 这几列在 schema.sql 里早就有了，但 COLUMN_MIGRATIONS 没登记，于是：
   *   - 新库（setup_mysql 跑过 schema.sql）一切正常；
   *   - 老库升级后 `store.init()` 的种子回写会报 `Unknown column 'shop_id'`，
   *     表现为**服务直接起不来**（启动失败：Unknown column 'shop_id' in 'field list'）。
   *
   * 属于《本地回归环境准备》里点名的「三处都要改，少一处就会漏」典型事故，
   * 补登记后老库启动即自愈，不需要重建库、不会动业务数据。
   */
  {
    table: 'goods',
    columns: [
      { name: 'shop_id', ddl: 'ADD COLUMN `shop_id` INT NOT NULL DEFAULT 0' },
      { name: 'lng', ddl: 'ADD COLUMN `lng` DECIMAL(10,7) NOT NULL DEFAULT 0' },
      { name: 'lat', ddl: 'ADD COLUMN `lat` DECIMAL(10,7) NOT NULL DEFAULT 0' },
      { name: 'geo_hash', ddl: "ADD COLUMN `geo_hash` VARCHAR(16) NOT NULL DEFAULT ''" },
      { name: 'fulfill_types', ddl: 'ADD COLUMN `fulfill_types` JSON NULL' },
    ],
  },
  {
    table: 'mp_users',
    columns: [
      { name: 'invite_code', ddl: "ADD COLUMN `invite_code` VARCHAR(16) NOT NULL DEFAULT ''" },
      { name: 'inviter_user_id', ddl: 'ADD COLUMN `inviter_user_id` INT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'addresses',
    columns: [
      { name: 'addr_type', ddl: 'ADD COLUMN `addr_type` TINYINT NOT NULL DEFAULT 1' },
      { name: 'lng', ddl: 'ADD COLUMN `lng` DECIMAL(10,7) NOT NULL DEFAULT 0' },
      { name: 'lat', ddl: 'ADD COLUMN `lat` DECIMAL(10,7) NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'orders',
    columns: [
      { name: 'shop_id', ddl: 'ADD COLUMN `shop_id` INT NOT NULL DEFAULT 0' },
      { name: 'fulfill_type', ddl: 'ADD COLUMN `fulfill_type` TINYINT NOT NULL DEFAULT 0' },
      { name: 'deliver_time', ddl: 'ADD COLUMN `deliver_time` BIGINT NULL' },
      { name: 'delivery_fee', ddl: 'ADD COLUMN `delivery_fee` BIGINT NOT NULL DEFAULT 0' },
      { name: 'parent_order_no', ddl: "ADD COLUMN `parent_order_no` VARCHAR(32) NOT NULL DEFAULT ''" },
      { name: 'inviter_user_id', ddl: 'ADD COLUMN `inviter_user_id` INT NOT NULL DEFAULT 0' },
      // 内容归因（S3）：老库缺列时订单读不回来源视频，看板会一直 0（不会报错 → 更难发现）
      { name: 'source_story_video_id', ddl: 'ADD COLUMN `source_story_video_id` INT NOT NULL DEFAULT 0' },
    ],
  },
];

const COLUMN_TYPE_MIGRATIONS = [
  {
    // order_deduct_refund 为 19 字符；旧 VARCHAR(16) 会令退款提交整单回滚。
    table: 'love_transactions',
    column: 'type',
    dataType: 'varchar',
    minLength: 32,
    ddl: "MODIFY COLUMN `type` VARCHAR(32) NOT NULL DEFAULT ''",
  },
  {
    table: 'love_accounts',
    column: 'balance',
    dataType: 'decimal',
    precision: 18,
    scale: 2,
    ddl: 'MODIFY COLUMN `balance` DECIMAL(18,2) NOT NULL DEFAULT 0',
  },
  {
    table: 'love_accounts',
    column: 'total_in',
    dataType: 'decimal',
    precision: 18,
    scale: 2,
    ddl: 'MODIFY COLUMN `total_in` DECIMAL(18,2) NOT NULL DEFAULT 0',
  },
  {
    table: 'love_accounts',
    column: 'total_out',
    dataType: 'decimal',
    precision: 18,
    scale: 2,
    ddl: 'MODIFY COLUMN `total_out` DECIMAL(18,2) NOT NULL DEFAULT 0',
  },
  {
    table: 'love_transactions',
    column: 'amount',
    dataType: 'decimal',
    precision: 18,
    scale: 2,
    ddl: 'MODIFY COLUMN `amount` DECIMAL(18,2) NOT NULL DEFAULT 0',
  },
  {
    table: 'love_transactions',
    column: 'balance_after',
    dataType: 'decimal',
    precision: 18,
    scale: 2,
    ddl: 'MODIFY COLUMN `balance_after` DECIMAL(18,2) NOT NULL DEFAULT 0',
  },
];

const INDEX_MIGRATIONS = [
  {
    table: 'shops',
    name: 'uk_farmer',
    ddl: 'ADD UNIQUE KEY `uk_farmer` (`farmer_id`)',
  },
];

async function ensureDomainTables() {
  const statements = [
    "CREATE TABLE IF NOT EXISTS `farmer_qualifications` (" +
      "`qualification_id` INT NOT NULL,`farmer_id` INT NOT NULL," +
      "`type_code` VARCHAR(64) NOT NULL DEFAULT '',`certificate_no` VARCHAR(64) NOT NULL DEFAULT ''," +
      "`issuer` VARCHAR(128) NOT NULL DEFAULT '',`valid_from` VARCHAR(10) NOT NULL DEFAULT ''," +
      "`valid_to` VARCHAR(10) NOT NULL DEFAULT '',`file_name` VARCHAR(128) NOT NULL DEFAULT ''," +
      "`file_url` VARCHAR(512) NOT NULL DEFAULT '',`status` VARCHAR(24) NOT NULL DEFAULT 'pending'," +
      "`source` VARCHAR(24) NOT NULL DEFAULT 'goods',`reviewed_by` INT NOT NULL DEFAULT 0," +
      "`review_time` VARCHAR(32) NOT NULL DEFAULT '',`create_time` VARCHAR(32) NOT NULL DEFAULT ''," +
      "`update_time` VARCHAR(32) NOT NULL DEFAULT '',PRIMARY KEY (`qualification_id`)," +
      "KEY `idx_farmer_status` (`farmer_id`,`status`,`valid_to`)) ENGINE=InnoDB",
    "CREATE TABLE IF NOT EXISTS `farmer_stores` (" +
      "`store_id` INT NOT NULL,`farmer_id` INT NOT NULL,`store_name` VARCHAR(64) NOT NULL," +
      "`logo` VARCHAR(512) NOT NULL DEFAULT '',`intro` VARCHAR(500) NOT NULL DEFAULT ''," +
      "`dispatch_contact_name` VARCHAR(64) NOT NULL DEFAULT '',`dispatch_phone` VARCHAR(20) NOT NULL DEFAULT ''," +
      "`dispatch_region` VARCHAR(128) NOT NULL DEFAULT '',`dispatch_address` VARCHAR(255) NOT NULL DEFAULT ''," +
      "`status` VARCHAR(24) NOT NULL DEFAULT 'active',`onboard_time` VARCHAR(32) NOT NULL DEFAULT ''," +
      "`create_time` VARCHAR(32) NOT NULL DEFAULT '',`update_time` VARCHAR(32) NOT NULL DEFAULT ''," +
      "PRIMARY KEY (`store_id`),UNIQUE KEY `uk_farmer_store` (`farmer_id`)) ENGINE=InnoDB",
    "CREATE TABLE IF NOT EXISTS `pickup_points` (" +
      "`pickup_point_id` INT NOT NULL,`store_id` INT NOT NULL,`farmer_id` INT NOT NULL," +
      "`legacy_shop_id` INT NOT NULL DEFAULT 0,`name` VARCHAR(64) NOT NULL," +
      "`point_type` VARCHAR(24) NOT NULL DEFAULT 'pickup',`contact_name` VARCHAR(64) NOT NULL DEFAULT ''," +
      "`contact_phone` VARCHAR(20) NOT NULL DEFAULT '',`province` VARCHAR(32) NOT NULL DEFAULT ''," +
      "`city` VARCHAR(32) NOT NULL DEFAULT '',`district` VARCHAR(32) NOT NULL DEFAULT ''," +
      "`address` VARCHAR(255) NOT NULL DEFAULT '',`lng` DECIMAL(10,7) NOT NULL DEFAULT 0," +
      "`lat` DECIMAL(10,7) NOT NULL DEFAULT 0,`geo_hash` VARCHAR(16) NOT NULL DEFAULT ''," +
      "`business_hours` VARCHAR(128) NOT NULL DEFAULT '',`pickup_enabled` TINYINT NOT NULL DEFAULT 0," +
      "`status` VARCHAR(24) NOT NULL DEFAULT 'active',`audit_status` VARCHAR(24) NOT NULL DEFAULT 'approved'," +
      "`audit_reason` VARCHAR(255) NOT NULL DEFAULT '',`create_time` VARCHAR(32) NOT NULL DEFAULT ''," +
      "`update_time` VARCHAR(32) NOT NULL DEFAULT '',PRIMARY KEY (`pickup_point_id`)," +
      "KEY `idx_store` (`store_id`),KEY `idx_farmer` (`farmer_id`)) ENGINE=InnoDB",
    "CREATE TABLE IF NOT EXISTS `story_video_goods` (" +
      "`id` INT NOT NULL,`story_video_id` INT NOT NULL,`goods_id` INT NOT NULL," +
      "`relation_type` VARCHAR(24) NOT NULL DEFAULT 'related',`sort` INT NOT NULL DEFAULT 0," +
      "`create_time` VARCHAR(32) NOT NULL DEFAULT '',PRIMARY KEY (`id`)," +
      "UNIQUE KEY `uk_video_goods` (`story_video_id`,`goods_id`),KEY `idx_goods` (`goods_id`)) ENGINE=InnoDB",
    "CREATE TABLE IF NOT EXISTS `goods_qualification_bindings` (" +
      "`id` INT NOT NULL,`goods_id` INT NOT NULL,`qualification_id` INT NOT NULL," +
      "`source_type` VARCHAR(24) NOT NULL DEFAULT 'farmer',`create_time` VARCHAR(32) NOT NULL DEFAULT ''," +
      "PRIMARY KEY (`id`),UNIQUE KEY `uk_goods_qualification` (`goods_id`,`qualification_id`)," +
      "KEY `idx_qualification` (`qualification_id`)) ENGINE=InnoDB",
    "CREATE TABLE IF NOT EXISTS `goods_media` (" +
      "`id` BIGINT NOT NULL AUTO_INCREMENT,`goods_id` INT NOT NULL DEFAULT 0," +
      "`media_type` VARCHAR(16) NOT NULL,`role_type` VARCHAR(16) NOT NULL DEFAULT 'gallery'," +
      "`url` VARCHAR(512) NOT NULL,`poster_url` VARCHAR(512) NOT NULL DEFAULT ''," +
      "`thumbnail_url` VARCHAR(512) NOT NULL DEFAULT '',`duration_ms` INT NOT NULL DEFAULT 0," +
      "`width` INT NOT NULL DEFAULT 0,`height` INT NOT NULL DEFAULT 0," +
      "`size_bytes` BIGINT NOT NULL DEFAULT 0,`mime_type` VARCHAR(64) NOT NULL DEFAULT ''," +
      "`sort` INT NOT NULL DEFAULT 0,`status` VARCHAR(24) NOT NULL DEFAULT 'ready'," +
      "`error_message` VARCHAR(255) NOT NULL DEFAULT '',`source_url` VARCHAR(512) NOT NULL DEFAULT ''," +
      // 2026-11-26（P2）：内容指纹，秒传去重；索引用于按 checksum 查已有视频
      "`checksum` VARCHAR(64) NOT NULL DEFAULT ''," +
      "`uploader_admin_id` INT NOT NULL DEFAULT 0," +
      "`attempt_count` INT NOT NULL DEFAULT 0,`lease_until` BIGINT NOT NULL DEFAULT 0," +
      "`create_time` DATETIME NOT NULL,`update_time` DATETIME NOT NULL," +
      "PRIMARY KEY (`id`),KEY `idx_goods_sort` (`goods_id`,`sort`)," +
      "KEY `idx_checksum` (`checksum`)," +
      "KEY `idx_status` (`status`,`media_type`)) ENGINE=InnoDB",
    "CREATE TABLE IF NOT EXISTS `reviews` (" +
      "`id` INT NOT NULL,`order_no` VARCHAR(32) NOT NULL DEFAULT ''," +
      "`goods_id` INT NOT NULL DEFAULT 0,`sku_id` INT NOT NULL DEFAULT 0," +
      "`shop_id` INT NOT NULL DEFAULT 0,`farmer_id` INT NOT NULL DEFAULT 0," +
      "`goods_name` VARCHAR(128) NOT NULL DEFAULT '',`goods_image` VARCHAR(512) NOT NULL DEFAULT ''," +
      "`user_id` INT NOT NULL DEFAULT 0," +
      "`nickname` VARCHAR(64) NOT NULL DEFAULT '',`nickname_masked` TINYINT NOT NULL DEFAULT 0," +
      "`rating` TINYINT NOT NULL DEFAULT 5,`content` VARCHAR(1000) NOT NULL DEFAULT ''," +
      "`spec_text` VARCHAR(128) NOT NULL DEFAULT '',`status` TINYINT NOT NULL DEFAULT 1," +
      "`sort` INT NOT NULL DEFAULT 0,`create_time` VARCHAR(32) NOT NULL DEFAULT ''," +
      "`reply_content` VARCHAR(500) NOT NULL DEFAULT '',`reply_time` VARCHAR(32) NOT NULL DEFAULT ''," +
      "`reply_by_name` VARCHAR(64) NOT NULL DEFAULT ''," +
      "PRIMARY KEY (`id`),KEY `idx_goods_status` (`goods_id`,`status`)," +
      "KEY `idx_farmer` (`farmer_id`),KEY `idx_order` (`order_no`)," +
      "UNIQUE KEY `uk_order_goods_sku` (`order_no`,`goods_id`,`sku_id`)) ENGINE=InnoDB",
    "CREATE TABLE IF NOT EXISTS `banned_words` (" +
      "`id` INT NOT NULL,`word` VARCHAR(64) NOT NULL,`category` VARCHAR(32) NOT NULL DEFAULT '其他违规'," +
      "`level` VARCHAR(16) NOT NULL DEFAULT 'block',`enabled` TINYINT NOT NULL DEFAULT 1," +
      "`create_time` VARCHAR(32) NOT NULL DEFAULT '',`update_time` VARCHAR(32) NOT NULL DEFAULT ''," +
      "PRIMARY KEY (`id`),UNIQUE KEY `uk_word` (`word`),KEY `idx_enabled` (`enabled`)) ENGINE=InnoDB",
    "CREATE TABLE IF NOT EXISTS `operation_log_redactions` (" +
      "`id` BIGINT NOT NULL AUTO_INCREMENT,`log_id` INT NOT NULL," +
      "`target_desc` VARCHAR(255) NOT NULL DEFAULT '',`before_json` TEXT NULL,`after_json` TEXT NULL," +
      "`reason` VARCHAR(255) NOT NULL DEFAULT '',`created_by` VARCHAR(64) NOT NULL DEFAULT 'system-cleanup'," +
      "`create_time` VARCHAR(32) NOT NULL DEFAULT '',PRIMARY KEY (`id`),KEY `idx_log_latest` (`log_id`,`id`)) ENGINE=InnoDB",
    /*
     * 商家代管人（plans/009）。必须进这张启动自愈表，不能只写 schema.sql：
     *   schema.sql 全是 CREATE TABLE IF NOT EXISTS，对**已存在的库**不生效，
     *   而 importSnapshot()（reset / 迁移脚本）会 DELETE FROM 这两个表 ——
     *   老库没建表时一句「表不存在」就会让全部冒烟脚本的 prepare() 直接失败。
     */
    "CREATE TABLE IF NOT EXISTS `merchant_members` (" +
      "`member_id` BIGINT NOT NULL AUTO_INCREMENT,`mp_user_id` BIGINT NOT NULL DEFAULT 0," +
      "`admin_id` INT NOT NULL DEFAULT 0,`shop_id` INT NOT NULL DEFAULT 0," +
      "`farmer_id` INT NOT NULL DEFAULT 0,`role` VARCHAR(16) NOT NULL DEFAULT 'deliver'," +
      "`status` TINYINT NOT NULL DEFAULT 1,`bind_time` BIGINT NOT NULL DEFAULT 0," +
      "`unbind_time` BIGINT NOT NULL DEFAULT 0,`bind_by` INT NOT NULL DEFAULT 0," +
      "PRIMARY KEY (`member_id`),KEY `idx_mp_user` (`mp_user_id`,`status`)," +
      "KEY `idx_shop` (`shop_id`,`status`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    "CREATE TABLE IF NOT EXISTS `merchant_invites` (" +
      "`invite_id` BIGINT NOT NULL AUTO_INCREMENT,`code` VARCHAR(64) NOT NULL DEFAULT ''," +
      "`shop_id` INT NOT NULL DEFAULT 0,`farmer_id` INT NOT NULL DEFAULT 0," +
      "`admin_id` INT NOT NULL DEFAULT 0,`expire_at` BIGINT NOT NULL DEFAULT 0," +
      "`used_at` BIGINT NOT NULL DEFAULT 0,`used_by` BIGINT NOT NULL DEFAULT 0," +
      "PRIMARY KEY (`invite_id`),UNIQUE KEY `uniq_code` (`code`)," +
      "KEY `idx_shop` (`shop_id`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    /*
     * 风控事件表（P0 2026-11-30，商家自捐拦截）。与 merchant_members 同一个理由必须进
     * 启动自愈：一旦注册进 SPECS，importSnapshot()（reset / 迁移脚本）就会 DELETE FROM
     * risk_events，老库没建这张表时冒烟与迁移脚本会直接报「表不存在」。
     * 列定义与 sql/schema.sql 保持一字不差（audit_roundtrip 按两边差集判红）。
     */
    "CREATE TABLE IF NOT EXISTS `risk_events` (" +
      "`event_id` INT NOT NULL," +
      "`type` VARCHAR(32) NOT NULL DEFAULT 'self_donation'," +
      "`rule` VARCHAR(32) NOT NULL DEFAULT ''," +
      "`user_id` BIGINT NOT NULL DEFAULT 0," +
      "`target_farmer_id` BIGINT NOT NULL DEFAULT 0," +
      "`target_project_id` INT NOT NULL DEFAULT 0," +
      "`amount` DECIMAL(12,2) NOT NULL DEFAULT 0," +
      "`blocked` TINYINT NOT NULL DEFAULT 1," +
      // P1（2026-11-30）复核五列，与 sql/schema.sql 保持一字不差（audit_roundtrip 按两边差集判红）
      "`status` TINYINT NOT NULL DEFAULT 0," +
      "`review_note` VARCHAR(255) NOT NULL DEFAULT ''," +
      "`review_admin_id` BIGINT NOT NULL DEFAULT 0," +
      "`review_admin_name` VARCHAR(64) NOT NULL DEFAULT ''," +
      "`review_time` VARCHAR(32) NOT NULL DEFAULT ''," +
      "`create_time` VARCHAR(32) NOT NULL DEFAULT ''," +
      "PRIMARY KEY (`event_id`),KEY `idx_user` (`user_id`)," +
      "KEY `idx_rule` (`rule`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    /*
     * M5 归档表（2026-11-24）：用 LIKE 从在线表复制结构，列与索引永远不会漂移。
     * 必须在启动时无条件建好 —— 读路径（listOrderStatusLogs / listNotifyEvents）
     * 会 UNION 这两张表，表不存在时会直接报错；空表对 UNION 无影响。
     */
    "CREATE TABLE IF NOT EXISTS `order_status_log_archive` LIKE `order_status_log`",
    "CREATE TABLE IF NOT EXISTS `payment_notify_events_archive` LIKE `payment_notify_events`",
    /*
     * 协议同意记录（2026-12-10）。与 risk_events 同一个理由必须进启动自愈：
     * 注册进 SPECS 后 importSnapshot()（reset / 迁移脚本）会 DELETE FROM agreement_consents，
     * 老库没这张表时冒烟与迁移脚本会直接报「表不存在」。
     * 列定义与 sql/schema.sql 保持一字不差（audit_roundtrip 按两边差集判红）。
     */
    "CREATE TABLE IF NOT EXISTS `agreement_consents` (" +
      "`consent_id` BIGINT NOT NULL AUTO_INCREMENT," +
      "`user_id` BIGINT NOT NULL DEFAULT 0," +
      "`bundle_version` VARCHAR(64) NOT NULL DEFAULT ''," +
      "`versions_json` TEXT NULL," +
      "`source` VARCHAR(24) NOT NULL DEFAULT 'mp'," +
      "`scene` VARCHAR(32) NOT NULL DEFAULT ''," +
      "`ip` VARCHAR(64) NOT NULL DEFAULT ''," +
      "`ua` VARCHAR(255) NOT NULL DEFAULT ''," +
      "`revoked` TINYINT NOT NULL DEFAULT 0," +
      "`revoke_time` BIGINT NOT NULL DEFAULT 0," +
      "`create_time` BIGINT NOT NULL DEFAULT 0," +
      "PRIMARY KEY (`consent_id`)," +
      "KEY `idx_user_time` (`user_id`,`create_time`)," +
      "KEY `idx_bundle` (`bundle_version`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
  ];
  for (let i = 0; i < statements.length; i++) await query(statements[i]);
  try {
    await query('ALTER TABLE `reviews` ADD UNIQUE KEY `uk_order_goods_sku` (`order_no`,`goods_id`,`sku_id`)');
  } catch (e) {
    if (e && e.code !== 'ER_DUP_KEYNAME') throw e;
  }
  // 老库新建 banned_words 表后是空的：补一次默认词库，避免升级后违禁词拦截静默失效
  try {
    const rows = await query('SELECT COUNT(*) AS n FROM `banned_words`');
    if (!rows.length || Number(rows[0].n) === 0) {
      const seedRows = require('../bannedWords').seedRows();
      if (seedRows.length) {
        await query(
          'INSERT IGNORE INTO `banned_words` (`id`,`word`,`category`,`level`,`enabled`,`create_time`,`update_time`) VALUES ?',
          [seedRows.map(function (r) {
            return [r.id, r.word, r.category, r.level, r.enabled, r.createTime, r.updateTime];
          })]
        );
        console.log('[store:mysql] 数据修复：违禁词库为空 → 已写入默认词库');
      }
    }
  } catch (e) {
    // 表不存在时由 schema.sql / 下次启动补齐，不阻断启动
  }
}

async function ensureColumns() {
  for (let t = 0; t < COLUMN_MIGRATIONS.length; t++) {
    const target = COLUMN_MIGRATIONS[t];
    try {
      const rows = await query(
        'SELECT `column_name` AS c FROM information_schema.`columns` WHERE `table_schema` = ? AND `table_name` = ?',
        [config.mysql.database, target.table]
      );
      const have = rows.map(function (r) { return r.c; });
      for (let i = 0; i < target.columns.length; i++) {
        const col = target.columns[i];
        if (have.indexOf(col.name) > -1) continue;
        await query('ALTER TABLE `' + target.table + '` ' + col.ddl);
        console.log('[store:mysql] 结构迁移：' + target.table + ' 新增列 ' + col.name);
      }
    } catch (e) {
      // 表还没建（首次 setup）时忽略，schema.sql 里已包含这些列
    }
  }
}

async function ensureColumnTypes() {
  for (let i = 0; i < COLUMN_TYPE_MIGRATIONS.length; i++) {
    const target = COLUMN_TYPE_MIGRATIONS[i];
    try {
      const rows = await query(
        'SELECT DATA_TYPE AS data_type, CHARACTER_MAXIMUM_LENGTH AS len, ' +
        'NUMERIC_PRECISION AS num_precision, NUMERIC_SCALE AS num_scale ' +
        'FROM information_schema.`columns` ' +
        'WHERE `table_schema` = ? AND `table_name` = ? AND `column_name` = ? LIMIT 1',
        [config.mysql.database, target.table, target.column]
      );
      if (!rows.length) continue;
      const row = rows[0];
      if (target.dataType === 'decimal') {
        if (String(row.data_type || '').toLowerCase() === 'decimal' &&
            Number(row.num_precision || 0) >= Number(target.precision || 0) &&
            Number(row.num_scale || 0) >= Number(target.scale || 0)) {
          continue;
        }
      } else if (Number(row.len || 0) >= target.minLength) {
        continue;
      }
      await query('ALTER TABLE `' + target.table + '` ' + target.ddl);
      console.log('[store:mysql] 结构迁移：' + target.table + '.' + target.column +
        ' 类型已更新');
    } catch (e) {
      // 资金精度迁移失败不能静默继续：BIGINT 会把小数爱心值再次截断。
      console.error('[store:mysql] 字段类型迁移失败：' +
        target.table + '.' + target.column + '：' + e.message);
      throw e;
    }
  }
}

async function ensureIndexes() {
  for (let i = 0; i < INDEX_MIGRATIONS.length; i++) {
    const target = INDEX_MIGRATIONS[i];
    try {
      const rows = await query(
        'SELECT `index_name` AS name FROM information_schema.`statistics` ' +
        'WHERE `table_schema` = ? AND `table_name` = ? AND `index_name` = ? LIMIT 1',
        [config.mysql.database, target.table, target.name]
      );
      if (rows.length) continue;
      await query('ALTER TABLE `' + target.table + '` ' + target.ddl);
      console.log('[store:mysql] 结构迁移：' + target.table + ' 新增唯一索引 ' + target.name);
    } catch (e) {
      // 新库由 schema.sql 直接创建索引；这里只兜老库。
    }
  }
}

function load() {
  const data = scope.current();
  if (!data) {
    throw new Error('不在数据作用域内：请通过 store.readScope() 获取快照后再访问（HTTP 请求由 app.js 自动建立作用域）');
  }
  return data;
}

/** 在一个作用域里执行 fn，并自动提交（成功）/ 回滚（异常） */
async function runInScope(fn) {
  const sc = await readScope({ cache: false });
  try {
    // 带句柄进入作用域：paymentWatch / 运维脚本在 runInScope 内也会调用
    // payment.completePayment，它们构造的 ctx 没有 scope 字段，
    // 只能靠 scope.currentHandle() 拿到 inTransaction。
    const result = await scope.runWith(sc.data, sc, function () { return fn(sc.data); });
    await sc.commit();
    return result;
  } catch (e) {
    throw e;
  }
}

/**
 * 用给定快照整体替换库内业务数据（reset / 迁移脚本共用）
 * @param {object} data 与 buildSeed() 同构的数据
 */
async function importSnapshot(data) {
  const conn = await getPool().getConnection();
  try {
    await conn.query('SET FOREIGN_KEY_CHECKS=0');
    await conn.beginTransaction();
    const tables = ['order_items', 'admin_roles', 'role_permissions', 'idempotents'].concat(
      SPECS.map(function (s) { return s.table; })
    ).concat(['farmer_profiles', 'mp_users', 'sequences', 'operation_logs', 'material_logs', 'track_events']);
    for (let i = 0; i < tables.length; i++) {
      await conn.query('DELETE FROM `' + tables[i] + '`');
    }
    for (let i = 0; i < SPECS.length; i++) {
      const spec = SPECS[i];
      const list = data[spec.collection] || [];
      for (let k = 0; k < list.length; k++) {
        await writeEntity(conn, spec, list[k]);
      }
    }
    await writeEntity(conn, SINGLE_SPECS.farmerSelf, data.farmerSelf);
    const seqRows = Object.keys(data.seq || {}).map(function (k) { return [k, data.seq[k]]; });
    if (seqRows.length) await conn.query('INSERT INTO `sequences` (`name`,`value`) VALUES ?', [seqRows]);
    const idemRows = Object.keys(data.idempotents || {}).map(function (k) { return [k, data.idempotents[k]]; });
    if (idemRows.length) await conn.query('INSERT INTO `idempotents` (`idempotent_key`,`order_no`) VALUES ?', [idemRows]);
    // 审计/埋点类：种子里的示例行也一并写入（只 INSERT）
    const auditRows = (data.auditLogs || []).map(function (l) {
      return [l.id || l.logId, l.adminId || 0, l.adminName || '', l.module || '', l.action || '',
        l.targetId || '', l.targetDesc || l.target || '', l.beforeJson || '{}', l.afterJson || '{}',
        l.ip || '', l.location || '', l.alert ? 1 : 0, l.createTime || l.timeText || '', l.time || Date.now()];
    });
    if (auditRows.length) {
      await conn.query('INSERT IGNORE INTO `operation_logs` (`id`,`admin_id`,`admin_name`,`module`,`action`,' +
        '`target_id`,`target_desc`,`before_json`,`after_json`,`ip`,`location`,`alert`,`create_time`,`ts`) VALUES ?', [auditRows]);
    }
    const matRows = (data.materialLogs || []).map(function (l) {
      return [l.id || l.logId, l.farmerId, l.farmerName || '', l.adminId || 0, l.adminName || '',
        l.materialType || '', l.materialName || '', l.action || 'view', l.purpose || '',
        l.ip || '', l.location || '', l.createTime || l.timeText || '', l.time || Date.now()];
    });
    if (matRows.length) {
      await conn.query('INSERT IGNORE INTO `material_logs` (`id`,`farmer_id`,`farmer_name`,`admin_id`,`admin_name`,' +
        '`material_type`,`material_name`,`action`,`purpose`,`ip`,`location`,`create_time`,`ts`) VALUES ?', [matRows]);
    }
    await conn.commit();
    invalidateSnapshotCache();
    return data;
  } catch (e) {
    try { await conn.rollback(); } catch (e2) {}
    throw e;
  } finally {
    try { await conn.query('SET FOREIGN_KEY_CHECKS=1'); } catch (e3) {}
    conn.release();
  }
}

/** 重新灌种子数据 */
function reset() {
  return importSnapshot(buildSeed());
}

async function close() {
  invalidateSnapshotCache();
  if (pool) {
    await pool.end();
    pool = null;
  }
}

function describe() {
  return {
    driver: 'mysql',
    target: config.mysql.user + '@' + config.mysql.host + ':' + config.mysql.port + '/' + config.mysql.database,
    mode: '直连查库（请求级快照 + 脏数据回写，无长期内存镜像）',
  };
}

function cacheStats() {
  return {
    enabled: SNAPSHOT_CACHE_MS > 0,
    ttlMs: SNAPSHOT_CACHE_MS,
    ageMs: snapshotCacheAt ? Date.now() - snapshotCacheAt : null,
    loading: !!snapshotLoading,
    // 快照体量：rows/tables 是当前快照实际载入量，buildMs/cloneMs 是最近一次的耗时。
    // 三者一起看才能区分「查库慢」和「深拷贝慢」——后者加索引是无效的。
    snapshot: {
      rows: snapshotMetrics.rows,
      tables: snapshotMetrics.tables,
      peakRows: snapshotMetrics.peakRows,
      buildMs: snapshotMetrics.buildMs,
      cloneMs: snapshotMetrics.cloneMs,
      builds: snapshotMetrics.builds,
      clones: snapshotMetrics.clones,
      at: snapshotMetrics.at || null,
      maxRows: SNAPSHOT_MAX_ROWS || null,
    },
  };
}

/** 轻量计数（健康检查用，不建快照） */
async function counts() {
  const rows = await query(
    'SELECT (SELECT COUNT(*) FROM `goods`) AS goods, (SELECT COUNT(*) FROM `orders`) AS orders, ' +
    '(SELECT COUNT(*) FROM `farmers`) AS farmers'
  );
  const r = rows[0] || {};
  return { goods: Number(r.goods || 0), orders: Number(r.orders || 0), farmers: Number(r.farmers || 0) };
}

// ------------------------------------------------------------------ 账号安全（直写库，失败请求也要生效）

/** 记录一次登录失败；达到阈值则锁定 */
async function recordLoginFailure(account, maxFails, lockMs) {
  await query(
    'UPDATE `admin_users` SET `locked_until` = IF(`fail_count` + 1 >= ?, ?, 0), `fail_count` = `fail_count` + 1 WHERE `account` = ?',
    [maxFails, Date.now() + lockMs, account]
  );
  const rows = await query('SELECT `fail_count`, `locked_until` FROM `admin_users` WHERE `account` = ?', [account]);
  invalidateSnapshotCache();
  return rows[0] || { fail_count: 0, locked_until: 0 };
}

async function clearLoginFailure(adminId) {
  await query('UPDATE `admin_users` SET `fail_count` = 0, `locked_until` = 0 WHERE `admin_id` = ?', [adminId]);
  invalidateSnapshotCache();
}

async function setAdminPassword(adminId, passwordHash) {
  await query('UPDATE `admin_users` SET `password` = ?, `password_updated_at` = ?, `token_version` = `token_version` + 1 WHERE `admin_id` = ?',
    [passwordHash, require('../util').formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'), adminId]);
  invalidateSnapshotCache();
}

/**
 * 库存占用 / 释放：**数据库层原子操作**
 *
 * 去掉进程内镜像后，同一 SKU 的并发下单不能在内存里串行化，
 * 因此库存改为条件更新（stock >= qty 才扣减），由数据库保证不超卖。
 * 调用后不再走快照写回，避免用陈旧数据覆盖库存。
 */
async function claimStock(items) {
  // 同一批 SKU 按 id 排序，保证并发事务加锁顺序一致（避免交叉等待死锁）
  const sorted = items.slice().sort(function (a, b) { return String(a.skuId).localeCompare(String(b.skuId)); });
  return withRetry(async function () {
    const conn = await getPool().getConnection();
    try {
      await conn.beginTransaction();
      for (let i = 0; i < sorted.length; i++) {
        const it = sorted[i];
        const [r] = await conn.query(
          'UPDATE `skus` SET `stock` = `stock` - ? WHERE `sku_id` = ? AND `stock` >= ?',
          [it.qty, it.skuId, it.qty]
        );
        if (!r.affectedRows) {
          const err = new Error('「' + (it.goodsName || '商品') + '」库存不足');
          err.code = 40005;
          err.biz = true;
          throw err;
        }
      }
      for (let i = 0; i < sorted.length; i++) {
        const it = sorted[i];
        await conn.query('UPDATE `goods` SET `stock` = GREATEST(0, `stock` - ?) WHERE `goods_id` = ?', [it.qty, it.goodsId]);
      }
      await conn.commit();
      invalidateSnapshotCache();
    } catch (e) {
      try { await conn.rollback(); } catch (e2) {}
      throw e;
    } finally {
      conn.release();
    }
  });
}

/**
 * 归还库存（取消 / 超时 / 退款）。
 *
 * meta = { orderNo, reason } 时启用「流水幂等仲裁」：在同一事务里先
 * INSERT IGNORE 一行 stock_rollback_log，只有真正插进去（affectedRows=1）
 * 才执行加库存；唯一键 uk_order_goods 冲突说明这单这原因已经回滚过，直接跳过。
 *
 * 为什么必须这么做：stockRollback.plan() 写的是**请求级快照**里的流水，靠 commit
 * 才落库；而本方法直接改数据库、是独立事务。并发下（用户取消 vs 超时扫描、
 * 两运营同时审核）两个请求各自都看不到对方的流水，会双双 plan 出 todo 并各加
 * 一次库存 —— 即使 commit 的乐观锁 CAS 挡掉了后提交者，库存也已经被加了两次，
 * 而流水只有一行 → 账实不符、超卖。把仲裁下沉到数据库唯一键才能根治。
 *
 * 不带 meta 时保持旧行为（无条件加），供不需要幂等证据的调用点使用。
 */
async function releaseStock(items, meta) {
  const sorted = items.slice().sort(function (a, b) { return String(a.skuId).localeCompare(String(b.skuId)); });
  return withRetry(async function () {
    const conn = await getPool().getConnection();
    try {
      await conn.beginTransaction();
      for (let i = 0; i < sorted.length; i++) {
        const it = sorted[i];
        if (meta && meta.orderNo) {
          const [ins] = await conn.query(
            'INSERT IGNORE INTO `stock_rollback_log` ' +
            '(`order_no`,`goods_id`,`sku_id`,`qty`,`reason`,`created_at`) VALUES (?,?,?,?,?,NOW())',
            [String(meta.orderNo), Number(it.goodsId || 0), Number(it.skuId || 0),
              Number(it.qty || 0), String(meta.reason || 'cancel')]
          );
          if (!ins || !ins.affectedRows) continue; // 已回滚过：幂等跳过，绝不加第二次
        }
        await conn.query('UPDATE `skus` SET `stock` = `stock` + ? WHERE `sku_id` = ?', [it.qty, it.skuId]);
        await conn.query('UPDATE `goods` SET `stock` = `stock` + ? WHERE `goods_id` = ?', [it.qty, it.goodsId]);
      }
      await conn.commit();
      invalidateSnapshotCache();
    } catch (e) {
      try { await conn.rollback(); } catch (e2) {}
      throw e;
    } finally {
      conn.release();
    }
  });
}

module.exports = {
  init, load, readScope, runInScope, reset, describe, close, cacheStats,
  query, queryPage, listOperationLogs, listMaterialLogs, listNotifyEvents, listOrderStatusLogs, ledgerMetrics, countMerchantViewsToday,
  listUserTrackEvents,
  getPool, SPECS, SINGLE_SPECS,
  counts, importSnapshot, claimStock, releaseStock,
  recordLoginFailure, clearLoginFailure, setAdminPassword,
};
