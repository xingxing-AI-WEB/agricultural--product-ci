/**
 * 服务配置（含极简 .env 读取，无第三方依赖）
 *
 * 存储驱动：
 *   DB_DRIVER=mysql  → MySQL 8（生产/联调默认）
 *   DB_DRIVER=json   → 单文件 JSON（离线演示 / 自动化测试，零依赖）
 */

const fs = require('fs');
const path = require('path');

const ENV_FILE = path.join(__dirname, '..', '.env');

function loadDotEnv() {
  if (!fs.existsSync(ENV_FILE)) return;
  const text = fs.readFileSync(ENV_FILE, 'utf8');
  text.split(/\r?\n/).forEach(function (line) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!m) return;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  });
}

loadDotEnv();

function int(v, def) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
}

const config = {
  /** 存储驱动：mysql | json */
  driver: (process.env.DB_DRIVER || 'mysql').toLowerCase(),

  mysql: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: int(process.env.DB_PORT, 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD === undefined ? '' : process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'xiangzhu_youxuan',
    connectionLimit: int(process.env.DB_POOL_SIZE, 10),
    maxIdle: int(process.env.DB_POOL_SIZE, 10),
    idleTimeout: 60000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    charset: 'utf8mb4',
    /** 金额/时间都用 BIGINT，避免时区与精度问题 */
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: false,
  },

  json: {
    dataDir: process.env.XZ_DATA_DIR || path.join(__dirname, '..', 'data'),
  },

  /**
   * 真实支付通道配置。默认 mock，生产必须在环境变量显式切换；
   * 密钥只从服务端环境/文件读取，绝不下发小程序。
   */
  payment: {
    mode: (process.env.XZ_PAY_MODE || (process.env.NODE_ENV === 'production' ? 'wechat' : 'mock')).toLowerCase(),
    provider: 'wechat',
    wechat: {
      mode: (process.env.WX_PAY_MODE || 'partner').toLowerCase(),
      spMchid: process.env.WX_PAY_SP_MCHID || '',
      spAppid: process.env.WX_PAY_SP_APPID || '',
      mchid: process.env.WX_PAY_MCHID || '',
      appid: process.env.WX_PAY_APPID || '',
      apiV3Key: process.env.WX_PAY_API_V3_KEY || '',
      merchantSerialNo: process.env.WX_PAY_MERCHANT_SERIAL_NO || '',
      merchantPrivateKeyPath: process.env.WX_PAY_MERCHANT_PRIVATE_KEY || '',
      publicKeyId: process.env.WX_PAY_PUBLIC_KEY_ID || '',
      publicKeyPath: process.env.WX_PAY_PUBLIC_KEY || '',
      notifyUrl: process.env.WX_PAY_NOTIFY_URL || '',
      refundNotifyUrl: process.env.WX_PAY_REFUND_NOTIFY_URL || '',
    },
  },

  envFile: ENV_FILE,
};

/**
 * ============================================================================
 * 社区电商转型业务参数（M2~M4 使用）
 * ----------------------------------------------------------------------------
 * 标记 HARDCODED v0.4：本期按《乡善集-社区电商转型产品修改文档》v0.4 的
 * 「建议值」直接开工，未抽成运营可配的配置表。后续要调整时改这里即可，
 * 接口与页面不要另写魔法数字。
 *
 * 金额一律「分」（BIGINT），比例一律 0~1 的小数，禁止浮点运算参与金额计算。
 * ============================================================================
 */
const BIZ = {
  /** 参数版本：改动后 +1，便于回溯线上当时生效的口径 */
  version: 'v0.4',

  // ---------------------------------------------------------------- LBS
  lbs: {
    /** 距离分层（米）：≤1km 优先、1~2km 次之、>2km 折叠 */
    nearM: 1000,
    midM: 2000,
    /** Geohash 粗筛精度：5 位约 4.9km×4.9km，取邻域做粗筛后 Haversine 精排 */
    geohashPrecision: 5,
    /** 定位授权被拒 / 取不到坐标时的兜底中心点（长沙岳麓，默认演示用） */
    fallbackLng: 112.948,
    fallbackLat: 28.171,
  },

  // ---------------------------------------------------------------- 履约（M3，批次 4：只剩全国快递）
  fulfill: {
    /** 履约方式：2 全国快递（0 保留给老农产物流路径；1 自提已下线，枚举值仅为防旧数据报错保留） */
    typeDelivery: 2,
    /** 快递基础运费（分）——店铺可覆盖 */
    deliveryFeeFen: 300,
    /** 满额包邮门槛（分），0 = 不设门槛；店铺可覆盖（默认满 49 元包邮） */
    freeDeliveryFen: 4900,
    /** 偏远地区：不参与满额包邮，另加偏远附加费 */
    remoteProvinces: ['新疆', '西藏', '内蒙古', '青海', '宁夏', '海南'],
    /** 偏远附加费（分），叠加在基础运费上 */
    remoteSurchargeFen: 800,
    /** 起送门槛（分），0 = 不限制 */
    minOrderFen: 0,
    /** 店铺平均备货时长（分钟），用于发货时效提示 */
    avgPrepareMin: 15,
  },

  // ---------------------------------------------------------------- 订单时效（1105 会议）
  order: {
    /** 发货后 N 天未确认收货 → 系统自动确认（默认 15 天） */
    autoConfirmDays: int(process.env.XZ_AUTO_CONFIRM_DAYS, 15),
    /** 确认收货后 N 天内可申请售后（默认 7 天） */
    afterSaleDays: int(process.env.XZ_AFTER_SALE_DAYS, 7),
  },

  // ---------------------------------------------------------------- 分销（M4）
  dist: {
    /**
     * 佣金比例不再有硬编码常量（T7 已删 commissionRate 0.05）：
     * 真实取值由结算配置层给出（promoterRateBp / commissionPoolRateBp），
     * 运营面板未配置时一律显示「未配置」，不允许服务端偷偷兜一个默认比例。
     */
    /** 计佣层级：本期固定 1，只有一级 */
    level: 1,
    /** 订单完成后再冻结 N 天才解冻（解冻时折算爱心值，防退款）；快照缺 T+N 时的兜底 */
    freezeDays: 7,
    /** 冻结天数 → 毫秒 */
    get freezeMs() { return this.freezeDays * 24 * 3600 * 1000; },
    /**
     * 推荐奖励比兜底（万分比，20%）：佣金池在「直接推广员 / 直属上级」之间拆分。
     * 两个比例互补，合计 100%（上级 20% → 本人 80%），由结算配置层校验。
     * 真实取值一律读结算配置的快照（selfShareRateBp / referrerRateBp），
     * 这里只用于老快照缺行级比例时兜底。
     */
    referrerRateBp: 2000,
  },

  // ---------------------------------------------------------------- 区域代理（只记账）
  agent: {
    /** 代理返点比例（占商品实付） */
    commissionRate: 0.02,
    /** 代理等级：1 省 / 2 市 / 3 区 */
    levelDistrict: 3,
    /** 入驻保证金（分）= 10000 元 */
    depositFen: 1000000,
    /** 入驻奖励（分）= 200 元 */
    entryBonusFen: 20000,
    /** 每单履约补贴（分）= 0.5 元 */
    fulfillBonusFen: 50,
    /** 结算周期（本期只记账，不打款） */
    settleCycle: 'T+1',
  },

  // ---------------------------------------------------------------- 平台与结算（M5 本期不做）
  platform: {
    /**
     * 平台技术服务费不再有硬编码默认费率（T7 已删 rate 0.06）：
     * 平台科目取值一律走结算配置层（platformRateBp + techFeeMode），
     * shops.platform_rate 仅作门店历史字段保留，不参与分账计算。
     */
    /** 记账台账是否启用（本期只落台账，不打款） */
    ledgerEnabled: true,
    /**
     * 资金通道：本期固定 pending（只记账）
     * 合规提示：平台代收再结算涉「二清」，需走微信电商收付通（需 ICP/EDI 许可证）
     */
    payChannel: 'pending',
    /**
     * 佣金现金出款开关：单轨口径下恒 false —— 佣金份额不发现金，
     * 解冻时折算爱心值；C 端与运营端均不渲染任何出款入口。
     *
     * 2026-10-27 客户二次确认定稿：「拿到的是爱心值，后续可以换成零钱，
     * 不是零钱和爱心值一起发」。所以推广员的现金出口只有一个 —— 爱心值「换零钱」，
     * 且那次出金是在兑换环节发生，不是这里的佣金打款（本开关永久 false，不会再打开）。
     */
    withdrawEnabled: false,
  },

  // ---------------------------------------------------------------- 分层枚举
  enums: {
    fulfillType: { PICKUP: 1, DELIVERY: 2 },
    orderStatus: {
      UNPAID: 0, TO_SHIP: 1, TO_RECEIVE: 2, DONE: 3, CANCELED: 4, AFTER_SALE: 5, REFUNDED: 6,
    },
    /** 佣金台账状态 */
    commissionStatus: { FROZEN: 0, WITHDRAWABLE: 1, SETTLED: 2, INVALID: 3 },
    /** 佣金类型 */
    commissionType: { DIST: 1, AGENT: 2, FULFILL_BONUS: 3, ENTRY_BONUS: 4, REFERRAL_BONUS: 5 },
    /** 门店状态：0 待审核 / 1 营业中 / 2 已驳回 / 3 已停业 */
    shopStatus: { PENDING: 0, OPEN: 1, REJECTED: 2, SUSPENDED: 3 },
    /** 店铺类型（4 原为「纯自提点」，批次 4 起仅作为历史类型值保留） */
    shopType: { FRUIT: 1, CONVENIENCE: 2, FARM_DIRECT: 3, PICKUP_ONLY: 4 },
    /** 区域代理状态：0 待审核 / 1 正常 / 2 停用 / 3 已解约 */
    agentStatus: { PENDING: 0, NORMAL: 1, DISABLED: 2, TERMINATED: 3 },
    /** 平台台账业务类型（biz_type 字符串枚举，用于筛选） */
    ledgerBizType: {
      ORDER_IN: 'order_in',           // 收单入账
      REFUND_OUT: 'refund_out',       // 退款出账
      PLATFORM_FEE: 'platform_fee',   // 平台技术服务费
      DIST_COMMISSION: 'dist_commission', // 分销佣金
      AGENT_BONUS: 'agent_bonus',     // 代理返点
      SHOP_SETTLE: 'shop_settle',     // 商家结算
      WITHDRAW: 'withdraw',           // 出款（历史枚举位，单轨下不再产生新记录）
      ADJUST: 'adjust',               // 人工冲正
    },
    /** 台账方向：1 入账 / -1 出账 */
    ledgerDirection: { IN: 1, OUT: -1 },
  },
};

config.BIZ = BIZ;

module.exports = config;
