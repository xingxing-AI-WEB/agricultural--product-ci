/**
 * 全局配置与业务常量
 * 单一数据源：所有页面 / 组件从这里取环境、阈值与状态机映射，禁止各自硬编码。
 */

/**
 * 运行环境
 * - 'mock'：走包内 Mock 数据层，**不连后端也能跑通全链路**（离线演示 / 视觉验收用）
 * - 'dev' ：连开发联调后端
 * - 'prod'：连生产 HTTPS 域名 https://xsj.xingxingjob.com
 *
 * 注意：dev 是可选的**本机局域网后端**配置；真机验收优先使用 prod。
 *   1) 模拟器 / 真机调试：微信开发者工具 → 详情 → 本地设置 → 勾选
 *      「不校验合法域名、web-view、TLS 及 HTTPS 证书」。
 *      裸 IP + HTTP 只在开发期能用，体验版/正式版一定发不出请求（见第 3 条）。
 *   2) 手机和电脑必须连同一 Wi-Fi；电脑 DHCP 地址变化后同步修改 DEV_LAN_HOST。
 *   3) 上线前必须走 prod：微信只放行 HTTPS、且已在公众平台
 *      「开发 → 开发设置 → 服务器域名」里配置过的 request 合法域名，裸 IP 不行。
 *   4) 纯离线演示把 ENV 改回 'mock' 即可，无需改其他代码。
 */
const ENV = 'prod';

/** 当前电脑 WLAN 地址；只用于同网段手机真机调试。 */
const DEV_LAN_HOST = '192.168.0.19';

/**
 * 体验版没有微信支付时开启服务端模拟支付。
 * 正式发布前必须改回 false；接口仍连接线上 HTTPS。
 * 2026-11-18：真实微信支付已接通，关闭体验模拟支付，否则提交订单不会拉起收银台。
 */
const EXPERIENCE_MODE = false;

const BASE_URL = {
  dev: 'http://' + DEV_LAN_HOST + ':8080',
  prod: 'https://xsj.xingxingjob.com',
};

const config = {
  version: '1.0.10',
  env: ENV,
  baseUrl: BASE_URL[ENV] || '',

  // Mock 数据层开关（真实联调时置为 false）
  mock: {
    enable: ENV === 'mock',
    minDelay: 160,
    maxDelay: 420,
    /**
     * 演示支付：为 true 时不调起 wx.requestPayment，直接调服务端 order/pay。
     * 服务端接入微信支付（prepay_id + 签名 + 回调）后置为 false，
     * 走 wx.requestPayment 分支（见 pages/order-confirm/index.js 的 mockPayOrRealPay）。
     */
    pay: ENV !== 'prod' || EXPERIENCE_MODE,
  },
  experienceLogin: EXPERIENCE_MODE,

  request: {
    timeout: 15000,
    pageSize: 10,
    maxPageSize: 100,
  },
};

/** 业务常量（口径写死，两端一致） */
config.const = {
  // 待付款 15 分钟超时自动取消并释放库存（Q5）
  ORDER_TIMEOUT_MS: 15 * 60 * 1000,

  // 购物车单 SKU 数量上限
  MAX_CART_QTY: 99,

  // 爱心值：不再按「每完成 1 单 +1」计数（旧口径已废止）。
  // 现行口径见 config.LOVE：佣金解冻时按金额 × 汇率折算，数据源 /api/mp/love/summary。

  // 搜索历史条数上限
  SEARCH_HISTORY_MAX: 10,

  // ---------- v0.4 社区电商（M3 履约） ----------
  /** 履约方式（批次 4：只剩全国快递，fulfillType=2；1 为历史自提值，业务不再认） */
  FULFILL: {
    DELIVERY: 2,
  },
  /** 履约方式文案（1 仅作历史订单兜底渲染） */
  FULFILL_TEXT: {
    1: '到店自提',
    2: '快递配送',
  },
  /** 满额包邮门槛（分） */
  FREE_DELIVERY_FEN: 4900,
  /** 偏远地区：不参与包邮，另加附加费 */
  REMOTE_PROVINCES: ['新疆', '西藏', '内蒙古', '青海', '宁夏', '海南'],
  REMOTE_SURCHARGE_FEN: 800,

  /* ---------------- v0.4 M4 一级分销（口径与后端 server/src/config.js 一致） ---------------- */
  /* ---------------- 分销（M4）----------------
   * 口径与后端一致（单轨）：佣金不发现金，解冻后按汇率折算为爱心值。
   * 佣金比例没有前端常量：一律读 GET /api/mp/settlement/params（运营端配置），
   * 未配置时服务端返回 null，页面显示「未配置」而不是兜一个默认比例。
   */
  DIST: {
    LEVEL: 1,               // 只做一级
    FREEZE_DAYS: 7,         // 快照缺 T+N 时的兜底（真实值以快照为准）
    CODE_LENGTH: 6,
  },

  /** 佣金状态（status 1 = 解冻，此后按汇率转爱心值，不发现金） */
  COMMISSION_STATUS: {
    0: { text: '冻结中', tone: 'amber' },
    1: { text: '已解冻', tone: 'green' },
    2: { text: '已结算', tone: 'ink' },
    3: { text: '已失效', tone: 'ink3' },
  },

  /** 佣金池份额角色：直接推广员的份额 / 直属上级的推荐奖励（只此一层） */
  COMMISSION_SHARE_ROLE: {
    self: '推广份额',
    upline: '推荐奖励',
  },

  COMMISSION_TYPE_LABEL: {
    1: '分销佣金',
    // 2 区域代理佣金已下线：历史数据由后端硬过滤，C 端不再展示
    3: '发货补贴',
    4: '入驻奖励',
    5: '拉新奖励',
  },
};

/* ==================================================================
 * 故事流视频通道（原型 v2 首页分镜）
 *
 * 现状：农户还没有竖版视频，首页用「商品主图 + 字幕 + 分段进度」做出分镜感。
 * 通道已打通（后端 farmers.video_url / video_poster / video_duration_sec →
 * GET /api/mp/story/feed 的 videoUrl / videoPoster / videoDurationSec），
 * 只是把开关关着：
 *
 *   - enabled=false（默认）：即使接口给了视频也不播，仍按主图渲染。
 *   - 客户给了竖版视频、运营端把地址填进农户档案后，**改这一行 true 重新发版**即可，
 *     页面结构 / 状态机 / 进度条都不用再动。
 *
 * 为什么做成开关而不是「有视频就播」：素材是陆续来的，一条视频出问题
 * （格式 / 审核 / 首帧黑屏）时，运营端只能下架整条故事；有开关就能整体关掉，
 * 不至于让首页变成黑屏合集。
 * ================================================================== */
config.STORY_VIDEO = {
  // 2026-10-29：4 条真实残疾人故事视频已从运营端上传并通过验证，开关正式打开
  enabled: true,
  /**
   * 起播默认开启声音（2026-11-12 客户要求）：进入故事页直接有声播放，
   * 右上角保留「静音」开关，用户可随时手动静音。
   * 注意：静音状态只在本次页面生命周期内有效，重新进入故事页会恢复为有声。
   */
  muted: false,
  /** 视频播完自动切下一条（像短视频那样），关了就一直停在最后一句，等用户自己点跳过 */
  autoNext: true,
};

/* ==================================================================
 * 爱心值（单轨口径：推广员唯一可变现资产）
 * 口径与后端 server/src/loveValue.js 一致：
 *   爱心值 = round2(金额分 × 汇率 ÷ 100)，保留两位小数；汇率由运营端配置（默认 10，即 1 元 = 10 爱心值）
 *   兑换（换零钱）批次 3 已接真实接口：1 元 = 10 爱心值，最低起兑 1 元
 * ================================================================== */
config.LOVE = {
  PAGE_SIZE: 10,
  /**
   * 兑换入口是否仍是占位
   *
   * 批次 3 接口已落地，这里必须是 false —— 留着 true 会让「兑换」按钮永远弹「即将开放」，
   * 而真实接口就在旁边没人调。要临时停兑请改运营端配置的 exchangeEnabled，
   * 页面会读 summary.exchangeEnabled 自动回到占位提示（不靠这个开关）。
   */
  EXCHANGE_PLACEHOLDER: false,
  EXCHANGE_TIP: '兑换功能即将开放，届时可换零钱或捐给助残项目',
  /**
   * 兑换页参数兜底
   *
   * 起兑额与单笔上限一律以 /api/mp/love/summary 下发的为准（运营端可改），
   * 这里的值只在接口还没返回时用于渲染「最少兑 X 元」的文案，不参与任何校验。
   */
  EXCHANGE_MIN_FEN: 100,
  EXCHANGE_MAX_FEN: 0,
  /** 流水来源/去向类型（与后端 love_transactions.type 枚举一一对应） */
  TYPES: {
    /*
     * C 端文案一律不说「佣金」：原型 v2 的红线是「卖货人端全站不得出现
     * 佣金 / 返利 / 代理 / 上级 / 下级 / 团队 / 层级 / 下线」。
     * 运营端台账仍叫「佣金」（内部对账口径），两端文案分开。
     */
    commission: { text: '卖货回馈', desc: '订单确认收货后解冻折算', tone: 'green' },
    referral: { text: '推荐奖励', desc: '你推荐的人成交后折算', tone: 'green' },
    // 自购抵扣不再折算爱心值（2026-10-27 拍板）：抵扣已用现金给过，新订单不会产生这类流水，
    // 这条文案只服务历史流水的展示，别写成「同额折算」误导用户以为还能再拿一份
    self_deduct: { text: '历史自购抵扣', desc: '旧版遗留记录，新订单不再产生', tone: 'amber' },
    // 买货赠送 2026-11-02 下线：不再新增，文案只服务历史流水展示
    buy_bonus: { text: '购货赠送', desc: '历史买货赠送（已下线，新订单不再赠送）', tone: 'amber' },
    // 批次 G：每日暖心（每日暖心积分不可换零钱，只能捐赠/公益时长）
    // 首单奖励 2026-11-03 客户拍板下线：后端不再发放，这里删掉文案映射 ——
    // 万一历史库里有存量流水，会回落到「未知来源」兜底文案，而不是误展示成有效奖励
    daily_stay: { text: '每日暖心', desc: '每天打开故事流获得，可捐赠出去', tone: 'gold' },
    exchange: { text: '换零钱', desc: '兑换零钱（1 元 = 10 爱心值）', tone: 'ink' },
    // 兑换被拒时退回：与「换零钱」成对出现，用户能看懂一扣一退
    exchange_refund: { text: '换零钱退回', desc: '兑换未通过，爱心值已退回', tone: 'ink' },
    // 退款回收：客户 2026-10-26 拍板，退款时把已发放的爱心值收回（追加支出流水，不改历史）
    refund_reverse: { text: '退款收回', desc: '订单退款，已发放的爱心值收回', tone: 'ink' },
    // 爱心捐赠（F 批次）：即时扣减、不可撤回，与兑换单「可拒退回」的本质区别
    donate: { text: '爱心捐赠', desc: '捐给助残项目，感谢你的善意', tone: 'ink' },
    // 公益时长：2026-11-12 起改为购物自动发放 + 运营发放，不再用爱心值兑换；
    // 这条只服务历史「爱心值兑换公益时长」流水的展示，对外统一叫「公益时长」
    duration: { text: '公益时长', desc: '历史兑换记录（现改为购物自动发放）', tone: 'ink' },
    order_deduct: { text: '购物抵扣', desc: '下单使用可兑爱心值抵扣货款', tone: 'ink' },
    order_deduct_refund: { text: '购物抵扣退回', desc: '订单取消或退款，抵扣爱心值已退回', tone: 'green' },
  },
  /** 方向：1 收入 / -1 支出（与 server/src/loveValue.js 的 DIRECTION 同值，无负数冲正） */
  DIRECTION: { IN: 1, OUT: -1 },
  DIRECTION_TEXT: { 1: '收入', '-1': '支出' },
};


/** 商品分类只认服务端 /api/mp/category/list，客户端不再保留第二份静态分类树。 */

/** 订单状态机（单一映射，两端共用） */
config.ORDER_STATUS = {
  0: { text: '待付款', tone: 'amber', mpActions: ['pay', 'cancel'] },
  1: { text: '待发货', tone: 'green', mpActions: ['detail'] },
  2: { text: '待收货', tone: 'green', mpActions: ['logistics', 'confirm'] },
  3: { text: '已完成', tone: 'ink', mpActions: ['detail', 'refund'] },
  4: { text: '已取消', tone: 'ink3', mpActions: ['detail'] },
  5: { text: '售后中', tone: 'amber', mpActions: ['detail'] },
  6: { text: '已退款', tone: 'ink3', mpActions: ['detail'] },
};

/** 订单 Tab（订单列表页） */
config.ORDER_TABS = [
  { key: 'all', name: '全部' },
  { key: 'pay', name: '待付款' },
  { key: 'ship', name: '待发货' },
  { key: 'receive', name: '待收货' },
  { key: 'done', name: '已完成' },
  { key: 'refund', name: '售后' },
];

/** tab 状态键 → 订单状态码 */
config.TAB_STATUS_MAP = {
  all: null,
  pay: 0,
  ship: 1,
  receive: 2,
  done: 3,
  refund: 5,
};

/** 「我的」页订单入口（除“全部订单”外均带数量角标） */
config.MINE_ORDER_ENTRIES = [
  { key: 'pay', name: '待付款', icon: 'wallet' },
  { key: 'ship', name: '待发货', icon: 'box' },
  { key: 'receive', name: '待收货', icon: 'truck' },
  { key: 'done', name: '已完成', icon: 'check-circle' },
  { key: 'refund', name: '售后', icon: 'file-text' },
  { key: 'all', name: '全部订单', icon: 'file-text' },
];

/** 退款原因（仅退款，Q15；设计稿 M38 口径） */
config.REFUND_REASONS = [
  '未收到货',
  '快递长时间未送达',
  '与商家协商一致',
  '商品信息描述不符',
  '其他',
];

/* ==================================================================
 * 农户侧（助残农户端，M8）
 * 口径与运营端 admin-web 保持一致：CERT_STATUS / 残疾类型 / 经营类型 /
 * 认证材料 24h 内删除（主文档 Q8 · 合规 C-1）。
 * ================================================================== */

/** 农户认证状态（0 待审核 / 1 已认证 / 2 已驳回），与运营端 CERT_STATUS 同源 */
config.FARMER_CERT_STATUS = {
  0: { text: '待审核', tone: 'amber', desc: '材料已提交，运营会在 1 个工作日内完成审核' },
  1: { text: '已认证', tone: 'green', desc: '认证已通过，商品可正常上架销售' },
  2: { text: '已驳回', tone: 'red', desc: '认证未通过，请根据驳回原因补充材料后重新提交' },
};

/** 尚未提交入驻申请（certStatus = -1）的展示口径 */
config.FARMER_CERT_NONE = {
  text: '未入驻',
  tone: 'ink3',
  desc: '完成助残农户认证后即可经营店铺、上架商品并处理订单售后',
};

/** 残疾类型（对齐运营端字典；前端仅展示类型，禁止展示证件号） */
config.DISABILITY_TYPES = ['肢体残疾', '听力障碍', '言语残疾', '视力残疾'];

/** 残疾等级 1–4（1 级最重），与运营端 DISABILITY_LEVELS 同源 */
config.DISABILITY_LEVELS = ['1级', '2级', '3级', '4级'];

/** 经营类型已于 2026-11-06 删除；保留空数组只为兼容仍引用它的旧代码 */
config.MANAGE_TYPES = [];

/**
 * 认证材料类型（最小必要采集）
 * required 为必传项；desc 为合规告知文案，需在提交页原样展示。
 */
config.FARMER_MATERIAL_TYPES = [
  { key: 'id_card_front', name: '身份证正面', required: true, desc: '仅用于身份核验，认证通过后 24 小时内自动删除' },
  { key: 'id_card_back', name: '身份证反面', required: true, desc: '仅用于身份核验，认证通过后 24 小时内自动删除' },
  { key: 'disability_card', name: '残疾人证', required: true, desc: '仅用于助残身份核验，通过后 24 小时内自动删除' },
  { key: 'food_license', name: '食品加工资质', required: false, desc: '有食品生产许可证、小作坊登记证或食品经营许可证时上传；审核后可被商品复用' },
  { key: 'village_proof', name: '村委会证明', required: false, desc: '个体农户可补充上传，由运营人工核验' },
  { key: 'gov_recommend', name: '政府推荐文件', required: false, desc: '无执照时可作为补充材料，由运营人工核验' },
  { key: 'farm_photo', name: '种植养殖 / 制作实拍', required: false, desc: '选填，用于商品主图与农户故事素材' },
];

/** 认证材料保留时长（与运营端 MATERIAL_RETENTION_MS 一致，合规 C-1） */
config.FARMER_MATERIAL_RETENTION_MS = 24 * 60 * 60 * 1000;

/** 农户收益账单：T+1 人工结算、只读展示、不支持自助结款（Q12） */
config.FARMER_INCOME_STATUS = {
  0: { text: '待结算', tone: 'amber' },
  1: { text: '已结算', tone: 'green' },
};

config.FARMER = {
  /** 收益账单分页大小 */
  INCOME_PAGE_SIZE: 10,
  /*
   * 农户到手比例不再有前端常量：口径 = 该行命中的「供货方科目」比例，
   * 由运营端分账配置决定，页面如需展示走 GET /api/mp/settlement/params。
   */
  /** 结算周期文案 */
  SETTLE_TEXT: '次日人工打款',
};

module.exports = config;
