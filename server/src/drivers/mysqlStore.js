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
const { trackSnapshot, wrapSnapshot, COLLECTION_PK } = require('../track');
const { buildSeed } = require('../seed');
const BIZ = config.BIZ;
const { relinkSkus } = require('../hydrate');

let mysql = null;
let pool = null;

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
  return !!e && (e.code === 'ER_LOCK_DEADLOCK' || e.code === 'ER_LOCK_WAIT_TIMEOUT' ||
    /Deadlock|Lock wait timeout/i.test(e.message || ''));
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
      return { category_key: c.categoryKey, name: c.name, hero_image: c.heroImage || '', sort: c.sort || 0 };
    },
    from: function (r) {
      return { categoryKey: r.category_key, name: r.name, heroImage: r.hero_image, sort: r.sort };
    },
  },
  {
    collection: 'farmers', table: 'farmers', pk: 'farmer_id',
    to: function (f) {
      return {
        farmer_id: f.farmerId, name: f.name, region: f.region || '', village: f.village || '',
        region_full: f.regionFull || '', disability_type: f.disabilityType || '',
        business_type: f.businessType || '', cert_status: f.certStatus || 0,
        income_total: f.incomeTotal || 0, phone: f.phone || '',
        id_card_no: f.idCardNo || '', disability_card_no: f.disabilityCardNo || '', story: f.story || '',
        // 故事流视频通道：三列都必须在这里落地，否则 MySQL 下视频地址会被静默丢弃
        video_url: f.videoUrl || '', video_poster: f.videoPoster || '',
        video_duration_sec: Number(f.videoDurationSec) || 0,
      };
    },
    from: function (r) {
      return {
        farmerId: r.farmer_id, name: r.name, region: r.region, village: r.village,
        regionFull: r.region_full, disabilityType: r.disability_type, businessType: r.business_type,
        certStatus: r.cert_status, incomeTotal: Number(r.income_total),
        phone: r.phone, idCardNo: r.id_card_no, disabilityCardNo: r.disability_card_no, story: r.story,
        videoUrl: r.video_url || '', videoPoster: r.video_poster || '',
        videoDurationSec: Number(r.video_duration_sec || 0),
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
        sold_count: g.soldCount || 0, stock: g.stock || 0, weight_g: g.weightG || 0, status: g.status,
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
        soldCount: r.sold_count, soldText: '月销' + r.sold_count, stock: r.stock, weightG: Number(r.weight_g || 0), status: r.status,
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
        // 跨端一致性（2026-11-03）：乐观锁 / 退款前状态快照 / 金额构成固化
        // 抵扣额不落库时，DB 里 pay_amount 与 total+运费 对不上，对账必然断裂。
        // 恒等式（R6）：pay_amount = total_amount + delivery_fee - discount_fen - deduct_fen
        //   discount_fen 平台优惠（券/活动，本期恒 0）
        //   deduct_fen   自购抵扣（佣金池抵扣，只抵货款不抵运费）
        version: Number(o.version || 0),
        status_before_refund: o.statusBeforeRefund === undefined ? -1 : Number(o.statusBeforeRefund),
        discount_fen: Number(o.discountFen || 0),
        deduct_fen: Number(o.deductFen || 0),
      };
    },
    from: function (r) {
      return {
        orderNo: r.order_no, userId: r.user_id, status: r.status, createTime: Number(r.create_time),
        payTime: r.pay_time === null ? null : Number(r.pay_time),
        shipTime: r.ship_time === null ? null : Number(r.ship_time),
        receiveTime: r.receive_time === null ? null : Number(r.receive_time),
        finishTime: r.finish_time === null ? null : Number(r.finish_time),
        cancelTime: r.cancel_time === null ? null : Number(r.cancel_time),
        totalAmount: Number(r.total_amount), freightAmount: Number(r.freight_amount),
        payAmount: Number(r.pay_amount), remark: r.remark, receiverName: r.receiver_name,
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
        // 跨端一致性（2026-11-03）
        version: Number(r.version || 0),
        statusBeforeRefund: r.status_before_refund === undefined || r.status_before_refund === null
          ? -1 : Number(r.status_before_refund),
        discountFen: Number(r.discount_fen || 0),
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
    collection: 'messages', table: 'messages', pk: 'msg_id',
    to: function (m) {
      return {
        msg_id: m.msgId, user_id: m.userId, type: m.type, title: m.title,
        content: m.content, time: m.time, read_flag: m.read ? 1 : 0,
      };
    },
    from: function (r) {
      return {
        msgId: r.msg_id, userId: r.user_id, type: r.type, title: r.title,
        content: r.content, time: r.time, read: !!r.read_flag,
      };
    },
  },
  {
    collection: 'adminMessages', table: 'admin_messages', pk: 'id',
    to: function (m) {
      return {
        id: m.id, type: m.type, title: m.title, content: m.content, link: m.link || '',
        read_flag: m.readFlag ? 1 : 0, create_time: m.createTime || '',
      };
    },
    from: function (r) {
      return {
        id: r.id, type: r.type, title: r.title, content: r.content, link: r.link,
        readFlag: !!r.read_flag, createTime: r.create_time,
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
        income_fen: r0.incomeFen, settle_status: r0.settleStatus, settle_date: r0.settleDate || '',
      };
    },
    from: function (r) {
      return {
        incomeId: r.income_id, farmerId: r.farmer_id, orderNo: r.order_no, date: r.date,
        goodsName: r.goods_name, spec: r.spec, qty: r.qty, amountFen: Number(r.amount_fen),
        incomeFen: Number(r.income_fen), settleStatus: r.settle_status, settleDate: r.settle_date,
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
        // 商家账号首设密码用的一次性激活码（见 merchantAccount.js）
        activate_code: a.activateCode || '', activate_expire_at: a.activateExpireAt || 0,
      };
    },
    from: function (r) {
      return {
        adminId: r.admin_id, account: r.account, password: r.password, name: r.name,
        orgName: r.org_name, shopId: Number(r.shop_id || 0), farmerId: Number(r.farmer_id || 0),
        status: r.status, mfaEnabled: !!r.mfa_enabled,
        lastLoginTime: r.last_login_time, roleCodes: [],
        mfaSecret: r.mfa_secret || '', failCount: r.fail_count || 0,
        lockedUntil: Number(r.locked_until || 0), passwordUpdatedAt: r.password_updated_at || '',
        activateCode: r.activate_code || '', activateExpireAt: Number(r.activate_expire_at || 0),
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
        logo: s.logo || '', cover: JSON.stringify(s.cover || []), intro: s.intro || '', phone: s.phone || '',
        province: s.province || '', city: s.city || '', district: s.district || '', address: s.address || '',
        lng: s.lng || 0, lat: s.lat || 0, geo_hash: s.geoHash || '',
        delivery_enabled: s.deliveryEnabled === false ? 0 : 1,
        delivery_fee_fen: s.deliveryFeeFen || BIZ.fulfill.deliveryFeeFen,
        free_delivery_fen: s.freeDeliveryFen || BIZ.fulfill.freeDeliveryFen,
        min_order_fen: s.minOrderFen || BIZ.fulfill.minOrderFen,
        freight_template_id: s.freightTemplateId || 0,
        business_hours: s.businessHours || '08:00-21:00',
        avg_prepare_min: s.avgPrepareMin || BIZ.fulfill.avgPrepareMin,
        agent_id: s.agentId || 0,
        // 门店平台费率只作历史字段保留（不参与分账）；不再兜 BIZ.platform.rate 硬编码
        platform_rate: s.platformRate !== undefined ? s.platformRate : 0,
        settle_cycle: s.settleCycle || 'T+1',
        status: s.status === undefined ? 1 : s.status,
        score: s.score || 5.00, sold_count: s.soldCount || 0,
        create_time: s.createTime || '',
      };
    },
    from: function (r) {
      return {
        shopId: r.shop_id,
        farmerId: r.farmer_id === null || r.farmer_id === undefined ? null : Number(r.farmer_id),
        name: r.name, ownerUserId: r.owner_user_id, shopType: r.shop_type,
        ownerAdminId: Number(r.owner_admin_id || 0),
        logo: r.logo, cover: parseJson(r.cover, []), intro: r.intro, phone: r.phone,
        province: r.province, city: r.city, district: r.district, address: r.address,
        lng: Number(r.lng), lat: Number(r.lat), geoHash: r.geo_hash,
        deliveryEnabled: !!r.delivery_enabled,
        deliveryFeeFen: Number(r.delivery_fee_fen),
        freeDeliveryFen: Number(r.free_delivery_fen), minOrderFen: Number(r.min_order_fen),
        freightTemplateId: Number(r.freight_template_id || 0),
        businessHours: r.business_hours, avgPrepareMin: r.avg_prepare_min,
        agentId: r.agent_id,
        platformRate: Number(r.platform_rate),
        settleCycle: r.settle_cycle,
        status: r.status, score: Number(r.score), soldCount: r.sold_count,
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
        weight_billing: t.weightBilling ? 1 : 0,
        first_weight_g: t.firstWeightG || 1000,
        extra_weight_fee_fen: t.extraWeightFeeFen || 0,
        remote_provinces: (t.remoteProvinces || []).join(','),
        remote_surcharge_fen: t.remoteSurchargeFen || 0,
        enabled: t.enabled === false ? 0 : 1,
        create_time: t.createTime || '', update_time: t.updateTime || '',
      };
    },
    from: function (r) {
      return {
        id: Number(r.id), name: r.name,
        baseFeeFen: Number(r.base_fee_fen), freeThresholdFen: Number(r.free_threshold_fen),
        minOrderFen: Number(r.min_order_fen),
        weightBilling: !!r.weight_billing,
        firstWeightG: Number(r.first_weight_g || 1000),
        extraWeightFeeFen: Number(r.extra_weight_fee_fen || 0),
        remoteProvinces: String(r.remote_provinces || '').split(',').filter(Boolean),
        remoteSurchargeFen: Number(r.remote_surcharge_fen),
        enabled: !!r.enabled,
        createTime: r.create_time, updateTime: r.update_time,
      };
    },
  },
  {
    collection: 'agents', table: 'agents', pk: 'agent_id',
    to: function (a) {
      return {
        agent_id: a.agentId, user_id: a.userId || 0, name: a.name || '', contact: a.contact || '',
        phone: a.phone || '',         agent_level: a.agentLevel || 2,
        region_code: a.regionCode || '', region_name: a.regionName || '',
        referral_code: a.referralCode || '',
        boundary: JSON.stringify(a.boundary || null), parent_agent_id: a.parentAgentId || 0,
        commission_rate: a.commissionRate !== undefined ? a.commissionRate : BIZ.agent.commissionRate,
        entry_bonus_fen: a.entryBonusFen || 0, fulfill_bonus_fen: a.fulfillBonusFen || 0,
        referral_bonus_fen: a.referralBonusFen || 0,
        deposit_fen: a.depositFen || 0, settle_cycle: a.settleCycle || BIZ.agent.settleCycle,
        status: a.status === undefined ? 0 : a.status, create_time: a.createTime || '',
      };
    },
    from: function (r) {
      return {
        agentId: r.agent_id, userId: r.user_id, name: r.name, contact: r.contact, phone: r.phone,
        agentLevel: r.agent_level, regionCode: r.region_code, regionName: r.region_name,
        referralCode: r.referral_code || '',
        boundary: parseJson(r.boundary, null), parentAgentId: r.parent_agent_id,
        commissionRate: Number(r.commission_rate),
        entryBonusFen: Number(r.entry_bonus_fen), fulfillBonusFen: Number(r.fulfill_bonus_fen),
        referralBonusFen: Number(r.referral_bonus_fen),
        depositFen: Number(r.deposit_fen), settleCycle: r.settle_cycle,
        status: r.status, createTime: r.create_time,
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
        agent_id: c.agentId || 0, shop_id: c.shopId || 0,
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
        agentId: r.agent_id, shopId: r.shop_id,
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
        settlement_no: m.settlementNo, shop_id: m.shopId, shop_name: m.shopName || '',
        period_start: m.periodStart || '', period_end: m.periodEnd || '',
        order_count: m.orderCount || 0, gmv_fen: m.gmvFen || 0,
        platform_fee_fen: m.platformFeeFen || 0, dist_fee_fen: m.distFeeFen || 0,
        agent_fee_fen: m.agentFeeFen || 0, deduct_debt_fen: m.deductDebtFen || 0,
        actual_fen: m.actualFen || 0, pay_channel: m.payChannel || 'pending',
        status: m.status === undefined ? 0 : m.status,
        voucher_url: m.voucherUrl || '', remark: m.remark || '',
        operator_id: m.operatorId || null, settle_time: m.settleTime || '',
        create_time: m.createTime || '',
      };
    },
    from: function (r) {
      return {
        settlementNo: r.settlement_no, shopId: r.shop_id, shopName: r.shop_name,
        periodStart: r.period_start, periodEnd: r.period_end,
        orderCount: r.order_count, gmvFen: Number(r.gmv_fen),
        platformFeeFen: Number(r.platform_fee_fen), distFeeFen: Number(r.dist_fee_fen),
        agentFeeFen: Number(r.agent_fee_fen), deductDebtFen: Number(r.deduct_debt_fen),
        actualFen: Number(r.actual_fen), payChannel: r.pay_channel,
        status: r.status, voucherUrl: r.voucher_url, remark: r.remark,
        operatorId: r.operator_id, settleTime: r.settle_time, createTime: r.create_time,
      };
    },
  },
  {
    collection: 'platformLedger', table: 'platform_ledger', pk: 'id',
    to: function (p) {
      return {
        id: p.id,
        biz_type: p.bizType || 'order_in', order_no: p.orderNo || '',
        shop_id: p.shopId || 0, agent_id: p.agentId || 0, user_id: p.userId || 0,
        direction: p.direction || 1, amount_fen: p.amountFen || 0,
        balance_fen: p.balanceFen || 0,
        // 冲正链：运营端靠 reverse_of 判断「这笔已经冲过了」，漏映射会让重复冲正防护失效
        reverse_of: p.reverseOf || 0,
        pay_channel: p.payChannel || 'pending',
        remark: p.remark || '',
        create_time: p.createTime || '',
      };
    },
    from: function (r) {
      return {
        id: r.id, bizType: r.biz_type, orderNo: r.order_no,
        shopId: r.shop_id, agentId: r.agent_id, userId: r.user_id,
        direction: r.direction, amountFen: Number(r.amount_fen),
        balanceFen: Number(r.balance_fen),
        reverseOf: Number(r.reverse_of || 0),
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
        subsidy_fen: s.subsidyFen || 0,
        self_buy: s.selfBuy ? 1 : 0,
        settle_days: nullOr(s.settleDays),
        love_rate: nullOr(s.loveRate),
        status: s.status === undefined ? 0 : s.status,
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
      return {
        orderNo: r.order_no, userId: r.user_id, shopId: r.shop_id,
        amountFen: Number(r.amount_fen), freightFen: Number(r.freight_fen),
        amountMismatchFen: Number(r.amount_mismatch_fen),
        supplierFen: nullOr(r.supplier_fen),
        platformFen: nullOr(r.platform_fen),
        promoterFen: nullOr(r.promoter_fen),
        poolFen: nullOr(r.pool_fen),
        subsidyFen: Number(r.subsidy_fen),
        selfBuy: !!r.self_buy,
        settleDays: nullOr(r.settle_days),
        loveRate: nullOr(r.love_rate),
        status: r.status,
        holdReason: r.hold_reason || '',
        settleTime: r.settle_time || '',
        recalcAt: r.recalc_at || '',
        chain: parseJson(r.chain_json, []),
        lines: parseJson(r.lines_json, []),
        createTime: r.create_time, updateTime: r.update_time,
      };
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
      };
    },
    from: function (r) {
      return {
        userId: Number(r.user_id), openid: r.openid, nickname: r.nickname, avatar: r.avatar,
        roleTag: r.role_tag, couponCount: Number(r.coupon_count), isLogin: !!r.is_login,
        loveOrderCountBase: Number(r.love_order_count_base), lovePointBase: Number(r.love_point_base),
        inviteCode: r.invite_code || '', inviterUserId: Number(r.inviter_user_id) || 0,
        inviterBindTime: Number(r.inviter_bind_time) || 0,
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
        create_time: a.createTime || '', update_time: a.updateTime || '',
      };
    },
    from: function (r) {
      return {
        userId: Number(r.user_id), balance: Number(r.balance),
        totalIn: Number(r.total_in), totalOut: Number(r.total_out),
        createTime: r.create_time, updateTime: r.update_time,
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
          amount_fen: x.amountFen || 0, status: x.status === undefined ? 2 : Number(x.status),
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
          love_amount: x.loveAmount || 0, amount_fen: x.amountFen || 0,
          platform_fen: x.platformFen || 0, merchant_fen: x.merchantFen || 0,
          love_rate: x.loveRate || 0, target_farmer_id: x.targetFarmerId || 0,
          create_time: x.createTime || '',
        };
      },
      from: function (r) {
        return {
          id: Number(r.id), donationNo: r.donation_no, userId: Number(r.user_id),
          loveAmount: Number(r.love_amount), amountFen: Number(r.amount_fen),
          platformFen: Number(r.platform_fen), merchantFen: Number(r.merchant_fen),
          loveRate: Number(r.love_rate), targetFarmerId: Number(r.target_farmer_id),
          createTime: r.create_time,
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
        };
      },
      from: function (r) {
        return {
          id: Number(r.id), userId: Number(r.user_id), amount: Number(r.amount),
          hours: Number(r.hours), status: Number(r.status), code: r.code,
          reviewNote: r.review_note, reviewTime: r.review_time,
          reviewAdminId: Number(r.review_admin_id), reviewAdminName: r.review_admin_name,
          createTime: r.create_time,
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
          title: x.title || '', issue_time: x.issueTime || '', status: x.status || 1,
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
        remark: x.remark || '',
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
        remark: r.remark || '',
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
        amount: t.amount || 0, balance_after: t.balanceAfter || 0,
        base_fen: t.baseFen || 0, love_rate: t.loveRate || 0,
        ref_no: t.refNo || '', remark: t.remark || '',
        create_time: t.createTime || '',
      };
    },
    from: function (r) {
      return {
        id: Number(r.id), userId: Number(r.user_id),
        type: r.type, typeText: r.type_text,
        direction: Number(r.direction), directionText: r.direction_text,
        amount: Number(r.amount), balanceAfter: Number(r.balance_after),
        baseFen: Number(r.base_fen), loveRate: Number(r.love_rate),
        refNo: r.ref_no, remark: r.remark, createTime: r.create_time,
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
];

const BY_COLLECTION = {};
SPECS.forEach(function (s) { BY_COLLECTION[s.collection] = s; });

// 单实体（非集合）映射
// user 已随多用户改造（A3，2026-10-28）移入 SPECS（collection: 'users'）
const SINGLE_SPECS = {
  farmerSelf: {
    table: 'farmer_profiles', pk: 'user_id',
    to: function (f) {
      return {
        user_id: f.userId || 1, farmer_id: f.farmerId, name: f.name || '',
        contact_name: f.contactName || '', phone: f.phone || '', region: JSON.stringify(f.region || []),
        region_text: f.regionText || '', disability_type: f.disabilityType || '',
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
        disabilityType: r.disability_type, manageType: r.manage_type, certStatus: r.cert_status,
        submitTime: Number(r.submit_time), certTime: Number(r.cert_time),
        rejectReason: r.reject_reason, materialDeleted: !!r.material_deleted,
        materials: parseJson(r.materials, []),
      };
    },
  },
};

// ------------------------------------------------------------------ 读作用域

async function readScope() {
  const seed = buildSeed();
  const d = Object.assign({}, seed);
  const conn = await getPool().getConnection();
  try {
    for (let i = 0; i < SPECS.length; i++) {
      const spec = SPECS[i];
      const [rows] = await conn.query('SELECT * FROM `' + spec.table + '`');
      d[spec.collection] = rows.map(spec.from);
    }

    // users 集合由上方 SPECS 循环读入（多用户改造 A3，原 LIMIT 1 单实体读法已退役）
    d.users = d.users && d.users.length ? d.users : seed.users;
    const [profileRows] = await conn.query('SELECT * FROM `farmer_profiles` LIMIT 1');
    d.farmerSelf = profileRows.length ? SINGLE_SPECS.farmerSelf.from(profileRows[0]) : seed.farmerSelf;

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
        farmerIncome: Number(r.farmer_income),
      });
    });
    d.orders.forEach(function (o) { o.items = itemsByOrder[o.orderNo] || []; });

    // 序号与幂等键
    const [seqRows] = await conn.query('SELECT * FROM `sequences`');
    d.seq = Object.assign({}, seed.seq);
    seqRows.forEach(function (r) { d.seq[r.name] = r.value; });
    const [idemRows] = await conn.query('SELECT * FROM `idempotents`');
    d.idempotents = {};
    idemRows.forEach(function (r) { d.idempotents[r.idempotent_key] = r.order_no; });

    // 审计类表不进快照（数据量会持续增长，读接口直接查库分页）
    d.auditLogs = [];
    d.materialLogs = [];
    d.trackEvents = [];

    const tracker = trackSnapshot(d);
    // 根对象也包一层：拦截 `d.addresses = d.addresses.filter(...)` 这类整体替换，
    // 否则 MySQL 驱动「只写脏实体」会漏掉删除（删地址/删购物车条目不落库）
    const root = wrapSnapshot(d, tracker);
    return { data: root, tracker: tracker, commit: function () { return commitScope(d, tracker); } };
  } finally {
    conn.release();
  }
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

async function commitScope(d, tracker) {
  // 只读请求直接返回：不开启事务，避免与定时任务/其它实例无谓争锁
  const hasChanges = Object.keys(COLLECTION_PK).some(function (c) {
    return tracker.dirty(c).length || tracker.deleted(c).length;
  }) || tracker.dirty('user').length || tracker.dirty('farmerSelf').length ||
    tracker.dirty('seq').length || tracker.dirty('idempotents').length ||
    (d.auditLogs && d.auditLogs.length) || (d.materialLogs && d.materialLogs.length);
  if (!hasChanges) return;

  return withRetry(function () { return commitOnce(d, tracker); });
}

async function commitOnce(d, tracker) {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();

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
      for (let k = 0; k < dirty.length; k++) {
        const entity = byPk[dirty[k]];
        if (!entity) continue; // 已删除的实体不再写入
        await writeEntity(conn, spec, entity);
      }
    }

    // 3) 单实体（农户档案；用户已随多用户改造 A3 移入 SPECS 集合保存）
    const profileDirty = tracker.dirty('farmerSelf');
    if (profileDirty.length) await writeEntity(conn, SINGLE_SPECS.farmerSelf, d.farmerSelf);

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
    tracker.reset();
  } catch (e) {
    try {
      await conn.rollback();
    } catch (e2) {}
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
    conn.release();
  }
}

// ------------------------------------------------------------------ 直查接口（不走快照）

async function query(sql, params) {
  const [rows] = await getPool().query(sql, params || []);
  return rows;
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

/** 操作日志分页查询（审计表数据量大，直接用 SQL 分页，不进请求快照） */
async function listOperationLogs(q) {
  const where = [];
  const params = [];
  if (q.module && q.module !== 'all') {
    where.push('`module` = ?');
    params.push(q.module);
  }
  if (q.keyword) {
    where.push('(`admin_name` LIKE ? OR `target_desc` LIKE ? OR `action` LIKE ?)');
    const kw = '%' + q.keyword + '%';
    params.push(kw, kw, kw);
  }
  if (q.timeRange && q.timeRange !== 'all') {
    const days = q.timeRange === 'today' ? 1 : q.timeRange === '7d' ? 7 : q.timeRange === '30d' ? 30 : 0;
    if (days) {
      where.push('`ts` >= ?');
      params.push(Date.now() - days * 86400000);
    } else if (q.timeRange === 'month') {
      const d = new Date();
      where.push('`create_time` >= ?');
      params.push(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-01');
    }
  }
  const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const page = await queryPage(
    'SELECT * FROM `operation_logs`' + clause + ' ORDER BY `id` DESC',
    'SELECT COUNT(*) AS n FROM `operation_logs`' + clause,
    params, q.pageNum, q.pageSize
  );
  page.list = page.list.map(function (r) {
    return {
      id: r.id, logId: r.id, adminId: r.admin_id, adminName: r.admin_name, module: r.module,
      action: r.action, targetId: r.target_id, targetDesc: r.target_desc,
      beforeJson: r.before_json, afterJson: r.after_json, ip: r.ip, location: r.location,
      alert: !!r.alert, createTime: r.create_time, time: Number(r.ts), timeText: r.create_time,
      target: r.target_desc, detail: r.action,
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
  await ensureColumns();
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
  return true;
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
    // 多用户改造（A3，2026-10-28）：inviterBindTime 一直在 JSON 里有、表里没有（静默丢字段）
    table: 'mp_users',
    columns: [
      { name: 'inviter_bind_time', ddl: 'ADD COLUMN `inviter_bind_time` BIGINT NOT NULL DEFAULT 0' },
    ],
  },
  {
    table: 'admin_users',
    columns: [
      { name: 'mfa_secret', ddl: "ADD COLUMN `mfa_secret` VARCHAR(64) NOT NULL DEFAULT ''" },
      { name: 'fail_count', ddl: 'ADD COLUMN `fail_count` INT NOT NULL DEFAULT 0' },
      { name: 'locked_until', ddl: 'ADD COLUMN `locked_until` BIGINT NOT NULL DEFAULT 0' },
      { name: 'password_updated_at', ddl: "ADD COLUMN `password_updated_at` VARCHAR(32) NOT NULL DEFAULT ''" },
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
    // 门店的商家后台归属人。此前只有 JSON 快照里有 ownerAdminId，表里没这列，
    // MySQL 驱动按脏实体写回时直接丢弃 → 「运营开通了账号，刷新又没了」。
    table: 'shops',
    columns: [
      { name: 'owner_admin_id', ddl: 'ADD COLUMN `owner_admin_id` INT NOT NULL DEFAULT 0' },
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
    // 代理邀请码：运营端列表要展示、新建时要查重，MySQL 下丢字段会让查重形同虚设
    table: 'agents',
    columns: [
      { name: 'referral_code', ddl: "ADD COLUMN `referral_code` VARCHAR(32) NOT NULL DEFAULT ''" },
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
];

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

function load() {
  const data = scope.current();
  if (!data) {
    throw new Error('不在数据作用域内：请通过 store.readScope() 获取快照后再访问（HTTP 请求由 app.js 自动建立作用域）');
  }
  return data;
}

/** 在一个作用域里执行 fn，并自动提交（成功）/ 回滚（异常） */
async function runInScope(fn) {
  const sc = await readScope();
  try {
    const result = await scope.run(sc.data, function () { return fn(sc.data); });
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
  return rows[0] || { fail_count: 0, locked_until: 0 };
}

async function clearLoginFailure(adminId) {
  await query('UPDATE `admin_users` SET `fail_count` = 0, `locked_until` = 0 WHERE `admin_id` = ?', [adminId]);
}

async function setAdminPassword(adminId, passwordHash) {
  await query('UPDATE `admin_users` SET `password` = ?, `password_updated_at` = ? WHERE `admin_id` = ?',
    [passwordHash, require('../util').formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'), adminId]);
}

/** 取 TOTP 密钥，未绑定时用 generator 生成并入库 */
async function getOrCreateMfaSecret(adminId, generator) {
  const rows = await query('SELECT `mfa_secret` FROM `admin_users` WHERE `admin_id` = ?', [adminId]);
  if (rows.length && rows[0].mfa_secret) return rows[0].mfa_secret;
  const secret = generator();
  await query('UPDATE `admin_users` SET `mfa_secret` = ? WHERE `admin_id` = ?', [secret, adminId]);
  return secret;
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
    } catch (e) {
      try { await conn.rollback(); } catch (e2) {}
      throw e;
    } finally {
      conn.release();
    }
  });
}

module.exports = {
  init, load, readScope, runInScope, reset, describe, close,
  query, queryPage, listOperationLogs, listMaterialLogs, getPool, SPECS, SINGLE_SPECS,
  counts, importSnapshot, claimStock, releaseStock,
  recordLoginFailure, clearLoginFailure, setAdminPassword, getOrCreateMfaSecret,
};
