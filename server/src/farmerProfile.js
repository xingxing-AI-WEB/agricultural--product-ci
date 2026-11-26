/**
 * 农户入驻档案（多租户，2026-11-06）
 *
 * 背景：改造前小程序认证写的是单例 `d.farmerSelf`，MySQL 驱动只读
 * `farmer_profiles LIMIT 1`。第二个申请人会覆盖第一个；`farmers` 表也没有
 * `user_id` 映射，运营代建后商家输码认领在 MySQL 下会被静默丢弃。
 *
 * 本模块只做三件事，且都是纯数据操作（不碰 HTTP / 权限）：
 *   ① 按 userId 找/建 farmers 行；申请材料写 farmer_cert_records
 *   ② 认证通过后按 farmerId 懒建 shops（一家农户只能一家店）
 *   ③ 给审核/演示流程复用同一套“通过后删证件、留资质”的规则
 *
 * 为什么不用 farmerSelf：它是历史单例，保留只为兼容旧演示与旧接口；
 * 新申请一律落 farmers，这样运营端列表、商家账号、结算都能按 farmerId 串起来。
 */

const util = require('./util');
const farmerStore = require('./farmerStore');

function farmersOf(d) {
  if (!d.farmers) d.farmers = [];
  return d.farmers;
}

function certRowsOf(d) {
  if (!d.farmerMaterials) d.farmerMaterials = [];
  return d.farmerMaterials;
}

function findById(d, farmerId) {
  const id = Number(farmerId || 0);
  if (!id) return null;
  return farmersOf(d).filter(function (f) { return Number(f.farmerId) === id; })[0] || null;
}

function findByUserId(d, userId) {
  const uid = Number(userId || 0);
  if (!uid) return null;
  return farmersOf(d).find(function (f) { return Number(f.userId || 0) === uid; }) || null;
}

function nextFarmerId(d) {
  const max = farmersOf(d).reduce(function (m, f) { return Math.max(m, Number(f.farmerId) || 0); }, 0);
  if (!d.seq) d.seq = {};
  d.seq.farmer = Math.max(Number(d.seq.farmer || 0), max) + 1;
  return d.seq.farmer;
}

/**
 * 找/建某用户的农户档案；未申请时 certStatus = -1（未入驻）。
 *
 * 兼容历史单例：种子/旧演示里 `farmerSelf.userId` 指向演示用户，且
 * `farmerSelf.farmerId` 已有对应的 farmers 种子行（user_id 为空）。
 * 首次提交时把它认领过来，避免演示用户被新建一个空农户、丢掉历史订单/收益。
 * 只认领 `certStatus <= -1` 的历史态，已提交/已认证的数据不覆盖。
 */
function ensureForUser(d, userId) {
  const uid = Number(userId || 0);
  if (!uid) return null;
  let f = findByUserId(d, uid);
  if (f) return f;

  const self = d.farmerSelf;
  if (self && Number(self.userId) === uid && Number(self.certStatus) <= -1 && self.farmerId) {
    const legacy = findById(d, self.farmerId);
    if (legacy && !Number(legacy.userId || 0)) {
      legacy.userId = uid;
      return legacy;
    }
  }

  f = {
    farmerId: nextFarmerId(d),
    userId: uid,
    name: '',
    contactName: '',
    phone: '',
    region: '',
    regionJson: [],
    village: '',
    regionFull: '',
    disabilityType: '',
    disabilityLevel: 0,
    // 经营类型已删除：只保留空列兼容历史，不再写入语义值
    businessType: '',
    certStatus: -1,
    submitTime: 0,
    certTime: 0,
    rejectReason: '',
    materialDeleted: false,
    incomeTotal: 0,
    idCardNo: '',
    disabilityCardNo: '',
    story: '',
    videoUrl: '',
    videoPoster: '',
    videoDurationSec: 0,
    createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  };
  farmersOf(d).push(f);
  return f;
}

function ensureCertRow(d, farmerId) {
  const id = Number(farmerId || 0);
  let row = certRowsOf(d).filter(function (m) { return Number(m.farmerId) === id; })[0];
  if (!row) {
    row = {
      farmerId: id,
      certStatus: -1,
      submitTime: 0,
      auditTime: 0,
      auditReason: '',
      materialDeleted: false,
      materials: [],
    };
    certRowsOf(d).push(row);
  }
  return row;
}

/**
 * 提交/更新认证申请。
 * @returns {{farmer:object, certRow:object, created:boolean}}
 */
function applyCertification(d, userId, input) {
  const q = input || {};
  const f = ensureForUser(d, userId);
  if (!f) throw new Error('applyCertification: 缺少 userId');
  const created = !f.submitTime;
  const now = Date.now();
  const regionText = String(q.regionText || '').trim();
  const regionArr = Array.isArray(q.region) ? q.region.slice(0, 3) : [];

  f.name = String(q.name || '').trim();
  f.contactName = String(q.contactName || '').trim();
  f.phone = String(q.phone || '').trim();
  f.region = regionText;
  f.regionJson = regionArr;
  f.village = regionArr[2] || '';
  f.regionFull = regionText;
  f.disabilityType = String(q.disabilityType || '').trim();
  f.disabilityLevel = Number(q.disabilityLevel || 0) || 0;
  f.businessType = '';
  f.certStatus = 0;
  f.submitTime = now;
  f.certTime = 0;
  f.rejectReason = '';
  f.materialDeleted = false;

  const row = ensureCertRow(d, f.farmerId);
  row.certStatus = 0;
  row.submitTime = now;
  row.auditTime = 0;
  row.auditReason = '';
  row.materialDeleted = false;
  row.materials = (q.materials || []).map(function (m) {
    return {
      type: String(m.type || ''),
      name: String(m.name || ''),
      url: String(m.url || '').slice(0, 512),
      uploadTime: now,
    };
  });

  return { farmer: f, certRow: row, created: created };
}

/** 审核通过后保留的材料类型：证件类删除，资质/实拍长期存档 */
const KEEP_AFTER_APPROVE = ['farm_photo', 'food_license', 'village_proof', 'gov_recommend'];

/**
 * 审核通过后的材料处理：证件删除、资质保留。
 * 返回被删除的材料，调用方负责写 material_logs（合规留痕）。
 */
function pruneMaterialsAfterApprove(row) {
  const keep = function (m) { return KEEP_AFTER_APPROVE.indexOf(m.type) > -1; };
  const removed = (row.materials || []).filter(function (m) { return !keep(m); });
  row.materials = (row.materials || []).filter(keep);
  row.materialDeleted = true;
  return removed;
}

/** 该农户的门店（农户即商家，一家农户只能一家店） */
function shopOfFarmer(d, farmerId) {
  const id = Number(farmerId || 0);
  if (!id) return null;
  return (d.shops || []).filter(function (s) { return Number(s.farmerId) === id; })[0] || null;
}

function nextShopId(d) {
  const max = (d.shops || []).reduce(function (m, s) { return Math.max(m, Number(s.shopId) || 0); }, 0);
  if (!d.seq) d.seq = {};
  d.seq.shop = Math.max(Number(d.seq.shop || 0), max) + 1;
  return d.seq.shop;
}

/**
 * 认证通过后懒建门店（幂等）。
 *
 * 为什么要建店：结算快照要求 shopId 存在，没有门店时 settlementEngine 会把
 * 整单挂起「门店不存在」；C 端“附近”也读不到。门店坐标先留空（不参与附近），
 * 商家可在商家版补地址。
 */
/**
 * 纠正历史店名。
 *
 * 入驻表单第一个字段早期叫「农户 / 农场名称」，建店时被改写成「联系人姓名的小店」；
 * 它现在就是「店铺名称」（如「星云卖瓜」），旧规则却仍在取联系人，于是审核通过后
 * 店里挂的是「肖作龙的小店」。
 *
 * 只改同时满足两条的店：商家还没保存过店铺设置（setupTime=0）、现有名字正好是
 * 旧规则算出来的那个。商家自己改过的名字一律不动。
 */
function repairLegacyShopName(d, f, shop) {
  const want = String(f && f.name || '').trim().slice(0, 64);
  if (!want || !shop) return false;
  if (Number(shop.setupTime || 0) > 0) return false;
  const legacy = farmerStore.contactStoreName(f, f.farmerId);
  if (String(shop.name || '').trim() !== legacy || legacy === want) return false;
  const ts = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  shop.name = want;
  shop.updateTime = ts;
  (d.farmerStores || []).forEach(function (row) {
    if (Number(row.farmerId) !== Number(f.farmerId)) return;
    const cur = String(row.storeName || '').trim();
    if (cur && cur !== legacy) return;
    row.storeName = want;
    row.updateTime = ts;
  });
  return true;
}

function createShopForFarmer(d, farmer, now) {
  const f = farmer;
  if (!f || !f.farmerId) return null;
  const existed = shopOfFarmer(d, f.farmerId);
  if (existed) {
    repairLegacyShopName(d, f, existed);
    return existed;
  }

  const regionArr = Array.isArray(f.regionJson) ? f.regionJson : [];
  const text = String(f.regionFull || f.region || '').trim();
  const parts = regionArr.length ? regionArr : text.split(/\s+/).filter(Boolean);
  const ts = util.formatTime(Number(now || Date.now()), 'YYYY-MM-DD HH:mm:ss');
  const shop = {
    shopId: nextShopId(d),
    farmerId: Number(f.farmerId),
    // 店名 = 入驻时填的「店铺名称」；老数据没填才回落到「联系人的小店」
    name: farmerStore.defaultStoreName(f, f.farmerId),
    ownerUserId: Number(f.userId || 0),
    ownerAdminId: 0,
    shopType: 4, // 个体农户履约点（历史枚举兼容）
    logo: '',
    cover: [],
    intro: f.story ? String(f.story).slice(0, 120) : '',
    phone: f.phone || '',
    province: parts[0] || '',
    city: parts[1] || '',
    district: parts[2] || '',
    address: text,
    lng: 0,
    lat: 0,
    geoHash: '',
    deliveryEnabled: 1,
    deliveryFeeFen: 300,
    freeDeliveryFen: 4900,
    minOrderFen: 0,
    freightTemplateId: 0,
    // 商家第一次保存店铺设置的时间戳；0 = 还是系统默认值，没被确认过
    setupTime: 0,
    businessHours: '08:00-19:00',
    avgPrepareMin: 30,
    agentId: 0,
    platformRate: 0.06,
    settleCycle: 'T+1',
    /*
     * 2026-11-26（合规修复）：认证通过的助残农户卖自产农副产品，
     * 依《电子商务法》第十条免于市场主体登记 —— 主体类型直接定为
     * individual（个人自产自销），并绑定该农户（已认证）。
     *
     * 原来这里不写 entityType，导致店铺 entityType 为空：
     *   - shopLicense.auditEligibility 判「未登记主体类型」，无法通过核验
     *   - publicView 返回 disclosed=false，C 端店铺页公示区消失
     * 现在补齐 entityType + licenseVerifiedAt，让豁免户合法公示
     * 「依法无需办理市场主体登记」（shopLicense.publicView :550-565）。
     *
     * 注意：如果这位农户后来改卖加工食品/办了营业执照，运营在后台
     * 改主体类型即可（admin/shop.js 的 sanitize + verify-license），
     * 届时 licenseVerifiedAt 会被清零重新核验。
     */
    entityType: 'individual',
    licenseVerifiedAt: Number(f.certTime || now || Date.now()),
    // 认证已通过，门店不再二次审核；坐标缺失只影响“附近”，不影响全国快递
    status: 1,
    score: 5,
    soldCount: 0,
    createTime: ts,
  };
  if (!d.shops) d.shops = [];
  d.shops.push(shop);
  const store = farmerStore.createStoreForShop(d, f, shop, { now: now });
  // 发货地址是履约信息，不自动升级为面向消费者的自提点。
  farmerStore.createShipFromPointForShop(d, f, shop, { now: now });
  shop.storeId = store ? store.storeId : shop.shopId;
  return shop;
}

module.exports = {
  farmersOf,
  certRowsOf,
  findById,
  findByUserId,
  nextFarmerId,
  ensureForUser,
  ensureCertRow,
  applyCertification,
  pruneMaterialsAfterApprove,
  KEEP_AFTER_APPROVE,
  shopOfFarmer,
  createShopForFarmer,
};
