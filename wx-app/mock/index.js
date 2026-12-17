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
const DIST = require('./distribute');
const SET = require('./settlement');
const LOVE = require('./love');
const MEDAL = require('./medal');
const util = require('../utils/util');

/** v4：2026-11-06 首页切纯视频流，旧图片曝光卡缓存整体重建。 */
const DB_KEY = 'xz_mock_db_v4';
const DB_KEY_LEGACY = 'xz_mock_db_v1';
const DB_KEY_V2 = 'xz_mock_db_v2';
const DB_KEY_V3 = 'xz_mock_db_v3';

/** 接单/审核模拟时间（演示用，便于走完整链路） */
const AUTO_ACCEPT_AFTER_MS = 60 * 1000;
const AUTO_REFUND_APPROVE_AFTER_MS = 8 * 1000;
/** 农户认证：提交满 20s 模拟运营端「一级审核通过」（真实环境由 admin-web 审核） */
const AUTO_CERT_APPROVE_AFTER_MS = 20 * 1000;

/**
 * 代管授权边界：**必须**与 server/src/routes/mp.delegate.js 的 scopeText() 逐条一致。
 * 两边文案不一致的后果不是「显示错了」，而是店主按 A 理解授权、实际按 B 生效，
 * 一旦出纠纷，平台拿不出双方共识。
 */
const MOCK_DELEGATE_SCOPE = {
  canDo: ['查看待发货订单', '查看订单详情（收件人 / 商品 / 地址）', '填写快递公司和运单号完成发货'],
  cannot: ['改价格', '改库存', '上下架商品', '审核退款', '查看结算金额', '修改店铺设置', '以店主名义回复评价'],
  note: '此码 24 小时内有效，仅能使用一次。',
};

/** 公益项目内容（编辑内容区，金额一律用分；与 server/src/charityProject.js 同源） */
const PROJECT = {
  projectId: 1,
  title: '助残帮扶计划',
  subTitle: '你捐的每一笔，都变成看得见的帮扶动作',
  cover: '/assets/images/charity-1.jpg',
  intro: '残疾人农户最缺的不是订单，而是生产工具和安全防护。本计划把爱心捐赠折算成一项项具体帮扶：采摘手套、滴灌设备、工坊防割垫……每落实一项都在这里公示。',
  goalFen: 30000,
  // 与服务端 charityProject.viewOf 对齐：详情页用 active 判断捐赠按钮是否可用。
  // 之前 mock 缺这个字段，导致演示环境永远判定「项目已结束」，只能看内容。
  status: 1,
  active: true,
  recommended: true,
  sort: 0,
  outcomes: [
    { id: 1, text: '为赵大叔果园添置防滑采摘手套 50 副、腰挂果剪袋 10 个', costFen: 6000, time: '2026-10-28' },
    { id: 2, text: '为王阿姨蔬菜基地更换老化滴灌软管 120 米', costFen: 9000, time: '2026-11-01' },
    { id: 3, text: '为张大姐竹编工坊采购防割垫 6 张与分拣台 1 张', costFen: 12000, time: '2026-11-02' },
  ],
  updates: [
    { date: '2026-11-02', title: '竹编工坊防割垫已到位', text: '张大姐工坊的 6 张防割垫与分拣台已安装使用，师傅们反馈分拣效率明显提升。' },
    { date: '2026-11-01', title: '蔬菜基地滴灌改造完成', text: '王阿姨基地 120 米老化滴灌软管更换完毕，浇水时间省了一半。' },
    { date: '2026-10-28', title: '首批防护装备发放', text: '赵大叔果园的防滑手套与果剪袋已全部发放，本季采摘零打滑。' },
  ],
  /** L4 受益农户（与真实服务端 charityProjects.beneficiaryFarmerIds 同口径，逗号串/数组均可） */
  beneficiaryFarmerIds: [1, 2],
};

/** 金额分 → 元文本（保留 1 位小数，整数不带 .0） */
function charityYuanText(fen) {
  return ((Number(fen) || 0) / 100).toFixed(1).replace(/\.0$/, '');
}

let db = null;

function loveDeductRole(d, userId, items) {
  const uid = Number(userId || 0);
  const promoter = (d.distributors || []).some(function (row) {
    return Number(row.userId) === uid &&
      Number(row.status) === 1 &&
      row.isLocked !== false;
  });
  const merchant = (d.shops || []).some(function (row) {
    return Number(row.ownerUserId) === uid;
  }) || (d.farmers || []).some(function (row) {
    return Number(row.userId) === uid;
  }) || !!(
    d.user &&
    Number(d.user.userId) === uid &&
    (Number(d.user.shopId || 0) || Number(d.user.farmerId || 0))
  );
  let ownGoods = false;
  (items || []).forEach(function (item) {
    const goods = (d.goods || []).filter(function (row) {
      return Number(row.goodsId) === Number(item.goodsId);
    })[0];
    if (!goods) return;
    if (promoter || merchant) {
      const ownShop = (d.shops || []).some(function (shop) {
        return Number(shop.ownerUserId) === uid &&
          Number(shop.shopId) === Number(goods.shopId);
      });
      const ownFarmer = (d.farmers || []).some(function (farmer) {
        return Number(farmer.userId) === uid &&
          Number(farmer.farmerId) === Number(goods.farmerId);
      });
      if (ownShop || ownFarmer) ownGoods = true;
    }
  });
  return {
    eligible: (promoter || merchant) && !ownGoods,
    ownGoods: ownGoods,
    roleType: promoter && merchant ? 'both' : (promoter ? 'promoter' : (merchant ? 'merchant' : '')),
  };
}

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
  const allGoods = D.GOODS.concat(S.buildShopGoods());
  return {
    // 老农产商品（挂农户店铺） + v0.4 门店自营商品
    goods: allGoods,
    skus: D.GOODS_SKU.concat(S.buildShopSkus()),
    categories: D.CATEGORIES,
    farmers: D.FARMERS,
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
    // 视频加热订单与纯视频内容（图片曝光卡已下线）
    exposures: util.clone(D.EXPOSURES),
    storyVideos: util.clone(D.STORY_VIDEOS),
    leads: util.clone(D.LEADS),
    // F 批次 证书：只保留捐赠证书（捐赠联动发证，与 server seed 同口径）
    certificates: util.clone(D.CERTIFICATES),
    // 关爱他一下（2026-10-29）：关爱流水 + 静默关注
    // 演示数据：mock 下没有真实用户，空表会让「谁关爱了 Ta」永远是 0 人
    careLogs: buildDemoCareLogs(D.FARMERS),
    follows: [],
    // 商品评价（2026-11-16）：买家可提交、商家可回复；初始化一份演示评价
    reviews: buildInitialReviews(allGoods),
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
      wx.removeStorageSync(DB_KEY_V3);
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
      if (!db.exposures) db.exposures = util.clone(D.EXPOSURES);
      if (!db.storyVideos) db.storyVideos = util.clone(D.STORY_VIDEOS);
      if (!db.leads) db.leads = util.clone(D.LEADS);
      // 商品评价（2026-11-16）：旧缓存补齐，否则评价数与商家回复页全是空
      if (!db.reviews) db.reviews = buildInitialReviews(db.goods || D.GOODS);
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

/* ---------------- 协议文档版本（与 server/src/agreementDocs.js 同口径） ----------------
 * 两处漂移的后果：mock 里用户看到 v1.2、真实服务端记录成 v1.3，
 * 开发环境测出来的「已同意」到线上又要求重签。
 * 改这里必须同步 server/src/agreementDocs.js（smoke_agreement_consent 会断言前后端一致）。
 */
function agreementDocsOf() {
  return [
    { key: 'service', title: '用户服务协议', version: 'v1.2' },
    { key: 'privacy', title: '隐私政策', version: 'v1.3' },
    { key: 'love', title: '爱心值规则', version: 'v1.1' },
    { key: 'farmer', title: '农户认证与授权说明', version: 'v1.0' },
    { key: 'trade', title: '平台交易与售后标准', version: 'v1.0' },
  ];
}

function agreementBundle(docs) {
  return (docs || agreementDocsOf()).map(function (x) { return x.key + '@' + x.version; }).join('|');
}

/**
 * 爱心捐赠协议（L4）：与 server/src/donationAgreement.js 同版本、同正文。
 * 改一处必须同步另一处（smoke_love_donation_agreement 会断言前后端口径一致）。
 */
const DONATION_AGREEMENT = {
  version: 'v1.0',
  title: '爱心捐赠协议',
  sections: [
    { key: 'nature', title: '一、捐赠性质', body: '你在此确认：本次捐出的爱心值是你在平台内通过卖货回馈、推荐奖励等途径合法获得的虚拟权益，捐赠系无偿、自愿行为，不构成任何形式的购买、投资或对价交换。捐赠完成后爱心值即从你的账户扣除，并转入平台公益池或定向农户账户。' },
    { key: 'irrevocable', title: '二、不可撤回', body: '捐赠一经提交即时生效、不可撤回、不可撤销。这与「换零钱」（先扣减、经运营审核打款、可拒绝退回）有本质区别：捐赠是即时进入公益用途的支出，不存在审核缓冲期。请在提交前确认捐赠对象与数量。' },
    { key: 'usage', title: '三、资金用途与公示', body: '捐赠折算金额按平台规则拆分为平台公益池与农户/商家两部分，用于助残帮扶（如农具、防护用品、生产设施等具体支出）。平台在公益项目页公示已筹金额、支持人数、帮扶成果与项目动态；帮扶成果由运营核实后录入，可能因实际情况调整形式但不会改变公益用途。' },
    { key: 'tax', title: '四、票据与税收', body: '本捐赠为平台内的虚拟权益捐赠，不开具公益事业捐赠票据，也不作为个人所得税税前扣除凭证。如需可留存的纪念凭证，平台会为你生成电子感谢卡（证书），可在「我的证书」查看。' },
    { key: 'privacy', title: '五、信息展示', body: '你的昵称会在项目支持墙以脱敏形式展示（如「爱**户」），捐赠金额以折算后的元展示；祝福语仅随捐赠留档，不公开展示。我们不会公开你的手机号、地址或认证材料。' },
    { key: 'minor', title: '六、行为能力', body: '你确认已年满 18 周岁且具备完全民事行为能力。若你不具备，请在监护人陪同下阅读并由监护人代为同意。' },
  ],
};

/* ---------------- 商家主体证照（与 server/src/shopLicense.js 同口径的瘦身版） ---------------- */

const MOCK_ENTITY_TYPES = [
  { key: 'enterprise', name: '企业', needLicense: true, desc: '有限公司等企业法人，需营业执照' },
  { key: 'individual_business', name: '个体工商户', needLicense: true, desc: '个体工商户营业执照' },
  { key: 'cooperative', name: '农民专业合作社', needLicense: true, desc: '农民专业合作社法人营业执照' },
  {
    key: 'individual',
    name: '个人（自产农副产品直销）',
    needLicense: false,
    desc: '依《电商法》第十条免于市场主体登记，需平台核实并关联已认证农户',
  },
];

const MOCK_LICENSE_STATE_TEXT = {
  missing: '未登记',
  incomplete: '待补齐',
  expired: '已过期',
  pending: '待核验',
  rejected: '已驳回',
  verified: '已核验',
};

/**
 * 商家视角的证照视图
 *
 * 与后端 merchantView 保持同一套字段与状态词 —— mock 只是为了预览不白屏，
 * 真实门禁（过期拦截、缺项拦截、核验清零）一律以服务端为准。
 */
function licenseViewOf(shop) {
  const s = shop || {};
  const type = MOCK_ENTITY_TYPES.filter(function (t) { return t.key === s.entityType; })[0] || null;
  const verifiedAt = Number(s.licenseVerifiedAt || 0);
  const rejectReason = verifiedAt ? '' : String(s.licenseRejectReason || '');
  const exempt = s.entityType === 'individual';
  const complete = exempt
    ? Number(s.farmerId || 0) > 0
    : !!(s.licenseNo && s.licenseName && s.licenseImg && s.licenseExpire);

  let state = 'missing';
  if (type) {
    if (complete) state = verifiedAt ? 'verified' : 'pending';
    else state = 'incomplete';
    if (exempt && !complete) state = 'incomplete';
  }
  if (rejectReason && !verifiedAt) state = 'rejected';

  let tip = '';
  if (state === 'verified') tip = '平台已核验通过。如需换证请重新提交 —— 复核期间本店主体信息将暂不对外公示。';
  else if (state === 'rejected') tip = '平台未通过核验：' + rejectReason + '，请修改后重新提交。';
  else if (state === 'incomplete') tip = '证照信息不完整，请补齐后提交。';
  else if (state === 'pending') tip = '已提交，等待平台核验（通常 1 个工作日内）。';
  else tip = '还没登记经营主体。上传营业执照后由平台核验，核验通过才能开业。';

  return {
    entityType: s.entityType || '',
    entityTypeLabel: type ? type.name : '',
    licenseNo: s.licenseNo || '',
    licenseName: s.licenseName || '',
    licenseImg: s.licenseImg || '',
    licenseExpire: s.licenseExpire || '',
    verifiedAt: verifiedAt,
    submitAt: Number(s.licenseSubmitAt || 0),
    rejected: !!rejectReason,
    rejectReason: rejectReason,
    expired: false,
    expiring: false,
    exempt: exempt,
    state: state,
    stateText: MOCK_LICENSE_STATE_TEXT[state],
    options: MOCK_ENTITY_TYPES.map(function (t) {
      return {
        key: t.key,
        name: t.name,
        desc: t.desc,
        needLicense: t.needLicense,
        disabled: !t.needLicense && !exempt,
      };
    }),
    tip: tip,
  };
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
/**
 * 商品评价（mock 版）：与 server/src/goodsReviews.js 同一套文案与口径。
 * 生产由真实评价沉淀，离演示环境需要「评价数 / 好评率」有可读内容。
 */
const REVIEW_NICKNAMES = ['李**', '王**', '张**', '陈**', '刘**', '周**', '吴**', '赵**', '孙**', '何**'];
const REVIEW_PHRASES = [
  '收到就拆了，很新鲜，包装也扎实，家里老人很喜欢。',
  '第二次回购了，产地直发的东西吃着放心。',
  '物流比预期快，个头匀称，会再买。',
  '按说明放了几天，口感更好，值得支持。',
  '分量足，坏果很少，客服回复也及时。',
  '给爸妈买的，他们说和老家味道一样。',
];

function mockReviewsOf(d, g) {
  const id = Number(g.goodsId || 0);
  return ((d && d.reviews) || []).filter(function (r) {
    return Number(r.goodsId) === id && Number(r.status) !== 0;
  });
}

function reviewSummaryOf(d, g) {
  const list = mockReviewsOf(d, g);
  const count = list.length;
  const good = list.filter(function (r) { return Number(r.rating) >= 4; }).length;
  const avg = count ? list.reduce(function (s, r) { return s + Number(r.rating); }, 0) / count : 0;
  return {
    count: count,
    goodCount: good,
    goodRate: count ? Math.round(good * 100 / count) : 0,
    avgRating: Math.round(avg * 10) / 10,
    avgText: count ? avg.toFixed(1) : '暂无评价',
  };
}

/** 评价展示结构：与 server/src/goodsReviews.reviewView 同口径 */
function reviewView(r) {
  const chars = Array.from(String(r.nickname || '爱心用户'));
  const nick = r.nicknameMasked
    ? String(r.nickname || '')
    : (chars.length <= 2 ? chars[0] + '**' : chars[0] + '**' + chars[chars.length - 1]);
  return {
    reviewId: Number(r.id || 0),
    goodsId: Number(r.goodsId || 0),
    skuId: Number(r.skuId || 0),
    orderNo: String(r.orderNo || ''),
    goodsName: String(r.goodsName || ''),
    goodsImage: String(r.goodsImage || ''),
    nickname: nick,
    rating: Number(r.rating || 5),
    content: String(r.content || ''),
    specText: String(r.specText || ''),
    createTimeText: String(r.createTime || '').slice(0, 10),
    replyContent: String(r.replyContent || ''),
    replyTimeText: String(r.replyTime || '').slice(0, 10),
    replyByName: String(r.replyByName || ''),
  };
}

/** 初始化评价：mock 也需要「评价数 / 好评率 / 商家回复」有可读内容 */
function buildInitialReviews(goods) {
  const names = REVIEW_NICKNAMES;
  const phrases = REVIEW_PHRASES;
  const out = [];
  let id = 1;
  const now = Date.now();
  (goods || []).forEach(function (g) {
    const gid = Number(g.goodsId || 0);
    const count = 3 + (gid % 3);
    for (let i = 0; i < count; i++) {
      const replied = i === 0 && gid % 4 === 0;
      out.push({
        id: id++,
        orderNo: 'SEED-' + gid + '-' + (i + 1),
        goodsId: gid,
        skuId: (g.skus && g.skus[0] && g.skus[0].skuId) || 0,
        shopId: Number(g.shopId || 0),
        farmerId: Number(g.farmerId || 0),
        goodsName: String(g.name || ''),
        goodsImage: String(g.mainImage || ''),
        userId: 0,
        nickname: names[(gid + i) % names.length],
        nicknameMasked: true,
        rating: (gid % 7 === 0 && i === count - 1) ? 3 : (i === 1 ? 4 : 5),
        content: phrases[(gid * 2 + i) % phrases.length],
        specText: (g.skus && g.skus[0] && g.skus[0].specName) || '',
        status: 1,
        sort: id,
        createTime: util.formatTime(now - (i + 1) * 86400000, 'YYYY-MM-DD HH:mm:ss'),
        replyContent: replied ? '谢谢你的支持，我们会继续把好每一道关。' : '',
        replyTime: replied ? util.formatTime(now - i * 86400000, 'YYYY-MM-DD HH:mm:ss') : '',
        replyByName: replied ? String(g.farmerName || '') : '',
      });
    }
  });
  return out;
}

function briefGoods(g, d) {
  const summary = reviewSummaryOf(d, g);
  // 农户档案（只取展示用的两个字段，见返回值注释）
  const mockFarmerOf = d
    ? (d.farmers || []).filter(function (f) {
      return Number(f.farmerId) === Number(g.farmerId);
    })[0] || null
    : null;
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
    // 评价口径与 server/src/goodsReviews.js 对齐：JSON / MySQL / mock 三处同源
    reviewCount: summary.count,
    goodRate: summary.goodRate,
    stock: g.stock,
    // 商品级售罄（SKU 全无货）：卡片据此显示「已售罄」并拦截快捷加购
    soldOut: isSoldOut(g),
    tag: g.isHandmade ? '助残手作' : '助残直供',
    /* 服务承诺行（设计稿 M01 商品卡）：产地直供 + 发货时效 */
    serviceText: '产地直供 · ' + (Number(g.deliverHours || 0) > 0 ? g.deliverHours : 48) + ' 小时发货',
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
    /*
     * 农户名片补充字段（2026-12-07，与真实后端 rules.briefGoods 同步）：
     * 设计稿 M02 农户条要「肢体残疾 · 云南曲靖 · 已认证农户」，
     * 商品行只带 farmerName/farmerRegion，缺残疾类型和认证状态。
     */
    disabilityType: mockFarmerOf ? String(mockFarmerOf.disabilityType || '') : '',
    certStatus: mockFarmerOf ? Number(mockFarmerOf.certStatus) : 0,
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

function refundLoveDeduction(d, order) {
  const amount = Number(order && order.loveDeductLove || 0);
  if (!(amount > 0)) return null;
  return LOVE.credit(d, {
    userId: Number(order.userId || 0),
    type: 'order_deduct_refund',
    bucket: 'cash',
    amount: amount,
    baseFen: Number(order.loveDeductFen || 0),
    loveRate: Number(order.loveDeductRate || SET.loveRate()),
    refNo: String(order.orderNo || ''),
    remark: '订单取消或退款，退回购物抵扣爱心值',
    silent: true,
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
      refundLoveDeduction(d, o);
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
      o.paymentStatus = 'refunded';
      // v0.4 一级分销：退款 → 该单佣金置失效，避免「下单返佣再退款」套利
      DIST.invalidateByOrder(d, o.orderNo);
      // 客户 2026-10-26 拍板：退款要回收已发放的爱心值（未解冻的无流水，回收 0 笔）
      LOVE.revokeByOrder(d, o.orderNo);
      // 2026-11-12：退款收回该单已发放的购物公益时长（未发放过则跳过）
      LOVE.reverseDurationForOrder(d, o);
      refundLoveDeduction(d, o);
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
    scope: 'merchant',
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
  /* ---------------- 内容运营配置（M29 启动页 / M47 证书 / M52 开屏活动位） ----------------
   * 真实链路是运营端 A45「平台设置 → 内容运营」写入 platform_settings，
   * 小程序冷启动调 /api/mp/content/config 拉取。mock 这里回一份与 server DEFAULTS 同口径的文案，
   * 保证「没配过」时启动页/证书也能完整显示。
   */
  'GET /api/mp/content/config': function () {
    const d = load();
    const saved = (d.platformSettings && d.platformSettings[0]) || {};
    return ok(Object.assign({
      launchSloganTop: '小小善意\n也能长出大大的希望',
      launchHeroTitle: '一起做公益',
      launchHeroSide: '一个人的善意很小，一群人的善意能改一块田',
      launchNote1: '看|一个真实故事',
      launchNote2: '买|一份农户好物',
      launchNote3: '享|一次顺手转发',
      launchGoText: '推开集市门',
      launchFootTip: '汇聚乡村善意 · 轻点屏幕即可进入',
      appSubtitle: '助残增收 · 产地直供 · 乡村振兴',
      certSlogan: '助残公益 · 乡村振兴',
      certHeroSlogan: '善意让生活更有力',
      certCopyTpl: '感谢你与乡善集携手，为「{name}」{action}',
      stayTipSuffix: '（仅可捐赠，不可换零钱）',
      splashCampaignUrl: '',
      splashCampaignEnabled: 0,
      // 客服与主体公示（关于我们页展示）
      servicePhone: '400-800-1234',
      serviceWechat: 'xiangshanji-service',
      serviceQrUrl: '',
      platformName: '乡善集',
      operatorSubject: '会泽县瓦窑农产品有限公司',
      icpNo: '滇ICP备2024056789号-1',
    }, saved));
  },

  /* ---------------- 协议同意（2026-12-12 补 mock） ----------------
   * 缺这三个接口时，mock 模式下 app.js 的 checkAgreement() 永远拿不到状态，
   * 「首次进入要求同意」的合规流程在开发环境里完全不可见，属于假通过。
   * 版本口径与 server/src/agreementDocs.js 保持一致（改一处要同步另一处）。
   */
  'GET /api/mp/agreement/status': function () {
    const d = load();
    const docs = agreementDocsOf();
    const rows = (d.agreementConsents || []).filter(function (r) {
      return Number(r.userId) === Number(d.user.userId);
    }).sort(function (a, b) { return Number(b.createTime) - Number(a.createTime); });
    const latest = rows[0] || null;
    const cur = agreementBundle(docs);
    const revoked = !!(latest && Number(latest.revoked) === 1);
    const consented = !!(latest && !revoked && latest.bundleVersion === cur);
    return ok({
      consented: consented,
      bundleVersion: cur,
      consentedVersion: latest ? latest.bundleVersion : '',
      needsReconsent: !consented,
      consentTime: latest ? Number(latest.createTime) : 0,
      revoked: revoked,
      docs: docs,
    });
  },
  'POST /api/mp/agreement/accept': function (q) {
    const d = load();
    const docs = agreementDocsOf();
    const cur = agreementBundle(docs);
    const uid = Number(d.user.userId);
    const rows = (d.agreementConsents || []).filter(function (r) { return Number(r.userId) === uid; });
    const latest = rows.sort(function (a, b) { return Number(b.createTime) - Number(a.createTime); })[0];
    if (latest && Number(latest.revoked) !== 1 && latest.bundleVersion === cur) {
      return ok({ duplicated: true, consented: true, bundleVersion: cur,
        consentedVersion: cur, needsReconsent: false,
        consentTime: Number(latest.createTime), revoked: false, docs: docs });
    }
    if (!d.agreementConsents) d.agreementConsents = [];
    const row = {
      consentId: (d.agreementConsents.reduce(function (m, r) { return Math.max(m, Number(r.consentId || 0)); }, 0)) + 1,
      userId: uid,
      bundleVersion: cur,
      versionsJson: JSON.stringify(docs),
      source: 'mp',
      scene: (q && q.scene) || 'first_launch',
      ip: '',
      ua: '',
      revoked: 0,
      revokeTime: 0,
      createTime: Date.now(),
    };
    d.agreementConsents.push(row);
    save();
    return ok({ duplicated: false, consented: true, bundleVersion: cur,
      consentedVersion: cur, needsReconsent: false,
      consentTime: row.createTime, revoked: false, docs: docs });
  },
  'POST /api/mp/agreement/revoke': function () {
    const d = load();
    const uid = Number(d.user.userId);
    const rows = (d.agreementConsents || []).filter(function (r) {
      return Number(r.userId) === uid && Number(r.revoked) !== 1;
    }).sort(function (a, b) { return Number(b.createTime) - Number(a.createTime); });
    let count = 0;
    if (rows.length) {
      rows[0].revoked = 1;
      rows[0].revokeTime = Date.now();
      count = 1;
      save();
    }
    const docs = agreementDocsOf();
    return ok({
      revokedCount: count,
      consented: false,
      bundleVersion: agreementBundle(docs),
      consentedVersion: rows.length ? rows[0].bundleVersion : '',
      needsReconsent: true,
      consentTime: rows.length ? Number(rows[0].createTime) : 0,
      revoked: count === 1,
      docs: docs,
    });
  },
  /* ---------------- 爱心捐赠协议（L4，2026-12-15） ----------------
   * 与 server/src/donationAgreement.js 同构：版本号 + 正文 + 签署留档。
   * 缺这三个接口时 mock 模式下捐赠页永远「未签署」，提交会被服务端式拦截，
   * 开发环境里看不到正常捐赠流程 —— 属于假失败，所以必须补。
   */
  'GET /api/mp/donation-agreement': function () {
    const d = load();
    const uid = Number(d.user.userId);
    const rows = (d.donationAgreementConsents || []).filter(function (r) {
      return Number(r.userId) === uid;
    }).sort(function (a, b) { return Number(b.createTime) - Number(a.createTime); });
    const latest = rows[0] || null;
    const signed = !!(latest && Number(latest.revoked) !== 1);
    return ok(Object.assign({}, DONATION_AGREEMENT, {
      signed: signed,
      signedVersion: latest ? String(latest.version || '') : '',
      signTime: signed ? Number(latest.createTime) : 0,
      versionChanged: signed && latest.version !== DONATION_AGREEMENT.version,
      revoked: !!latest && Number(latest.revoked) === 1,
    }));
  },
  'POST /api/mp/donation-agreement/sign': function () {
    const d = load();
    const uid = Number(d.user.userId);
    if (!d.donationAgreementConsents) d.donationAgreementConsents = [];
    const existed = d.donationAgreementConsents.filter(function (r) {
      return Number(r.userId) === uid && Number(r.revoked) !== 1;
    })[0];
    if (existed) {
      return ok(Object.assign({}, DONATION_AGREEMENT, { duplicated: true, signed: true,
        signedVersion: existed.version, signTime: Number(existed.createTime), revoked: false }));
    }
    const row = {
      id: d.donationAgreementConsents.reduce(function (m, r) { return Math.max(m, Number(r.id || 0)); }, 0) + 1,
      userId: uid,
      version: DONATION_AGREEMENT.version,
      scene: 'donate',
      ip: '',
      ua: '',
      revoked: 0,
      revokeTime: 0,
      createTime: Date.now(),
    };
    d.donationAgreementConsents.push(row);
    save();
    return ok(Object.assign({}, DONATION_AGREEMENT, { duplicated: false, signed: true,
      signedVersion: row.version, signTime: row.createTime, revoked: false }));
  },
  'POST /api/mp/donation-agreement/revoke': function () {
    const d = load();
    const uid = Number(d.user.userId);
    const rows = (d.donationAgreementConsents || []).filter(function (r) {
      return Number(r.userId) === uid && Number(r.revoked) !== 1;
    }).sort(function (a, b) { return Number(b.createTime) - Number(a.createTime); });
    let count = 0;
    if (rows.length) {
      rows[0].revoked = 1;
      rows[0].revokeTime = Date.now();
      count = 1;
      save();
    }
    return ok(Object.assign({}, DONATION_AGREEMENT, { revokedCount: count, signed: false,
      signedVersion: rows.length ? rows[0].version : '', signTime: 0, revoked: count === 1 }));
  },
  /* ---------------- 首页 ---------------- */
  /** 首页纯视频流：只返回 ready + 已发布、商家认证、商品在售有库存的视频。 */
  'GET /api/mp/story/feed': function (q) {
    const d = load();
    const now = Date.now();
    const boosts = {};
    (d.exposures || [])
      .filter(function (e) {
        return e.ad && Number(e.status) === 2 && Number(e.startAt) <= now && Number(e.endAt) >= now;
      })
      .forEach(function (e) {
        boosts[String(e.farmerId)] = 3;
        e.viewCount = (Number(e.viewCount) || 0) + 1;
      });
    const rows = (d.storyVideos || []).filter(function (video) {
      if (video.status !== 'ready' || !video.enabled || !video.videoUrl) return false;
      const farmer = d.farmers.filter(function (f) { return Number(f.farmerId) === Number(video.farmerId); })[0];
      const goods = d.goods.filter(function (g) { return Number(g.goodsId) === Number(video.goodsId); })[0];
      const shop = d.shops.filter(function (s) { return Number(s.shopId) === Number(video.shopId); })[0];
      return farmer && Number(farmer.certStatus) === 1 &&
        goods && Number(goods.status) === 1 && Number(goods.stock) > 0 &&
        shop && Number(shop.status) === 1;
    });
    const pool = rows.slice();
    const ordered = [];
    while (pool.length) {
      const total = pool.reduce(function (sum, row) {
        return sum + Number(boosts[String(row.farmerId)] || 1);
      }, 0);
      let cursor = Math.random() * total;
      let at = pool.length - 1;
      for (let i = 0; i < pool.length; i++) {
        cursor -= Number(boosts[String(pool[i].farmerId)] || 1);
        if (cursor <= 0) {
          at = i;
          break;
        }
      }
      ordered.push(pool.splice(at, 1)[0]);
    }
    const mixed = ordered.map(function (video) {
      const farmer = d.farmers.filter(function (f) { return Number(f.farmerId) === Number(video.farmerId); })[0];
      const goods = d.goods.filter(function (g) { return Number(g.goodsId) === Number(video.goodsId); })[0];
      return {
        cardType: 'story', storyVideoId: video.storyVideoId,
        farmerId: video.farmerId, goodsId: video.goodsId,
        displayName: video.displayName, title: video.title, description: video.description,
        name: farmer.name, region: farmer.region,
        goodsName: goods.name, minPriceFen: goods.price,
        videoUrl: video.videoUrl, videoPoster: video.posterUrl,
        videoDurationSec: Number(video.durationSec || 0),
        weight: Number(boosts[String(video.farmerId)] || 1),
        boosted: !!boosts[String(video.farmerId)],
      };
    });
    // 暖心积分要落库，所以必须在 save() 之前发放
    const stay = _awardDailyStay(d);
    save();
    const offset = Math.max(0, Number((q || {}).cursor) || 0);
    const pageSize = Math.min(10, Math.max(1, Number((q || {}).pageSize) || 6));
    const page = mixed.slice(offset, offset + pageSize);
    const nextOffset = offset + page.length >= mixed.length ? 0 : offset + page.length;
    return ok({
      list: page,
      nextCursor: mixed.length ? String(nextOffset) : '',
      hasMore: mixed.length > 0,
      stay: stay,
      videoOnly: true,
      boostWeight: 3,
    });
  },

  /** 视频点击上报：只给对应商家的活跃视频加热订单累计点击。 */
  'POST /api/mp/story/click': function (q) {
    const d = load();
    const video = (d.storyVideos || []).filter(function (x) {
      return Number(x.storyVideoId) === Number(q.storyVideoId);
    })[0];
    if (!video) return ok({ ok: true });
    const now = Date.now();
    (d.exposures || []).forEach(function (e) {
      if (!e.ad || Number(e.status) !== 2 || Number(e.farmerId) !== Number(video.farmerId)) return;
      if (Number(e.startAt) > now || Number(e.endAt) < now) return;
      e.clickCount = (Number(e.clickCount) || 0) + 1;
    });
    save();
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
    const d = load();
    let list = d.goods.filter(function (g) { return g.status === 1; });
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
    return ok(paginate(list.map(function (g) { return briefGoods(g, d); }), q.pageNum, q.pageSize));
  },
  'GET /api/mp/goods/detail': function (q) {
    const d = load();
    const g = findGoods(q.goodsId);
    if (!g) return fail(40401, '商品不存在或已删除');
    const farmer = d.farmers.filter(function (f) { return f.farmerId === g.farmerId; })[0] || {};
    return ok({
      goodsId: g.goodsId,
      name: g.name,
      price: g.price,
      originPrice: g.originPrice,
      soldText: g.soldText,
      images: g.images,
      // 长标题前置卖点 + 评价统计 + 发货结构化参数（与真实服务端同口径）
      sellingPoint: (g.tags || []).slice(0, 2).join(' · ') ||
        (g.services || []).slice(0, 2).join(' · ') || '产地直发 · 平台售后',
      reviewSummary: reviewSummaryOf(d, g),
      shippingInfo: (function () {
        const sh = findShop(load(), g.shopId) || {};
        const prepareMin = Number(sh.avgPrepareMin || 0);
        return {
          origin: [sh.city, sh.district].filter(Boolean).join(' ') || sh.address || farmer.regionFull || '产地直发',
          originDetail: sh.address || '',
          deliveryTime: prepareMin > 0
            ? (prepareMin >= 60
              ? '商家接单后约 ' + (Math.round(prepareMin / 6) / 10) + ' 小时内发出'
              : '商家接单后约 ' + prepareMin + ' 分钟内发出')
            : '下单后 48 小时内发出',
          courier: '中通快递 / 圆通速递 / 韵达快递（以商家实际发货为准）',
          promise: '坏果包赔 · 平台售后协调',
        };
      })(),
      tags: g.tags,
      services: g.services,
      /* 售后政策（F2）：服务端按平台设置下发，mock 侧取同一份配置 */
      afterSalePolicy: (function () {
        const dd = load();
        const cfg = (dd.settlementConfigs && dd.settlementConfigs[0]) || {};
        const ps = (dd.platformSettings && dd.platformSettings[0]) || {};
        const general = cfg.afterSaleDays === undefined ? 7 : Number(cfg.afterSaleDays);
        const damage = ps.damageWindowDays === undefined ? 7 : Number(ps.damageWindowDays);
        return { generalDays: general, damageWindowDays: damage, damageEnabled: damage > 0 };
      })(),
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
        desc: '认证农户经营 · 商家发货 · 平台售后协调',
        storyEntry: !!farmer.story,
      },
      // v0.4 社区电商：门店与履约能力（结算页据此分流）
      shopId: Number(g.shopId || 0),
      isCommunity: Number(g.shopId || 0) > 0,
      fulfillTypes: g.fulfillTypes || [],
      shop: (function () {
        const sh = findShop(load(), g.shopId);
        if (!sh) return null;
        // 主体信息公示态（《电商法》第十五条）：只给两个布尔量，正文在公示页单独取
        const pv = S.publicLicenseOf(sh.shopId);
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
          licenseDisclosed: !!pv.disclosed,
          licenseExempt: !!pv.disclosed && !!pv.exempt,
        };
      })(),
    });
  },

  /* ---------------- 商家主体信息公示（《电商法》第十五条） ---------------- */
  'GET /api/mp/shop/license': function (q) {
    const shopId = Number((q && q.shopId) || 0);
    if (!shopId) return fail(40008, '缺少店铺 ID');
    const sh = findShop(load(), shopId);
    if (!sh) return fail(40405, '店铺不存在');
    // 停业的店 C 端不展示，公示页跟着下线（与真实服务端一致）
    if (Number(sh.status) !== 1) return fail(40405, '店铺暂停营业');
    return ok({
      shopId: sh.shopId,
      name: sh.name,
      license: S.publicLicenseOf(sh.shopId),
    });
  },

  /* ---------------- 商品评价 ---------------- */
  'GET /api/mp/goods/reviews': function (q) {
    const d = load();
    const g = findGoods(q && q.goodsId);
    if (!g) return fail(40401, '商品不存在或已删除');
    const list = mockReviewsOf(d, g).slice().sort(function (a, b) {
      return Number(b.sort || 0) - Number(a.sort || 0) || Number(b.id) - Number(a.id);
    });
    const pageNum = Math.max(1, Math.floor(Number(q.pageNum) || 1));
    const pageSize = Math.min(20, Math.max(1, Math.floor(Number(q.pageSize) || 10)));
    const start = (pageNum - 1) * pageSize;
    return ok({
      summary: reviewSummaryOf(d, g),
      list: list.slice(start, start + pageSize).map(reviewView),
      total: list.length,
      pageNum: pageNum,
      pageSize: pageSize,
      hasMore: start + pageSize < list.length,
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
    if (q.disabilityType) {
      // 兼容「肢体 / 肢体残疾」「听力 / 听力障碍」两种历史写法，按类型匹配所有等级
      const key = function (v) { return String(v || '').replace(/残疾|障碍/g, '').trim(); };
      const want = key(q.disabilityType);
      list = list.filter(function (f) { return key(f.disabilityType) === want; });
    }
    const mapped = list.map(function (f) {
      return {
        farmerId: f.farmerId,
        name: f.name,
        region: f.regionFull,
        disabilityType: f.disabilityType,
        disabilityLevel: Number(f.disabilityLevel || 0),
        disabilityText: disabilityText(f.disabilityType, f.disabilityLevel),
        businessType: f.businessType,
        incomeTotal: farmerIncomeFenOf(d, f.farmerId),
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
      disabilityLevel: Number(f.disabilityLevel || 0),
      disabilityText: disabilityText(f.disabilityType, f.disabilityLevel),
      businessType: f.businessType,
      incomeTotal: farmerIncomeFenOf(d, f.farmerId),
      story: f.story,
      authNote: '本故事已取得农户本人书面授权后发布',
    };
    // 「谁支持了我」（二期 · 定向捐赠公示，脱敏）：店铺主页展示最近 10 位
    out.supporters = LOVE.farmerSupportersOf(d, f.farmerId, 10);
    // 故事页顶部媒体与信任信息（与 server/src/routes/mp.farmer.js 同口径）
    const ownGoods = (d.goods || []).filter(function (g) {
      return Number(g.farmerId) === Number(f.farmerId) && Number(g.status) === 1;
    });
    const cover = (ownGoods.filter(function (g) { return !!g.mainImage; })[0] || {}).mainImage || '';
    const uid = Number((d.user || {}).userId || 0);
    out.video = null; // 离线 mock 不伪造视频：没有就回退主图
    out.coverImage = cover;
    out.avatar = cover;
    out.goodsCount = ownGoods.length;
    out.careTotal = _careStats(d, f.farmerId).careTotal;
    out.followed = !!uid && (d.follows || []).some(function (x) {
      return Number(x.userId) === uid && Number(x.farmerId) === Number(f.farmerId);
    });
    return ok(out);
  },

  /**
   * 店铺主页聚合（设计稿 M44）：与 server/src/routes/mp.farmer.js 同口径
   * onSaleCount / dealCount / goodRate 都是从本地数据真实算出来的，不写死。
   */
  'GET /api/mp/farmer/shop-home': function (q) {
    const d = load();
    const fid = Number(q.farmerId || 0);
    const f = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === fid; })[0];
    if (!f) return fail(40402, '农户不存在');
    if (Number(f.certStatus) !== 1) return fail(40405, '该农户尚未通过认证');

    const allGoods = (d.goods || []).filter(function (g) {
      return Number(g.farmerId) === fid && Number(g.status) === 1;
    });
    const paidStatus = [1, 2, 3, 5];
    const dealCount = new Set((d.orders || []).filter(function (o) {
      return Number(o.farmerId) === fid && paidStatus.indexOf(Number(o.status)) > -1;
    }).map(function (o) { return String(o.orderNo); })).size;

    let reviewTotal = 0;
    let reviewGood = 0;
    allGoods.forEach(function (g) {
      const s = reviewSummaryOf(d, g);
      reviewTotal += Number(s.count || 0);
      reviewGood += Number(s.goodCount || 0);
    });
    const hasReview = reviewTotal > 0;

    const catName = {};
    const catSort = {};
    (d.categories || []).forEach(function (c) {
      catName[String(c.categoryKey)] = c.name;
      catSort[String(c.categoryKey)] = Number(c.sort) || 0;
    });
    const catCount = {};
    allGoods.forEach(function (g) {
      const k = String(g.categoryKey || '');
      if (!k) return;
      catCount[k] = (catCount[k] || 0) + 1;
    });
    const categories = Object.keys(catCount)
      .sort(function (a, b) { return (catSort[a] || 0) - (catSort[b] || 0); })
      .map(function (k) {
        return { categoryKey: k, name: catName[k] || k, count: catCount[k] };
      });

    const shop = (d.shops || []).filter(function (s) {
      return Number(s.farmerId) === fid;
    })[0] || null;
    const uid = Number((d.user || {}).userId || 0);

    return ok({
      farmerId: fid,
      shopId: Number((shop && shop.shopId) || 0),
      name: f.name || '',
      shopName: (shop && shop.name) || ((f.name || '') + '的山货铺'),
      intro: (shop && shop.intro) || '',
      region: f.regionFull || '',
      disabilityType: f.disabilityType || '',
      disabilityText: disabilityText(f.disabilityType, f.disabilityLevel),
      businessHours: (shop && shop.businessHours) || '',
      notice: (shop && shop.notice) || '',
      openNow: Number((shop && shop.status) || 0) === 1,
      onSaleCount: allGoods.length,
      dealCount: dealCount,
      goodRate: hasReview ? Math.round(reviewGood * 100 / reviewTotal) : 0,
      hasReview: hasReview,
      categories: categories,
      followed: !!uid && (d.follows || []).some(function (x) {
        return Number(x.userId) === uid && Number(x.farmerId) === fid;
      }),
    });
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

  /* 售后凭证 / 商品图片上传：离线演示不回写磁盘，直接把 base64 回成 data URI（会话内可预览） */
  'POST /api/mp/upload/image': function (q) {
    const scene = String((q && q.scene) || 'refund');
    if (['refund', 'farmer-cert', 'goods'].indexOf(scene) < 0) {
      return fail(40002, '暂不支持该场景的图片上传');
    }
    const data = String((q && (q.data || q.base64)) || '');
    if (!data) return fail(40002, '缺少图片内容');
    if (data.length > 3 * 1024 * 1024) return fail(40002, '图片过大（请压缩到 2MB 以内）');
    const ext = String((q && q.ext) || 'jpg').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'jpg';
    return ok({ url: 'data:image/' + ext + ';base64,' + data });
  },

  /* 商家版商品视频：离线演示不转码，直接把本地临时路径作为可播放地址 */
  'POST /api/mp/upload/goods-video': function (q) {
    const d = load();
    const filePath = String((q && q.filePath) || '');
    if (!filePath) return fail(40008, '缺少视频内容');
    if (!d.merchantVideoDrafts) d.merchantVideoDrafts = {};
    const id = Object.keys(d.merchantVideoDrafts).reduce(function (m, k) {
      return Math.max(m, Number(k) || 0);
    }, 0) + 1;
    const row = {
      id: id,
      type: 'video',
      role: 'product_video',
      url: filePath,
      posterUrl: '',
      thumbnailUrl: '',
      status: 'ready',
      statusText: '可发布',
      errorMessage: '',
    };
    d.merchantVideoDrafts[id] = row;
    save();
    return ok(Object.assign({ mediaId: id, bytes: 0 }, row));
  },
  'GET /api/mp/merchant/goods/media-status': function (q) {
    const d = load();
    const drafts = d.merchantVideoDrafts || {};
    const ids = String(q.ids || '').split(',').map(Number).filter(Boolean);
    return ok(ids.map(function (id) {
      return drafts[id] ? Object.assign({}, drafts[id]) : { id: id, missing: true };
    }));
  },
  'POST /api/mp/merchant/goods/media-remove': function (q) {
    const d = load();
    if (d.merchantVideoDrafts) delete d.merchantVideoDrafts[Number(q.mediaId)];
    save();
    return ok({ removed: true });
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
    const d = load();
    const o = findOrder(q.orderNo);
    if (!o) return fail(40403, '订单不存在');
    return ok(orderDetail(o, d));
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
      return LOVE.roundLove(fen * loveRate / 100);
    };
    const supplierBp = SET.supplierRateBp();

    return ok({
      orderNo: o.orderNo,
      status: o.status,
      payAmountFen: o.payAmount,
      freightFen: o.freightAmount || 0,
      deductFen: o.deductFen || 0,
      loveDeductFen: o.loveDeductFen || 0,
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
    const keys = { pay: 0, ship: 1, receive: 2, done: 3, refund: 5 };
    const latest = {};
    Object.keys(keys).forEach(function (key) {
      const rows = d.orders.filter(function (o) { return Number(o.status) === keys[key]; });
      rows.sort(function (a, b) {
        const timeDiff = Number(b.createTime || 0) - Number(a.createTime || 0);
        return timeDiff || String(b.orderNo || '').localeCompare(String(a.orderNo || ''));
      });
      latest[key] = rows.length ? String(rows[0].orderNo || '') : '';
    });
    const doneOrders = d.orders.filter(function (o) { return Number(o.status) === 3; });
    const reviewPending = doneOrders.filter(function (o) {
      const reviewed = {};
      (d.reviews || []).forEach(function (r) {
        if (String(r.orderNo || '') !== String(o.orderNo || '')) return;
        reviewed[Number(r.goodsId) + ':' + Number(r.skuId)] = true;
      });
      const items = (o.items || []).map(function (it) {
        return Object.assign({}, it, {
          reviewed: !!reviewed[Number(it.goodsId) + ':' + Number(it.skuId)],
        });
      });
      return reviewableOrder(o, items);
    }).length;
    return ok({
      pay: c(0), ship: c(1), receive: c(2), done: c(3),
      reviewPending: reviewPending,
      refund: c(5), total: d.orders.length, latest: latest,
    });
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
    const uid = (d.user && d.user.userId) || 1;
    const role = loveDeductRole(d, uid, items);
    const loveSummary = LOVE.summaryOf(d, uid);
    const loveRate = Number(SET.loveRate() || 10);
    const loveCapBp = SET.loveDeductMaxBp();
    const loveCapFen = Math.floor(totalAmount * loveCapBp / 10000);
    const availableFen = Math.floor(Number(loveSummary.exchangeableBalance || 0) * 100 / loveRate);
    const maxFen = role.eligible ? Math.max(0, Math.min(loveCapFen, availableFen)) : 0;
    const maxLove = LOVE.roundLove(maxFen * loveRate / 100);
    const wantsLove = q.useLoveDeduct === true || Number(q.useLoveDeduct) === 1 ||
      String(q.useLoveDeduct || '').toLowerCase() === 'true';
    if (wantsLove && !role.eligible) {
      return fail(40072, role.ownGoods
        ? '不能购买自己的商品'
        : '仅爱心推广员或商家购买他人商品时可使用爱心值抵扣');
    }
    if (wantsLove && maxLove <= 0) return fail(40072, '当前没有可用于抵扣的可兑爱心值');
    const useLove = wantsLove;
    const appliedLove = useLove ? maxLove : 0;
    const appliedFen = Math.floor(appliedLove * 100 / loveRate);
    const reason = role.eligible
      ? (maxLove > 0 ? '' : '当前没有可用于抵扣的可兑爱心值')
      : (role.ownGoods ? '不能购买自己的商品' : '仅爱心推广员或商家购买他人商品时可使用爱心值抵扣');
    return ok({
      totalAmount: totalAmount,
      selfBuy: false,
      deductFen: 0,
      deductLines: items.map(function () { return 0; }),
      loveDeductFen: appliedFen,
      loveDeductLove: appliedLove,
      totalDeductFen: appliedFen,
      loveDeduct: {
        eligible: role.eligible && maxLove > 0,
        roleEligible: role.eligible,
        roleType: role.roleType,
        reason: reason,
        availableLove: Number(loveSummary.exchangeableBalance || 0),
        loveRate: loveRate,
        capBp: loveCapBp,
        maxLove: maxLove,
        maxFen: maxFen,
        appliedLove: appliedLove,
        appliedFen: appliedFen,
        lines: appliedFen ? [appliedFen] : [],
      },
      payAmountAfterDeduct: Math.max(0, totalAmount - appliedFen),
      items: items,
    });
  },

  'POST /api/mp/order/create': function (q) {
    const d = load();
    if (!q.items || !q.items.length) return fail(40002, '请先勾选商品');

    // 批次 4：履约只剩全国快递（fulfillType=2）；自提已下线
    const fulfillType = parseInt(q.fulfillType, 10) || 0;
    if (fulfillType !== 2) return fail(40008, fulfillType === 1 ? '自提已停用，请选择快递配送' : '请选择快递配送');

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

    const uid = (d.user && d.user.userId) || 1;
    const role = loveDeductRole(d, uid, items);
    const loveSummary = LOVE.summaryOf(d, uid);
    const loveRate = Number(SET.loveRate() || 10);
    const loveCapBp = SET.loveDeductMaxBp();
    const loveCapFen = Math.floor(totalAmount * loveCapBp / 10000);
    const availableFen = Math.floor(Number(loveSummary.exchangeableBalance || 0) * 100 / loveRate);
    const maxLoveFen = role.eligible ? Math.max(0, Math.min(loveCapFen, availableFen)) : 0;
    const maxLove = LOVE.roundLove(maxLoveFen * loveRate / 100);
    const useLoveDeduct = q.useLoveDeduct === true || Number(q.useLoveDeduct) === 1 ||
      String(q.useLoveDeduct || '').toLowerCase() === 'true';
    if (useLoveDeduct && !role.eligible) {
      return fail(40072, role.ownGoods
        ? '不能购买自己的商品'
        : '仅爱心推广员或商家购买他人商品时可使用爱心值抵扣');
    }
    if (useLoveDeduct && maxLove <= 0) return fail(40072, '当前没有可用于抵扣的可兑爱心值');
    const loveDeductLove = useLoveDeduct ? maxLove : 0;
    const loveDeductFen = Math.floor(loveDeductLove * 100 / loveRate);

    const orderNo = util.genOrderNo();
    const order = {
      orderNo: orderNo,
      // 取当前登录用户，而不是写死 1（分销佣金要按真实下单人归集）
      userId: (d.user && d.user.userId) || 1,
      status: 0,
      createTime: Date.now(),
      payTime: null,
      paymentMode: '',
      paymentStatus: 'unpaid',
      shipTime: null,
      receiveTime: null,
      finishTime: null,
      cancelTime: null,
      totalAmount: totalAmount,
      freightAmount: freightAmount,
      deductFen: 0,
      loveDeductFen: loveDeductFen,
      loveDeductLove: loveDeductLove,
      loveDeductRate: loveRate,
      selfBuy: false,
      payAmount: Math.max(0, totalAmount - loveDeductFen) + freightAmount,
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
      // 内容归因（S3）：下单时定格的来源故事视频 id（未归因=0）
      sourceStoryVideoId: Number(q.sourceStoryVideoId || 0),
    };
    d.orders.unshift(order);
    if (loveDeductLove > 0) {
      LOVE.debit(d, {
        userId: uid,
        type: 'order_deduct',
        bucket: 'cash',
        amount: loveDeductLove,
        baseFen: loveDeductFen,
        loveRate: loveRate,
        refNo: orderNo,
        remark: '订单 ' + orderNo + ' 使用爱心值抵扣货款',
      });
    }
    changeStock(items, 1); // 占用库存
    save();
    return ok({
      orderNo: orderNo,
      payAmount: order.payAmount,
      freightAmount: freightAmount,
      deductFen: 0,
      loveDeductFen: loveDeductFen,
      loveDeductLove: loveDeductLove,
      selfBuy: false,
      fulfillType: fulfillType,
      shopId: order.shopId,
    });
  },
  'POST /api/mp/order/payment/prepare': function (q) {
    const o = findOrder(q.orderNo);
    if (!o) return fail(40403, '订单不存在');
    if (o.status !== 0) return fail(40006, '订单状态已变更，请刷新后重试');
    return ok({
      mode: 'mock',
      orderNo: o.orderNo,
      outTradeNo: 'PAY' + o.orderNo + '-01',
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
    o.paymentMode = 'mock';
    o.paymentStatus = 'paid';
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
    if (o.status === 4 && o.refund && o.refund.auto) {
      return ok({
        orderNo: o.orderNo,
        status: o.status,
        paymentStatus: o.paymentStatus || 'refunding',
        refundNo: o.refund.refundNo,
        refundStatus: o.refund.status,
        idempotent: true,
      });
    }
    if (o.status !== 0 && o.status !== 1) return fail(40006, '仅待付款或待发货订单可取消');
    const wasPaid = o.status === 1;
    o.status = 4;
    o.cancelTime = Date.now();
    if (wasPaid) {
      o.paymentStatus = 'refunded';
      o.refund = {
        refundNo: 'RF' + util.genOrderNo(),
        reason: String(q.reason || '').trim() || '用户取消未发货订单',
        desc: '订单尚未发货，用户取消后系统自动原路退款',
        images: [],
        amount: o.payAmount,
        status: 3,
        scenario: 'cancelled',
        applyTime: util.formatTime(Date.now()),
        applyAt: Date.now(),
        finishTime: util.formatTime(Date.now()),
        auto: true,
      };
    }
    changeStock(o.items, -1); // 释放库存
    refundLoveDeduction(d, o);
    save();
    return ok({
      orderNo: o.orderNo,
      status: o.status,
      paymentStatus: o.paymentStatus || 'unpaid',
      refundNo: (o.refund && o.refund.refundNo) || '',
      refundStatus: o.refund ? o.refund.status : null,
    });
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
    // 2026-11-12：确认收货 → 按商品实付每 ¥10 发放 1 小时公益时长（订单号幂等）
    LOVE.earnDurationForOrder(load(), o);
    // 勋章（批次 G）：首单点亮「初遇暖阳」+ 残友首单「开门迎客」
    MEDAL.onOrderDone(load(), o);
    save();
    return ok({ orderNo: o.orderNo, status: o.status });
  },
  'GET /api/mp/reviews/mine': function (q) {
    const d = load();
    const uid = Number((d.user || {}).userId || 1);
    const orders = (d.orders || []).filter(function (o) {
      if (Number(o.userId) !== uid) return false;
      return Number(o.finishTime || 0) > 0 || [3, 5, 6].indexOf(Number(o.status)) > -1;
    }).sort(function (a, b) {
      return Number(b.createTime || 0) - Number(a.createTime || 0);
    });
    const pending = [];
    let pendingItemCount = 0;
    orders.forEach(function (o) {
      const detail = orderDetail(o, d);
      if (!detail.reviewable) return;
      const items = (detail.items || []).filter(function (it) {
        return !it.reviewed;
      }).map(function (it) {
        const priceFen = Number(it.price || 0);
        return {
          goodsId: Number(it.goodsId || 0),
          skuId: Number(it.skuId || 0),
          goodsName: String(it.goodsName || ''),
          spec: String(it.spec || ''),
          image: String(it.image || ''),
          qty: Number(it.qty || 0),
          // 与真实后端同步（2026-12-07）：待评价行要显示单价，前端读 g.priceText
          price: priceFen,
          priceText: (priceFen / 100).toFixed(2),
        };
      });
      if (!items.length) return;
      pendingItemCount += items.length;
      pending.push({
        orderNo: String(o.orderNo || ''),
        statusText: detail.statusText || '',
        createTimeText: util.formatTime(o.createTime, 'YYYY-MM-DD HH:mm'),
        receiveTimeText: o.receiveTime
          ? util.formatTime(o.receiveTime, 'YYYY-MM-DD HH:mm')
          : '',
        items: items,
      });
    });
    const reviewedAll = (d.reviews || []).filter(function (r) {
      return Number(r.userId) === uid;
    }).sort(function (a, b) {
      return Number(b.sort || b.id || 0) - Number(a.sort || a.id || 0);
    });
    const pageNum = Math.max(1, Math.floor(Number(q && q.pageNum) || 1));
    const pageSize = Math.min(20, Math.max(1, Math.floor(Number(q && q.pageSize) || 10)));
    const start = (pageNum - 1) * pageSize;
    const pendingPageNum = Math.max(1, Math.floor(Number(q && q.pendingPageNum) || 1));
    const pendingPageSize = Math.min(20, Math.max(1, Math.floor(Number(q && q.pendingPageSize) || 10)));
    const pendingStart = (pendingPageNum - 1) * pendingPageSize;
    const pendingRows = pending.slice(pendingStart, pendingStart + pendingPageSize);
    return ok({
      pendingCount: pending.length,
      pendingItemCount: pendingItemCount,
      pending: pendingRows,
      pendingPageNum: pendingPageNum,
      pendingPageSize: pendingPageSize,
      pendingHasMore: pendingStart + pendingRows.length < pending.length,
      reviewed: reviewedAll.slice(start, start + pageSize).map(function (r) {
        const v = reviewView(r);
        v.status = Number(r.status || 0);
        v.statusText = Number(r.status) === 0 ? '已隐藏' : '已发布';
        return v;
      }),
      reviewedTotal: reviewedAll.length,
      pageNum: pageNum,
      pageSize: pageSize,
      hasMore: start + pageSize < reviewedAll.length,
    });
  },
  'POST /api/mp/order/review': function (q) {
    const d = load();
    const o = findOrder(q.orderNo);
    if (!o) return fail(40403, '订单不存在');
    if (!everReceived(o)) return fail(40006, '确认收货后即可评价');
    const rows = Array.isArray(q.items) ? q.items : [];
    if (!rows.length) return fail(40084, '请选择要评价的商品');
    if (!d.reviews) d.reviews = [];
    let maxId = d.reviews.reduce(function (m, r) { return Math.max(m, Number(r.id) || 0); }, 0);
    const created = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] || {};
      const goodsId = Number(row.goodsId);
      const skuId = Number(row.skuId);
      const item = (o.items || []).filter(function (it) {
        return Number(it.goodsId) === goodsId && Number(it.skuId) === skuId;
      })[0];
      if (!item) return fail(40084, '评价的商品不属于该订单');
      const exists = d.reviews.some(function (r) {
        return String(r.orderNo) === String(o.orderNo) &&
          Number(r.goodsId) === goodsId && Number(r.skuId) === skuId;
      });
      if (exists) continue;
      const rating = Number(row.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        return fail(40084, '请给商品打 1–5 星');
      }
      const review = {
        id: ++maxId,
        orderNo: String(o.orderNo),
        goodsId: goodsId,
        skuId: skuId,
        shopId: Number(item.shopId || o.shopId || 0),
        farmerId: Number(item.farmerId || 0),
        goodsName: String(item.goodsName || ''),
        goodsImage: String(item.image || ''),
        userId: Number((d.user || {}).userId || 1),
        nickname: String((d.user || {}).nickname || '爱心用户'),
        nicknameMasked: false,
        rating: rating,
        content: String(row.content == null ? '' : row.content).trim().slice(0, 200),
        specText: String(item.spec || ''),
        status: 1,
        sort: maxId,
        createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
        replyContent: '',
        replyTime: '',
        replyByName: '',
      };
      d.reviews.push(review);
      created.push(review);
    }
    if (!created.length) return fail(40084, '这些商品已经评价过了');
    save();
    return ok({ count: created.length, reviews: created.map(reviewView) });
  },
  'POST /api/mp/order/refund': function (q) {
    sweep();
    const o = findOrder(q.orderNo);
    if (!o) return fail(40403, '订单不存在');
    if (o.status !== 2 && o.status !== 3) return fail(40006, '仅待收货或已完成订单可申请仅退款');
    if (!q.reason) return fail(40007, '请选择退款原因');
    o.refund = {
      refundNo: 'RF' + util.genOrderNo(),
      reason: q.reason,
      reasonCode: q.reasonCode || '',
      desc: q.desc || '',
      images: q.images || [],
      amount: o.payAmount, // 仅退款，本期全额（Q15）
      status: 1, // 1 待审核 / 3 已退款
      scenario: o.status === 2 ? 'unreceived' : 'received',
      applyTime: util.formatTime(Date.now()),
      applyAt: Date.now(),
    };
    o.status = 5;
    save();
    return ok({ orderNo: o.orderNo, status: o.status, refundNo: o.refund.refundNo });
  },
  /* 售后原因目录 + 窗口（F2）：与 server/src/afterSale.js 同口径（fixture 级） */
  'GET /api/mp/order/refund/reasons': function () {
    const d = load();
    const cfg = d.settlementConfigs && d.settlementConfigs[0] || {};
    const generalDays = cfg.afterSaleDays === undefined ? 7 : Number(cfg.afterSaleDays);
    const ps = (d.platformSettings && d.platformSettings[0]) || {};
    const damageDays = ps.damageWindowDays === undefined ? 7 : Number(ps.damageWindowDays);
    return ok({
      reasons: [
        { code: 'not_received', label: '未收到货', category: 'logistics', categoryText: '物流', requiresPhoto: false, damageWindow: false, hint: '物流显示未送达，或长时间无更新' },
        { code: 'damaged', label: '运输破损', category: 'quality', categoryText: '质量/破损', requiresPhoto: true, damageWindow: true, hint: '外箱破损、挤压变形，请拍破损处与快递面单同框' },
        { code: 'spoiled', label: '腐烂变质', category: 'quality', categoryText: '质量/破损', requiresPhoto: true, damageWindow: true, hint: '生鲜腐坏、变味，请拍坏果与快递面单同框' },
        { code: 'underweight', label: '缺斤少两', category: 'quality', categoryText: '质量/破损', requiresPhoto: true, damageWindow: true, hint: '净重不足，请拍称重照片与面单同框' },
        { code: 'wrong_item', label: '错发漏发', category: 'quantity', categoryText: '数量/错漏发', requiresPhoto: true, damageWindow: false, hint: '收到商品与订单不一致，请拍实物与面单' },
        { code: 'not_as_described', label: '与描述不符', category: 'quality', categoryText: '质量/破损', requiresPhoto: true, damageWindow: false, hint: '规格/产地/品级与详情页不符，请拍对比图' },
        { code: 'no_longer_wanted', label: '拍错了 / 不想要了', category: 'preference', categoryText: '主观原因', requiresPhoto: false, damageWindow: false, hint: '商品完好可二次销售' },
        { code: 'other', label: '其他', category: 'other', categoryText: '其他', requiresPhoto: false, damageWindow: false, hint: '请补充说明，便于商家更快处理' },
      ],
      policy: { generalDays: generalDays, damageWindowDays: damageDays, damageEnabled: damageDays > 0 },
    });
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
   * 公益项目公示（与 server/src/charityProject.js 同构）：
   * 已筹 / 支持人数从 donations 台账实时汇总，成果与动态是编辑内容。
   * 匿名可读：公示信息本来就不该被登录态挡住。
   */
  'GET /api/mp/love/project': function () {
    const d = load();
    const dons = d.donations || [];
    let raisedFen = 0;
    const seen = {};
    dons.forEach(function (x) {
      raisedFen += Number(x.amountFen) || 0;
      const uid = Number(x.userId) || 0;
      if (uid) seen[uid] = 1;
    });
    const goalFen = Number(PROJECT.goalFen) || 0;
    const usersById = {};
    (d.users || []).forEach(function (u) { usersById[Number(u.userId)] = u; });
    const supporters = [];
    const seenSupporter = {};
    dons.some(function (x) {
      const uid = Number(x.userId) || 0;
      if (!uid || seenSupporter[uid]) return false;
      seenSupporter[uid] = 1;
      const u = usersById[uid] || {};
      supporters.push({
        nickname: LOVE.maskNickname(u.nickname || ''),
        amountText: charityYuanText(x.amountFen),
        timeText: String(x.createTime || '').slice(5, 16),
      });
      return supporters.length >= 3;
    });
    return ok(Object.assign({}, PROJECT, {
      raisedFen: raisedFen,
      raisedText: charityYuanText(raisedFen),
      goalText: charityYuanText(goalFen),
      progress: goalFen > 0 ? Math.min(100, Math.round((raisedFen / goalFen) * 100)) : 0,
      supporters: Object.keys(seen).length,
      outcomes: (PROJECT.outcomes || []).map(function (x) {
        return Object.assign({}, x, { costText: charityYuanText(x.costFen) });
      }),
      recentSupporters: supporters,
      /*
       * L4 受益农户：与真实服务端 charityProject.viewOf 同构。
       * mock 的项目是静态 PROJECT，受益名单也从它读（没有就空数组，页面显示「整理中」占位）。
       */
      beneficiaryFarmerIds: (PROJECT.beneficiaryFarmerIds || []).join(','),
      beneficiaries: (PROJECT.beneficiaryFarmerIds || []).map(function (fid) {
        const f = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === Number(fid); })[0] || {};
        return {
          farmerId: Number(fid),
          name: String(f.name || ('农户 ' + fid)),
          regionText: String(f.regionText || f.region || ''),
          disabilityType: String(f.disabilityType || ''),
        };
      }),
    }));
  },

  'GET /api/mp/love/projects': function () {
    const one = routes['GET /api/mp/love/project']();
    return ok({ list: one.code === 0 ? [one.data] : [], total: one.code === 0 ? 1 : 0, pageNum: 1, pageSize: 20, hasMore: false });
  },

  'GET /api/mp/love/projects/recommended': function () {
    return routes['GET /api/mp/love/project']();
  },

  'GET /api/mp/love/projects/detail': function () {
    return routes['GET /api/mp/love/project']();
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
    const qq = q || {};
    /*
     * 先跑一遍校验（金额/余额/自捐），保证错误码顺序与真实服务端一致 ——
     * 服务端把协议前置放在余额校验之后，mock 若先拦协议，
     * 「余额不足 40072」会变成「未签协议 40313」，两边口径就漂了。
     */
    const r = LOVE.donateApply(d, userId, qq);
    if (!r.ok) return fail(r.code, r.message);

    /* 捐赠协议（L4）：校验通过后才谈同意；未签署且没带标记 → 40313，且不落库 */
    if (!d.donationAgreementConsents) d.donationAgreementConsents = [];
    const signed = d.donationAgreementConsents.some(function (x) {
      return Number(x.userId) === Number(userId) && Number(x.revoked) !== 1;
    });
    const accepted = qq.agreementAccepted === true || String(qq.agreementAccepted || '') === '1' ||
      String(qq.agreementAccepted || '') === 'true';
    if (!signed) {
      if (!accepted) {
        return fail(40313, '请先阅读并同意《爱心捐赠协议》：捐赠即时生效、不可撤回');
      }
      d.donationAgreementConsents.push({
        id: d.donationAgreementConsents.reduce(function (m, x) { return Math.max(m, Number(x.id || 0)); }, 0) + 1,
        userId: userId,
        version: DONATION_AGREEMENT.version,
        scene: 'donate',
        ip: '',
        ua: '',
        revoked: 0,
        revokeTime: 0,
        createTime: Date.now(),
      });
    }
    save();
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
   * 谁关爱了 Ta（完整列表）：与 server/src/routes/mp.care.js 同口径 ——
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
    // 缺省 scope 只返回买家消息；商家工作台传 merchant 单独取
    const scope = q.scope === 'merchant' ? 'merchant' : 'user';
    const mine = d.messages.filter(function (m) {
      return (m.scope === 'merchant' ? 'merchant' : 'user') === scope;
    });
    let list = mine.slice();
    if (q.type) list = list.filter(function (m) { return m.type === q.type; });
    const unread = mine.filter(function (m) { return !m.read; }).length;
    return ok({ list: list, unread: unread, scope: scope });
  },
  'POST /api/mp/message/read': function (q) {
    const d = load();
    const scope = q.scope === 'merchant' ? 'merchant' : 'user';
    if (q.msgId) {
      d.messages.forEach(function (m) { if (String(m.msgId) === String(q.msgId)) m.read = true; });
    } else {
      d.messages.forEach(function (m) {
        if ((m.scope === 'merchant' ? 'merchant' : 'user') === scope) m.read = true;
      });
    }
    save();
    return ok({ ok: true });
  },

  /* 删除消息：与 server/src/routes/mp.account.js 同语义
   * （msgId 删单条；all + scope/type 清空当前端分类）。缺这条时本地演示点「删除」直接 404。 */
  'POST /api/mp/message/delete': function (q) {
    const d = load();
    const scope = q.scope === 'merchant' ? 'merchant' : 'user';
    const type = String(q.type || '').trim();
    const msgId = String(q.msgId || '').trim();
    const all = q.all === true || q.all === 'true' || q.all === 1 || q.all === '1';
    if (!msgId && !all) return fail(40002, '请指定要删除的消息');
    // 倒序 splice：删除后索引不漂移
    let deleted = 0;
    for (let i = d.messages.length - 1; i >= 0; i--) {
      const m = d.messages[i];
      if (msgId) {
        if (String(m.msgId) !== msgId) continue;
      } else {
        if ((m.scope === 'merchant' ? 'merchant' : 'user') !== scope) continue;
        if (type && m.type !== type) continue;
      }
      d.messages.splice(i, 1);
      deleted += 1;
    }
    if (deleted) save();
    return ok({ ok: true, deleted: deleted });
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
  /* ---------------- 小程序商家版（Mock，单用户演示） ---------------- */
  'GET /api/mp/merchant/context': function () {
    const d = load();
    const f = d.farmerSelf;
    /*
     * 代管视图（plans/009）：结构必须与服务端「代管人分支」一致 ——
     * 只给发货要用的字段，**不给结算金额**（settleableAmountFen 等）。
     * 预览里如果也照发金额，前端就会把「代管人不能看结算」这条以为不存在。
     */
    if (d.mockDelegate && f) {
      const pend = (d.orders || []).filter(function (o) {
        return Number(o.status) === 1 && (o.items || []).some(function (it) {
          return Number(it.farmerId) === Number(f.farmerId);
        });
      });
      return ok({
        canSwitch: true, state: 'approved', reason: '',
        delegated: true, role: 'deliver', memberId: 1,
        ownerName: d.mockDelegate.ownerName || '', farmerId: f.farmerId, shopId: f.farmerId,
        shopName: d.mockDelegate.shopName || f.name || '', shopStatus: 1,
        workbenchMode: 'deliver_only',
        pendingShipCount: pend.length,
        orderCount: pend.length,
      });
    }
    if (!f) {
      return ok({ canSwitch: false, state: 'not_applied', certStatus: -1, reason: '尚未提交助残农户认证' });
    }
    if (Number(f.certStatus) === 0) {
      return ok({ canSwitch: false, state: 'pending', farmerId: f.farmerId, certStatus: 0,
        reason: '认证资料正在审核中，通过后即可切换商家版' });
    }
    if (Number(f.certStatus) === 2) {
      return ok({ canSwitch: false, state: 'rejected', farmerId: f.farmerId, certStatus: 2,
        reason: f.rejectReason || '认证未通过，请补充资料后重新提交' });
    }
    const goods = (d.goods || []).filter(function (g) { return Number(g.farmerId) === Number(f.farmerId); });
    const orders = (d.orders || []).filter(function (o) {
      return (o.items || []).some(function (it) { return Number(it.farmerId) === Number(f.farmerId); });
    });
    const lowStock = goods.filter(function (g) {
      return Number(g.status) === 1 && Number(g.stock || 0) <= 5;
    }).sort(function (a, b) { return Number(a.stock || 0) - Number(b.stock || 0); });
    const shop = (d.shops || []).filter(function (s) {
      return Number(s.shopId) === Number(f.farmerId);
    })[0] || {};
    const ownReviews = (d.reviews || []).filter(function (r) {
      return Number(r.farmerId) === Number(f.farmerId);
    });
    const todayOrders = orders.filter(function (o) {
      return Number(o.payTime || 0) > 0 && Number(o.status) !== 0 && Number(o.status) !== 4;
    });
    return ok({
      canSwitch: true, state: 'approved', reason: '', farmerId: f.farmerId, shopId: f.farmerId,
      name: f.name || '', shopName: shop.name || f.name || '', certStatus: 1,
      shopStatus: 1, shopStatusText: '店铺正常营业',
      goodsCount: goods.length,
      onSaleCount: goods.filter(function (g) { return Number(g.status) === 1; }).length,
      pendingShipCount: orders.filter(function (o) { return Number(o.status) === 1; }).length,
      afterSaleCount: orders.filter(function (o) { return Number(o.status) === 5; }).length,
      settleableAmountFen: 0,
      paidAmountFen: 0,
      reversalAmountFen: 0,
      pendingSettlementCount: 0,
      lowStockCount: lowStock.length,
      stockAlertCount: lowStock.length,
      soldOutCount: lowStock.filter(function (g) { return Number(g.stock || 0) <= 0; }).length,
      lowStock: lowStock,
      todayOrderCount: todayOrders.length,
      todayViewCount: 0,
      unreadMessageCount: (d.messages || []).filter(function (m) {
        return m.scope === 'merchant' && !m.read;
      }).length,
      orderCount: orders.length,
      reviewCount: ownReviews.length,
      pendingReplyCount: ownReviews.filter(function (r) {
        return !String(r.replyContent || '').trim();
      }).length,
    });
  },
  /* ---------------- 商家代管（plans/009）：D1 只能发货 ---------------- *
   * 只在预览环境生效：真机上代管关系必须由服务端 merchant_members 裁决，
   * 本段只为「邀请码 → 兑换 → 列表出现 → 移除」这条界面链路可点。
   * 授权范围文案与服务端 mp.delegate.js 的 scopeText() 一致，别单独改。
   */
  /*
   * 店主视角的代管成员列表。
   * 之前缺这个路由，代管管理页 load() 直接进 catch → 整页 failed，
   * 看起来像「代管功能挂了」，其实是 mock 少了一个接口。
   * 字段与 server/src/routes/mp.delegate.js 的 GET /delegate/list 保持一致：
   * 店主返回 memberCount/maxMembers/canInvite/members，代管人返回 asDelegate + 店铺信息（不带成员）。
   */
  'GET /api/mp/merchant/delegate/list': function () {
    const d = load();
    const f = d.farmerSelf || {};
    const MAX_MEMBERS = 5;
    // mock 只有一个「我」：兑换过邀请码就当作当前人是代管人
    if (d.mockDelegate) {
      return ok({
        asDelegate: true,
        shopId: Number(f.farmerId || 0),
        shopName: d.mockDelegate.shopName || f.name || '',
        ownerName: d.mockDelegate.ownerName || f.name || '',
        role: 'deliver',
        bindTimeText: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
        scope: MOCK_DELEGATE_SCOPE,
        members: [],
      });
    }
    const members = (d.delegateMembers || []).map(function (m) {
      // 与服务端 maskName() 同口径：首字 + 星号，真名不出现在列表里
      const raw = String(m.nickname || '').trim();
      return {
        memberId: Number(m.memberId),
        nickname: !raw ? '微信用户' : (raw.length === 1 ? raw : raw.slice(0, 1) + new Array(Math.min(raw.length, 3)).join('*')),
        role: m.role || 'deliver',
        roleText: '仅发货',
        bindTime: Number(m.bindTime || 0),
        bindTimeText: util.formatTime(Number(m.bindTime || 0), 'YYYY-MM-DD HH:mm:ss'),
      };
    }).sort(function (a, b) { return b.bindTime - a.bindTime; });
    return ok({
      asDelegate: false,
      shopId: Number(f.farmerId || 0),
      memberCount: members.length,
      maxMembers: MAX_MEMBERS,
      canInvite: members.length < MAX_MEMBERS,
      scope: MOCK_DELEGATE_SCOPE,
      members: members,
    });
  },
  'POST /api/mp/merchant/delegate/invite': function () {
    const d = load();
    if (!d.delegateInvites) d.delegateInvites = [];
    if (!d.delegateMembers) d.delegateMembers = [];
    // 预览用短码拼装（真服务端是 crypto.randomBytes(16) 的 32 位十六进制）
    let code = '';
    for (let i = 0; i < 32; i += 1) code += '0123456789abcdef'[Math.floor(Math.random() * 16)];
    const expireAt = Date.now() + 24 * 3600 * 1000;
    d.delegateInvites.push({ code: code, expireAt: expireAt, usedAt: 0 });
    save();
    return ok({
      code: code,
      expireAt: expireAt,
      expireText: util.formatTime(expireAt, 'YYYY-MM-DD HH:mm:ss'),
      ttlHours: 24,
      memberCount: d.delegateMembers.length,
      maxMembers: 5,
      scope: MOCK_DELEGATE_SCOPE,
    });
  },
  'POST /api/mp/merchant/delegate/accept': function (q) {
    const d = load();
    if (!d.delegateInvites) d.delegateInvites = [];
    if (!d.delegateMembers) d.delegateMembers = [];
    const code = String(q.code || '').trim().toLowerCase();
    const inv = d.delegateInvites.filter(function (i) {
      return String(i.code) === code && !i.usedAt;
    })[0];
    if (!inv) return fail(40090, '邀请码无效或已被使用');
    if (Number(inv.expireAt) <= Date.now()) return fail(40091, '邀请码已过期，请让店主重新生成');
    inv.usedAt = Date.now();
    d.delegateMembers.push({
      memberId: (d.delegateMembers.length || 0) + 1,
      nickname: '家人' + d.delegateMembers.length,
      role: 'deliver',
      status: 1,
      bindTime: Date.now(),
    });
    /*
     * 预览用：mock 里只有一个「我」，无法区分店主/家人两种身份。
     * 兑换成功后把这个标记打开，context 就会返回 delegated ——
     * 于是「代管中」的卡片、发货台、退出代管都能真实点一遍。
     * 真服务端的判定看 merchant_members，与这个标记无关。
     */
    const f0 = d.farmerSelf || {};
    d.mockDelegate = { ownerName: f0.name || '', shopName: f0.name || '' };
    save();
    const f = d.farmerSelf || {};
    return ok({
      shopId: f.farmerId || 0,
      shopName: f.name || '',
      ownerName: f.name || '',
      role: 'deliver',
      delegated: true,
      bindTimeText: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
    });
  },
  'POST /api/mp/merchant/delegate/revoke': function (q) {
    const d = load();
    if (!d.delegateMembers) d.delegateMembers = [];
    if (q && q.memberId) {
      const before = d.delegateMembers.length;
      d.delegateMembers = d.delegateMembers.filter(function (m) {
        return Number(m.memberId) !== Number(q.memberId);
      });
      save();
      if (before === d.delegateMembers.length) return fail(40095, '代管人不存在或已移除');
      return ok({ revoked: 1, self: false, memberId: Number(q.memberId) });
    }
    delete d.mockDelegate;
    /*
     * 单人预览：mock 里「店主」和「家人」是同一个人，兑换时往 delegateMembers
     * 里 push 的那条其实就是自己。退出时如果不把它一起清掉，每跑一次就多一条，
     * 跑到第 5 次 canInvite 变 false，生成邀请码直接 40094 —— 看起来像功能坏了。
     * 真服务端是两个人两条记录，退出只删自己那条，语义一致。
     */
    if ((d.delegateMembers || []).length) d.delegateMembers.pop();
    save();
    return ok({ revoked: 1, self: true });
  },
  'GET /api/mp/merchant/reviews': function (q) {
    const d = load();
    const f = d.farmerSelf;
    const all = (d.reviews || []).filter(function (r) {
      return Number(r.farmerId) === Number(f.farmerId);
    }).sort(function (a, b) {
      return Number(b.sort || 0) - Number(a.sort || 0) || Number(b.id) - Number(a.id);
    });
    const pageNum = Math.max(1, Math.floor(Number(q.pageNum) || 1));
    const pageSize = Math.min(20, Math.max(1, Math.floor(Number(q.pageSize) || 10)));
    const start = (pageNum - 1) * pageSize;
    return ok({
      list: all.slice(start, start + pageSize).map(reviewView),
      total: all.length,
      pageNum: pageNum,
      pageSize: pageSize,
      hasMore: start + pageSize < all.length,
      pendingReply: all.filter(function (r) { return !String(r.replyContent || '').trim(); }).length,
    });
  },
  'POST /api/mp/merchant/review/reply': function (q) {
    const d = load();
    const f = d.farmerSelf;
    const review = (d.reviews || []).filter(function (r) {
      return Number(r.id) === Number(q.reviewId) && Number(r.farmerId) === Number(f.farmerId);
    })[0];
    if (!review) return fail(40004, '评价不存在');
    const text = String(q.content == null ? '' : q.content).trim().slice(0, 200);
    if (!text) return fail(40084, '请输入回复内容');
    review.replyContent = text;
    review.replyTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
    review.replyByName = f.name || '';
    save();
    return ok(reviewView(review));
  },
  'GET /api/mp/merchant/search': function (q) {
    const d = load();
    const f = d.farmerSelf;
    const keyword = String(q.keyword || '').trim().toLowerCase();
    const has = function (value) { return String(value || '').toLowerCase().indexOf(keyword) > -1; };
    const goods = (d.goods || []).filter(function (g) {
      return Number(g.farmerId) === Number(f.farmerId) && keyword &&
        (has(g.name) || has(g.goodsId));
    }).slice(0, 5);
    const orders = (d.orders || []).filter(function (o) {
      const items = (o.items || []).filter(function (it) {
        return Number(it.farmerId) === Number(f.farmerId);
      });
      return items.length && keyword && (
        has(o.orderNo) || has(o.receiverName) || has(o.receiverPhone) ||
        items.some(function (it) { return has(it.goodsName); })
      );
    }).slice(0, 5);
    const stText = { 0: '待付款', 1: '待发货', 2: '待收货', 3: '已完成', 4: '已取消', 5: '售后中', 6: '已退款' };
    const buyers = [];
    orders.forEach(function (o) {
      if (!has(o.receiverName) && !has(o.receiverPhone)) return;
      const key = String(o.userId || o.receiverPhone || o.orderNo);
      let buyer = buyers.filter(function (row) { return row.buyerKey === key; })[0];
      if (!buyer) {
        buyer = {
          buyerKey: key, nickname: o.receiverName || '买家',
          phoneMasked: String(o.receiverPhone || '').replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2'),
          orderCount: 0, latestOrderNo: o.orderNo, latestStatusText: stText[o.status] || '',
        };
        buyers.push(buyer);
      }
      buyer.orderCount += 1;
    });
    return ok({
      keyword: keyword,
      goods: goods.map(function (g) {
        return {
          goodsId: g.goodsId, name: g.name, priceFen: g.price, stock: g.stock,
          status: g.status, mainImage: g.mainImage, goodsType: Number(g.goodsType || 1),
        };
      }),
      orders: orders.map(function (o) {
        const items = (o.items || []).filter(function (it) {
          return Number(it.farmerId) === Number(f.farmerId);
        });
        return {
          orderNo: o.orderNo, status: o.status, statusText: stText[o.status] || '',
          goodsSummary: items.map(function (it) { return it.goodsName; }).join('、'),
          amountFen: items.reduce(function (s, it) { return s + Number(it.price || 0) * Number(it.qty || 0); }, 0),
          receiverName: o.receiverName, createTimeText: util.formatTime(o.createTime, 'YYYY-MM-DD HH:mm'),
        };
      }),
      buyers: buyers.slice(0, 5),
      total: goods.length + orders.length + buyers.length,
    });
  },
  'GET /api/mp/merchant/videos': function () {
    const d = load();
    const farmerId = Number(d.farmerSelf.farmerId);
    const list = (d.storyVideos || []).filter(function (video) {
      return Number(video.farmerId) === farmerId && video.status === 'ready' &&
        !!video.enabled && !!video.videoUrl;
    }).map(function (video) {
      const goods = (d.goods || []).filter(function (g) {
        return Number(g.goodsId) === Number(video.goodsId);
      })[0] || {};
      return Object.assign({}, video, {
        farmerName: d.farmerSelf.name || '',
        relatedGoods: goods.goodsId ? [{
          goodsId: goods.goodsId,
          name: goods.name || '',
          status: Number(goods.status || 0),
          mainImage: goods.mainImage || '',
          priceFen: Number(goods.price || 0),
        }] : [],
      });
    });
    return ok({ list: list, total: list.length, readOnly: true });
  },
  'GET /api/mp/merchant/goods/list': function (q) {
    const d = load();
    const f = d.farmerSelf;
    let list = (d.goods || []).filter(function (g) { return Number(g.farmerId) === Number(f.farmerId); });
    if (q.status !== undefined && q.status !== '' && q.status !== 'all') {
      list = list.filter(function (g) { return Number(g.status) === Number(q.status); });
    }
    if (q.stock === 'alert') {
      list = list.filter(function (g) {
        return Number(g.status) === 1 && Number(g.stock || 0) <= 5;
      }).sort(function (a, b) { return Number(a.stock || 0) - Number(b.stock || 0); });
    }
    return ok(paginate(list.map(function (g) {
      return {
        goodsId: g.goodsId, name: g.name, categoryKey: g.categoryKey,
        priceFen: g.price, stock: g.stock, status: g.status,
        mainImage: g.mainImage, goodsType: Number(g.goodsType || 1),
        licenseUrl: g.licenseUrl || '', soldCount: g.soldCount || 0,
      };
    }), q.pageNum, q.pageSize));
  },
  'GET /api/mp/merchant/goods/detail': function (q) {
    const d = load();
    const g = (d.goods || []).filter(function (x) {
      return Number(x.goodsId) === Number(q.goodsId) && Number(x.farmerId) === Number(d.farmerSelf.farmerId);
    })[0];
    if (!g) return fail(40004, '商品不存在');
    const media = [];
    if (g.videoUrl) {
      media.push({
        id: Number(g.videoMediaId || 0), type: 'video', role: 'product_video',
        url: g.videoUrl, posterUrl: g.videoPoster || '', status: 'ready', statusText: '可发布',
        errorMessage: '',
      });
    }
    const images = (g.images && g.images.length ? g.images : (g.mainImage ? [g.mainImage] : []));
    images.forEach(function (url, i) {
      media.push({
        id: 0, type: 'image', role: i === 0 ? 'cover' : 'gallery', url: url,
        posterUrl: '', status: 'ready', statusText: '可发布', errorMessage: '',
      });
    });
    return ok(Object.assign({}, g, {
      priceFen: g.price, mainImage: g.mainImage,
      description: g.desc || '', specs: g.specs || ['默认'],
      isOwnGoods: false, media: media,
      skus: (g.skus || []).map(function (s) { return { skuId: s.skuId, spec: s.specName, priceFen: s.price, stock: s.stock }; }),
    }));
  },
  'GET /api/mp/merchant/goods/options': function () {
    return ok({
      goodsTypes: [
        { key: 1, code: 'primary', name: '生鲜 / 初级农产品' },
        { key: 2, code: 'processed_food', name: '加工食品' },
        { key: 3, code: 'craft', name: '工艺品 / 手工作品' },
      ],
      licenseTypes: [
        { key: 'food_production', name: '食品生产许可证' },
        { key: 'food_workshop', name: '食品小作坊登记证' },
        { key: 'food_business', name: '食品经营许可证' },
      ],
      allowProcessedFood: true,
    });
  },
  'GET /api/mp/merchant/goods/qualification-context': function () {
    return ok({
      required: true,
      reusable: true,
      uploadAllowed: false,
      uploadRequired: false,
      acceptedTypes: ['food_production', 'food_workshop', 'food_business'],
      farmerQualificationId: 1,
      typeCode: 'food_workshop',
      typeLabel: '食品小作坊登记证',
      status: 'approved',
      validTo: '2030-12-31',
      qualifications: [{
        qualificationId: 1,
        typeCode: 'food_workshop',
        typeLabel: '食品小作坊登记证',
        certificateNo: '测****0001',
        status: 'approved',
        validTo: '2030-12-31',
      }],
    });
  },
  'POST /api/mp/merchant/goods/save': function (q) {
    const d = load();
    const f = d.farmerSelf;
    if (!q.name) return fail(40030, '请填写商品名称');
    if (Number(q.goodsType) === 2 && !q.licenseUrl && !q.farmerQualificationId) {
      return fail(40030, '该农户没有可复用资质，请上传食品加工资质');
    }
    if (q.id) {
      const g = (d.goods || []).filter(function (x) { return Number(x.goodsId) === Number(q.id); })[0];
      if (!g || Number(g.farmerId) !== Number(f.farmerId)) return fail(40004, '商品不存在');
      Object.assign(g, {
        name: q.name, categoryKey: q.categoryKey || g.categoryKey,
        price: Number(q.priceFen || g.price), stock: Number(q.stock || 0),
        goodsType: Number(q.goodsType || 1), licenseUrl: q.licenseUrl || '',
        licenseType: q.licenseType || '', licenseIssuer: q.licenseIssuer || '',
        mainImage: q.image || g.mainImage, images: q.images || g.images,
        videoUrl: q.videoUrl || '', videoPoster: q.videoPoster || '',
        videoMediaId: Number(q.videoMediaId || 0),
        desc: q.description || g.desc, specs: q.specs || g.specs,
        isCharity: 0, isHandmade: Number(q.goodsType) === 3 ? 1 : 0,
        tags: Number(q.goodsType) === 3 ? ['手作工艺', '产地直发'] : ['产地直发'],
      });
      save();
      return ok(g);
    }
    const id = (d.goods || []).reduce(function (m, x) { return Math.max(m, Number(x.goodsId) || 0); }, 0) + 1;
    const g = {
      goodsId: id, name: q.name, categoryKey: q.categoryKey || 'veg',
      farmerId: f.farmerId, farmerName: f.name || '', shopId: f.farmerId,
      price: Number(q.priceFen || 0), stock: Number(q.stock || 0),
      mainImage: q.image || '', images: q.images || [],
      videoUrl: q.videoUrl || '', videoPoster: q.videoPoster || '',
      videoMediaId: Number(q.videoMediaId || 0),
      goodsType: Number(q.goodsType || 1), licenseUrl: q.licenseUrl || '',
      licenseType: q.licenseType || '', licenseIssuer: q.licenseIssuer || '',
      desc: q.description || '', specs: q.specs || ['默认'], skus: [],
      status: 0, soldCount: 0, isCharity: 0, isHandmade: Number(q.goodsType) === 3 ? 1 : 0,
      tags: Number(q.goodsType) === 3 ? ['手作工艺', '产地直发'] : ['产地直发'],
    };
    d.goods.push(g);
    save();
    return ok(g);
  },
  'POST /api/mp/merchant/goods/status': function (q) {
    const d = load();
    const g = (d.goods || []).filter(function (x) { return Number(x.goodsId) === Number(q.goodsId); })[0];
    if (!g || Number(g.farmerId) !== Number(d.farmerSelf.farmerId)) return fail(40004, '商品不存在');
    if (Number(q.status) === 1 && Number(g.stock) <= 0) return fail(40030, '库存为 0，不能上架');
    if (Number(q.status) === 1 && Number(g.goodsType) === 2 && !g.licenseUrl && !q.farmerQualificationId) {
      return fail(40030, '加工食品缺少有效资质，不能上架');
    }
    g.status = Number(q.status) === 1 ? 1 : 0;
    save();
    return ok(g);
  },
  'GET /api/mp/merchant/order/list': function (q) {
    const d = load();
    let list = (d.orders || []).filter(function (o) {
      return (o.items || []).some(function (it) { return Number(it.farmerId) === Number(d.farmerSelf.farmerId); });
    });
    if (q.status !== undefined && q.status !== '' && q.status !== 'all') {
      list = list.filter(function (o) { return Number(o.status) === Number(q.status); });
    }
    const stText = { 0: '待付款', 1: '待发货', 2: '待收货', 3: '已完成', 4: '已取消', 5: '售后中', 6: '已退款' };
    return ok(paginate(list.map(function (o) {
      const items = (o.items || []).filter(function (it) { return Number(it.farmerId) === Number(d.farmerSelf.farmerId); });
      return {
        orderNo: o.orderNo, status: o.status, statusText: stText[o.status] || '',
        payAmount: items.reduce(function (s, it) { return s + it.price * it.qty; }, 0),
        createTime: o.createTime, createTimeText: util.formatTime(o.createTime, 'YYYY-MM-DD HH:mm'),
        receiverName: o.receiverName, receiverPhone: o.receiverPhone, receiverAddress: o.receiverAddress,
        express: o.express || null, items: items,
      };
    }), q.pageNum, q.pageSize));
  },
  'POST /api/mp/merchant/order/accept': function (q) {
    const d = load();
    const o = (d.orders || []).filter(function (x) { return x.orderNo === q.orderNo; })[0];
    if (!o) return fail(40403, '订单不存在');
    if (Number(o.status) !== 1) return fail(40006, '仅待发货订单可发货');
    if (!q.expressCompany || !q.expressNo) return fail(40002, '请填写快递公司和运单号');
    o.status = 2;
    o.shipTime = Date.now();
    o.express = { company: q.expressCompany, no: q.expressNo, traces: [] };
    save();
    return ok({ orderNo: o.orderNo, status: 2, statusText: '待收货', express: o.express });
  },
  'GET /api/mp/merchant/order/detail': function (q) {
    const d = load();
    const farmerId = Number(d.farmerSelf.farmerId);
    const o = (d.orders || []).filter(function (x) {
      return String(x.orderNo) === String(q.orderNo) &&
        (x.items || []).some(function (it) { return Number(it.farmerId) === farmerId; });
    })[0];
    if (!o) return fail(40403, '订单不存在');
    const items = (o.items || []).filter(function (it) { return Number(it.farmerId) === farmerId; });
    const whole = items.length === (o.items || []).length;
    const statusText = { 0: '待付款', 1: '待发货', 2: '待收货', 3: '已完成', 4: '已取消', 5: '售后中', 6: '已退款' };
    return ok({
      orderNo: o.orderNo, status: o.status, statusText: statusText[o.status] || '',
      createTime: o.createTime, createTimeText: util.formatTime(o.createTime, 'YYYY-MM-DD HH:mm'),
      payTimeText: o.payTime ? util.formatTime(o.payTime, 'YYYY-MM-DD HH:mm') : '',
      shipTimeText: o.shipTime ? util.formatTime(o.shipTime, 'YYYY-MM-DD HH:mm') : '',
      receiverName: o.receiverName, receiverPhone: o.receiverPhone, receiverAddress: o.receiverAddress,
      remark: o.remark || '', goodsAmountFen: items.reduce(function (s, it) { return s + it.price * it.qty; }, 0),
      orderPayAmountFen: whole ? Number(o.payAmount || o.goodsAmountFen || 0) : items.reduce(function (s, it) { return s + it.price * it.qty; }, 0),
      items: items.map(function (it) {
        return Object.assign({}, it, { priceFen: it.price, spec: it.spec || '默认' });
      }),
      express: o.express || null,
      refund: whole && o.refund ? {
        refundNo: o.refund.refundNo, reason: o.refund.reason || '', desc: o.refund.desc || '',
        amountFen: Number(o.refund.amount || 0), status: Number(o.refund.status || 0),
        applyTime: o.refund.applyTime || '', rejectReason: o.refund.rejectReason || '',
      } : null,
      canShip: Number(o.status) === 1 && whole, canAuditRefund: Number(o.status) === 5 && whole,
      needsSplit: !whole, statusLogs: o.statusLogs || [],
    });
  },
  'POST /api/mp/merchant/refund/approve': function (q) {
    const d = load();
    const o = (d.orders || []).filter(function (x) { return String(x.orderNo) === String(q.orderNo); })[0];
    if (!o) return fail(40403, '订单不存在');
    if (Number(o.status) !== 5) return fail(40904, '订单不在售后状态');
    o.status = 6;
    o.statusBeforeRefund = 0;
    if (o.refund) {
      o.refund.status = 3;
      o.refund.refundedAt = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
    }
    // 退款收回该单已发放的购物公益时长（幂等；未发放过则不产生记录）
    LOVE.reverseDurationForOrder(d, o);
    save();
    return routes['GET /api/mp/merchant/order/detail'](q);
  },
  'POST /api/mp/merchant/refund/reject': function (q) {
    const d = load();
    const o = (d.orders || []).filter(function (x) { return String(x.orderNo) === String(q.orderNo); })[0];
    if (!o) return fail(40403, '订单不存在');
    if (Number(o.status) !== 5) return fail(40904, '订单不在售后状态');
    if (!String(q.reason || '').trim()) return fail(40002, '请填写驳回原因');
    o.status = Number(o.statusBeforeRefund || 2);
    if (o.refund) {
      o.refund.status = 2;
      o.refund.rejectReason = String(q.reason).trim();
    }
    save();
    return routes['GET /api/mp/merchant/order/detail'](q);
  },
  'GET /api/mp/merchant/settlement/summary': function (q) {
    // QA 修复：与真实接口对齐，下发 total/hasMore 供客户端翻页
    return ok({
      pendingCount: 0, pendingAmountFen: 0, paidCount: 0, paidAmountFen: 0,
      reversalAmountFen: 0, list: [], total: 0, hasMore: false,
    });
  },
  'GET /api/mp/merchant/shop': function () {
    const d = load();
    const f = d.farmerSelf;
    const shop = (d.shops || []).filter(function (s) { return Number(s.shopId) === Number(f.farmerId); })[0] || {};
    return ok({
      shopId: Number(f.farmerId), farmerId: Number(f.farmerId), name: shop.name || f.name || '',
      logo: shop.logo || '', intro: shop.intro || f.story || '', phone: shop.phone || f.phone || '',
      address: shop.address || f.region || '', businessHours: shop.businessHours || '08:00-19:00',
      deliveryEnabled: Number(shop.deliveryEnabled === undefined ? 1 : shop.deliveryEnabled) === 1,
      deliveryFeeFen: Number(shop.deliveryFeeFen === undefined ? 300 : shop.deliveryFeeFen),
      freeDeliveryFen: Number(shop.freeDeliveryFen || 0),
      minOrderFen: Number(shop.minOrderFen || 0),
      fromTemplate: false,
      templateName: '',
      templateRegional: false,
      templateDisabled: false,
      status: Number(shop.status === undefined ? 1 : shop.status),
      statusText: Number(shop.status === undefined ? 1 : shop.status) === 1 ? '营业中' : '暂停营业',
      license: licenseViewOf(shop),
    });
  },
  'POST /api/mp/merchant/shop/save': function (q) {
    const d = load();
    const f = d.farmerSelf;
    if (!String(q.name || '').trim()) return fail(40002, '请填写店铺名称');
    let shop = (d.shops || []).filter(function (s) { return Number(s.shopId) === Number(f.farmerId); })[0];
    if (!shop) {
      shop = { shopId: Number(f.farmerId), farmerId: Number(f.farmerId), status: 1, deliveryEnabled: 1 };
      d.shops.push(shop);
    }
    shop.name = String(q.name).trim();
    shop.phone = String(q.phone || '');
    shop.address = String(q.address || '');
    shop.businessHours = String(q.businessHours || '');
    shop.intro = String(q.intro || '');
    shop.logo = String(q.logo || '');
    if (q.deliveryEnabled !== undefined) shop.deliveryEnabled = q.deliveryEnabled ? 1 : 0;
    if (q.deliveryFeeFen !== undefined) shop.deliveryFeeFen = Math.max(0, Number(q.deliveryFeeFen) || 0);
    if (q.freeDeliveryFen !== undefined) shop.freeDeliveryFen = Math.max(0, Number(q.freeDeliveryFen) || 0);
    if (q.minOrderFen !== undefined) shop.minOrderFen = Math.max(0, Number(q.minOrderFen) || 0);
    save();
    return routes['GET /api/mp/merchant/shop']();
  },
  'POST /api/mp/merchant/shop/license': function (q) {
    const d = load();
    const f = d.farmerSelf;
    let shop = (d.shops || []).filter(function (s) {
      return Number(s.shopId) === Number(f.farmerId);
    })[0];
    if (!shop) {
      shop = { shopId: Number(f.farmerId), farmerId: Number(f.farmerId), status: 1, deliveryEnabled: 1 };
      d.shops.push(shop);
    }
    const entityType = String(q.entityType || '');
    if (!entityType) return fail(40311, '请选择经营主体类型');
    const t = MOCK_ENTITY_TYPES.filter(function (x) { return x.key === entityType; })[0];
    if (!t) return fail(40311, '主体类型无效');
    // 与后端一致：豁免项只能由平台设置，商家不能自选
    if (!t.needLicense && shop.entityType !== 'individual') {
      return fail(40311, '「个人（自产农副产品直销）」需由平台核实后设置，不能自行选择');
    }
    if (t.needLicense) {
      const missing = [];
      if (!String(q.licenseNo || '').trim()) missing.push('统一社会信用代码');
      if (!String(q.licenseName || '').trim()) missing.push('证照主体名称');
      if (!String(q.licenseImg || '').trim()) missing.push('营业执照照片');
      if (!String(q.licenseExpire || '').trim()) missing.push('证照有效期');
      if (missing.length) return fail(40311, '请补全：' + missing.join('、'));
    }
    shop.entityType = entityType;
    shop.licenseNo = t.needLicense ? String(q.licenseNo || '').trim().toUpperCase() : '';
    shop.licenseName = t.needLicense ? String(q.licenseName || '').trim() : '';
    shop.licenseImg = t.needLicense ? String(q.licenseImg || '').trim() : '';
    shop.licenseExpire = t.needLicense ? String(q.licenseExpire || '').trim() : '';
    shop.licenseSubmitAt = Date.now();
    shop.licenseRejectReason = '';
    shop.licenseVerifiedAt = 0;
    save();
    return ok({ changed: true, license: licenseViewOf(shop) });
  },
  'GET /api/mp/farmer/following': function (q) {
    const d = load();
    const uid = (d.user || {}).userId || 1;
    const follows = (d.follows || [])
      .filter(function (x) { return Number(x.userId) === Number(uid); })
      .sort(function (a, b) { return (Number(b.id) || 0) - (Number(a.id) || 0); });
    const all = follows.map(function (x) {
      const f = (d.farmers || []).filter(function (row) {
        return Number(row.farmerId) === Number(x.farmerId) && Number(row.certStatus) === 1;
      })[0];
      if (!f) return null;
      const goods = (d.goods || []).filter(function (g) {
        return Number(g.farmerId) === Number(f.farmerId) && Number(g.status) === 1;
      });
      const prices = goods.map(function (g) { return Number(g.price) || 0; })
        .filter(function (p) { return p > 0; });
      const cover = (goods.filter(function (g) { return g.mainImage; })[0] || {}).mainImage || '';
      return {
        farmerId: Number(f.farmerId),
        name: f.name || '',
        region: f.regionFull || f.region || '',
        disabilityType: f.disabilityType || '',
        disabilityLevel: Number(f.disabilityLevel || 0),
        disabilityText: disabilityText(f.disabilityType, f.disabilityLevel),
        coverImage: cover,
        goodsCount: goods.length,
        minPriceFen: prices.length ? Math.min.apply(null, prices) : 0,
        followTime: Number(x.followTime || 0),
      };
    }).filter(Boolean);
    const pageSize = Math.min(50, Math.max(1, Number((q || {}).pageSize || (q || {}).limit) || 20));
    const page = paginate(all, (q || {}).pageNum, pageSize);
    page.hasMore = Number(page.pageNum) * Number(page.pageSize) < Number(page.total);
    return ok(page);
  },
  'GET /api/mp/farmer/recent-views': function (q) {
    const followed = routes['GET /api/mp/farmer/following']({
      pageNum: 1, pageSize: 50,
    }).data;
    const list = (followed.list || []).map(function (item, index) {
      return Object.assign({}, item, {
        viewCount: Math.max(1, 3 - index),
        viewedAt: Date.now() - index * 3600000,
        viewTimeText: util.formatTime(Date.now() - index * 3600000, 'YYYY-MM-DD HH:mm'),
      });
    });
    const pageSize = Math.min(50, Math.max(1, Number((q || {}).pageSize) || 20));
    const page = paginate(list, (q || {}).pageNum, pageSize);
    page.hasMore = Number(page.pageNum) * Number(page.pageSize) < Number(page.total);
    return ok(page);
  },
  'GET /api/mp/farmer/cert': function () {
    sweep();
    const d = load();
    const out = farmerCertPayload(d);
    /*
     * 认证通过后下发商家账号（设计稿 M60，2026-12-07）。
     * 与真实后端同口径：只在 certStatus===1 下发；只给未激活账号发码；
     * 不返回 password 等内部字段。
     */
    if (Number(out.certStatus) === 1) {
      out.merchant = {
        account: 'merchant_' + (d.farmerSelf && d.farmerSelf.farmerId || 1),
        name: out.name || '',
        unactivated: true,
        activateCode: '7K3P9W',
        activateExpireAt: Date.now() + 24 * 3600 * 1000,
        activateExpireText: util.formatTime
          ? util.formatTime(Date.now() + 24 * 3600 * 1000, 'YYYY-MM-DD HH:mm')
          : '',
      };
    }
    return ok(out);
  },
  'POST /api/mp/farmer/cert/submit': function (q) {
    const d = load();
    const f = d.farmerSelf;

    if (!q.name || !String(q.name).trim()) return fail(40030, '请填写农户姓名或称呼');
    if (!q.contactName || !String(q.contactName).trim()) return fail(40030, '请填写联系人姓名');
    if (!/^1[3-9]\d{9}$/.test(String(q.phone || '').trim())) return fail(40030, '请填写正确的联系手机号');
    if (!q.regionText) return fail(40030, '请选择所在地区');
    if (config.DISABILITY_TYPES.indexOf(q.disabilityType) < 0) return fail(40030, '请选择残疾类型');
    if (!(Number(q.disabilityLevel) >= 1 && Number(q.disabilityLevel) <= 4)) return fail(40030, '请选择残疾等级（1–4 级）');
    if (!q.agreed) return fail(40030, '请先阅读并同意《认证信息采集与使用授权》');

    const uploaded = q.materials || [];
    const uploadedKeys = uploaded.map(function (m) { return m.type; });
    const missing = config.FARMER_MATERIAL_TYPES.filter(function (t) {
      return t.required && uploadedKeys.indexOf(t.key) < 0;
    });
    if (missing.length) return fail(40030, '请上传' + missing[0].name);

    f.name = String(q.name).trim();
    f.contactName = String(q.contactName).trim();
    f.phone = String(q.phone).trim();
    f.region = q.region || [];
    f.regionText = q.regionText;
    f.disabilityType = q.disabilityType;
    f.disabilityLevel = Number(q.disabilityLevel);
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
      scope: 'merchant',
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
  'GET /api/mp/exposure/plans': function () {
    const prices = { day: 1990, week: 9900, month: 29900 };
    const list = Object.keys(prices).map(function (cycle) {
      const days = { day: 1, week: 7, month: 30 }[cycle];
      return {
        cycle: cycle, cycleText: cycle === 'day' ? '1 天' : cycle === 'week' ? '7 天' : '30 天',
        days: days, weight: 3, fen: prices[cycle],
        text: (prices[cycle] / 100).toFixed(2),
        loveCost: Math.round(prices[cycle] / 10),
      };
    });
    return ok({ list: list, weight: 3 });
  },
  'GET /api/mp/exposure/orders': function () {
    const d = load();
    const f = d.farmerSelf;
    const statusText = { 0: '待支付', 1: '待生效', 2: '生效中', 3: '已结束', 4: '已取消' };
    const list = (d.exposures || []).filter(function (x) {
      return x.ad && Number(x.farmerId) === Number(f.farmerId);
    }).map(function (x) {
      const days = { day: 1, week: 7, month: 30 }[x.cycle] || 1;
      return {
        orderNo: x.orderNo, weight: 3,
        status: x.status, statusText: statusText[x.status] || '',
        startText: x.startAt ? util.formatTime(x.startAt, 'YYYY-MM-DD') : '',
        endText: x.endAt ? util.formatTime(x.endAt, 'YYYY-MM-DD') : '',
        cycleText: days + ' 天',
        amountText: (Number(x.amountFen || 0) / 100).toFixed(2),
        payType: Number(x.payType || 2), loveCost: Number(x.loveCost || Math.round(Number(x.amountFen || 0) / 10)),
        viewCount: x.viewCount || 0, clickCount: x.clickCount || 0, auditNote: x.auditNote || '',
      };
    });
    return ok({ list: list, total: list.length });
  },
  'POST /api/mp/exposure/order': function (q) {
    const d = load();
    const f = d.farmerSelf;
    if (Number(f.certStatus) !== 1) return fail(40030, '认证通过后才能购买视频加热');
    const published = (d.storyVideos || []).some(function (video) {
      return Number(video.farmerId) === Number(f.farmerId) && video.status === 'ready' && video.enabled;
    });
    if (!published) return fail(40071, '请先发布至少一条视频');
    const days = { day: 1, week: 7, month: 30 }[q.cycle] || 1;
    if (!['day', 'week', 'month'].includes(q.cycle)) return fail(40071, '加热周期只能是天/周/月');
    const startAt = new Date(String(q.startDate) + 'T00:00:00').getTime();
    const endAt = startAt + days * 86400000 - 1;
    const conflict = (d.exposures || []).some(function (x) {
      return x.ad && Number(x.farmerId) === Number(f.farmerId) && [0, 1, 2].indexOf(Number(x.status)) > -1
        && !(Number(x.endAt) < startAt || Number(x.startAt) > endAt);
    });
    if (conflict) return fail(40072, '该商家已有时间重叠的视频加热订单');
    const id = (d.exposures || []).reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0) + 1;
    const prices = { day: 1990, week: 9900, month: 29900 };
    const row = {
      id: id, ad: true, farmerId: f.farmerId, shopName: f.name || '',
      slot: 0, orderNo: 'BH' + String(Date.now()).slice(-9),
      cycle: q.cycle, amountFen: prices[q.cycle],
      payType: 2,
      loveCost: Math.round(prices[q.cycle] / 10),
      status: 0, startAt: startAt, endAt: endAt, enabled: false,
      title: '', image: '', linkType: 'none', linkValue: '',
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
    const debit = LOVE.debit(d, {
      userId: Number((d.user || {}).userId || 1),
      type: 'exposure',
      bucket: 'welfare',
      amount: Number(row.loveCost || 0),
      refNo: row.orderNo,
      remark: '视频加热',
    });
    if (!debit) return fail(40072, '爱心值余额不足');
    row.status = Number(row.startAt) <= Date.now() ? 2 : 1;
    row.payTime = Date.now();
    row.enabled = row.status === 2;
    save();
    return ok({ orderNo: row.orderNo, status: row.status, statusText: row.status === 2 ? '生效中' : '待生效' });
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
  if (st === 1) return ['detail', 'cancel'];
  if (st === 2) return ['logistics', 'confirm', 'refund'];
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
    name: '快递配送',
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
  if (ft !== 2) return fail(40008, ft === 1 ? '自提已停用，请选择快递配送' : '请选择快递配送');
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

/** 订单履约视图（批次 4：全国快递；ft=1 旧自提单按历史兜底渲染） */
function fulfillView(o, d) {
  if (!isCommunity(o)) return null;
  const shop = findShop(d, o.shopId);
  const ft = Number(o.fulfillType);
  return {
    type: ft,
    typeName: ft === 2 ? '快递配送' : '到店自提',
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
  const actions = fulfillMpActions(o).slice();
  /*
   * 与服务端 rules.orderBrief 同口径：已收货且还有未评价商品时，
   * 订单列表也下发 review 动作，用户不必再进详情找评价入口。
   */
  if (everReceived(o) && !REVIEW_BLOCKED_STATUS[Number(o.status)]) {
    const reviewed = {};
    ((load().reviews) || []).forEach(function (r) {
      if (String(r.orderNo || '') !== String(o.orderNo || '')) return;
      reviewed[Number(r.goodsId) + ':' + Number(r.skuId)] = true;
    });
    const items = (o.items || []).map(function (it) {
      return Object.assign({}, it, {
        reviewed: !!reviewed[Number(it.goodsId) + ':' + Number(it.skuId)],
      });
    });
    if (reviewableOrder(o, items)) actions.push('review');
  }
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
    actions: actions,
    // 待付款倒计时截止时间（前端据此展示倒计时）
    expireAt: o.status === 0 ? o.createTime + config.const.ORDER_TIMEOUT_MS : null,
  };
}

/**
 * 评价准入唯一口径 —— 与服务端 server/src/rules.js 保持一致（双库同源）。
 * 评价与售后相互独立：申请售后会把 status 3 → 5，退款完成 → 6，
 * 因此不能用 status === 3 判断，只能看「是否曾经确认收货」。
 */
const REVIEW_BLOCKED_STATUS = { 0: true, 4: true };

function everReceived(o) {
  if (!o) return false;
  return Number(o.finishTime || 0) > 0 || Number(o.status) === 3;
}

function reviewableOrder(o, items) {
  if (!o || REVIEW_BLOCKED_STATUS[Number(o.status)]) return false;
  if (!everReceived(o)) return false;
  if (!items || !items.length) return false;
  return items.some(function (it) { return !it.reviewed; });
}

function orderDetail(o, d) {
  const reviewed = {};
  ((d && d.reviews) || []).forEach(function (r) {
    if (String(r.orderNo || '') === String(o.orderNo || '')) {
      reviewed[Number(r.goodsId) + ':' + Number(r.skuId)] = r;
    }
  });
  const items = (o.items || []).map(function (it) {
    const rv = reviewed[Number(it.goodsId) + ':' + Number(it.skuId)];
    return Object.assign({}, it, {
      goodsName: it.goodsName,
      reviewable: false,
      reviewed: !!rv,
      reviewId: rv ? Number(rv.id) : 0,
      reviewRating: rv ? Number(rv.rating) : 0,
      reviewContent: rv ? String(rv.content || '') : '',
      reviewReply: rv ? String(rv.replyContent || '') : '',
    });
  });
  const reviewable = reviewableOrder(o, items);
  const out = Object.assign(orderBrief(o), {
    totalAmount: o.totalAmount,
    freightAmount: o.freightAmount,
    deductFen: o.deductFen || 0,
    loveDeductFen: o.loveDeductFen || 0,
    loveDeductLove: o.loveDeductLove || 0,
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
          scenario: o.refund.scenario || '',
          scenarioText: o.refund.scenario === 'unreceived'
            ? '未收到货，仅退款'
            : o.refund.scenario === 'received'
              ? '已收到货，仅退款'
              : o.refund.scenario === 'cancelled'
                ? '未发货取消，自动退款'
                : '',
          statusText: o.refund.status === 3 ? '已退款' : '处理中',
          applyTime: o.refund.applyTime,
          finishTime: o.refund.finishTime || '',
        }
      : null,
    items: items,
    reviewable: reviewable,
    statusText: fulfillStatusText(o),
  });
  if (reviewable) out.actions = (out.actions || []).concat(['review']);
  return out;
}

/* ------------------------------------------------------------------ *
 * 入口
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * 农户侧派生数据
 * ------------------------------------------------------------------ */

/** 与 server/src/rules.js 的 disabilityText 同口径：「肢体残疾 + 2」→「肢体二级」 */
function disabilityText(type, level) {
  const base = String(type || '').replace(/残疾|障碍/g, '').trim() || '残疾';
  const n = Number(level || 0);
  const levels = ['一级', '二级', '三级', '四级'];
  if (n >= 1 && n <= 4) return base + levels[n - 1];
  return String(type || '').trim() || '';
}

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
/**
 * 单个农户的台账口径「累计增收」（问题5：与服务端 farmerFund 同口径）。
 *
 * 不再读 farmers[].incomeTotal 那个种子里写死的静态字段 ——
 * 否则离线演示会比真实后端多出一笔对不上账的数字。
 */
function farmerIncomeFenOf(d, farmerId) {
  const fid = Number(farmerId || 0);
  return (d.farmerIncome || [])
    .filter(function (r) { return Number(r.farmerId) === fid; })
    .reduce(function (s, r) { return s + Number(r.incomeFen || 0); }, 0);
}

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

/**
 * 每日暖心（批次 G / 1105 调整）：每天首次拉故事流 +2，连续每满 7 天再 +10。
 * 这一段之前没有落在 Mock 里，于是首页的到账横幅永远不出现，
 * giftBalance 恒为 0 —— 「每日暖心只能捐赠、不可换零钱」这条 2026-11-05 拍板的口径在演示里无从验证。
 * 返回形状与后端 story feed 的 stay 字段一致：{ granted, streakBonus }。
 */
function _awardDailyStay(d) {
  const userId = (d.user || {}).userId || 1;
  const today = util.formatTime(Date.now(), 'YYYY-MM-DD');
  const st = d.stayState || (d.stayState = {});
  if (st.lastDate === today) return { granted: false, amount: 0, streakBonus: 0 };
  const yesterday = util.formatTime(Date.now() - 86400000, 'YYYY-MM-DD');
  st.streak = (st.lastDate === yesterday ? Number(st.streak) || 0 : 0) + 1;
  st.lastDate = today;
  const bonus = st.streak % 7 === 0 ? 10 : 0;
  LOVE.credit(d, {
    userId: userId, type: 'daily_stay', refNo: 'STAY-' + today,
    amount: 2, remark: '今日打开故事流', silent: true,
  });
  if (bonus) {
    LOVE.credit(d, {
      userId: userId, type: 'daily_stay', refNo: 'STAY-BONUS-' + today,
      amount: bonus, remark: '连续 ' + st.streak + ' 天暖心奖励', silent: true,
    });
  }
  return { granted: true, amount: 2, streakBonus: bonus, streak: st.streak };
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
        nickname: LOVE.maskNickname(_careNickOf(d, x.userId)),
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
    // 谁关爱了 Ta：首页故事流和农户主页都读这里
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
    // 与 server 同口径：每日限关爱一次，但「关爱即关注」要补上
    if (!d.follows) d.follows = [];
    if (!d.follows.some(function (x) {
      return Number(x.userId) === Number(userId) && Number(x.farmerId) === farmerId;
    })) {
      d.follows.push({
        id: d.follows.reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0) + 1,
        userId: Number(userId), farmerId: farmerId, followTime: Date.now(),
      });
    }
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
    disabilityLevel: Number(f.disabilityLevel || 0),
    disabilityText: disabilityText(f.disabilityType, f.disabilityLevel),
    manageType: '',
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
    disabilityLevel: Number(f.disabilityLevel || 0),
    disabilityText: disabilityText(f.disabilityType, f.disabilityLevel),
    manageType: '',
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
    disabilityLevels: config.DISABILITY_LEVELS,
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
  if (!o || o.status !== 1) return fail(40006, '订单不存在或不是待发货状态');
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
