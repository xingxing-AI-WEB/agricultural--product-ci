/**
 * 全局配置与业务常量
 * 单一数据源：所有页面 / 组件从这里取环境、阈值与状态机映射，禁止各自硬编码。
 */

/**
 * 运行环境
 * - 'mock'：走包内 Mock 数据层，**不连后端也能跑通全链路**（离线演示 / 视觉验收用）
 * - 'dev' ：连已部署的云服务器后端（当前 http://8.140.54.21，nginx 反代到本机 8080）
 * - 'prod'：连生产后端（HTTPS 备案域名，配置见 server/scripts/nginx.conf.example）
 *
 * 注意：dev 现在指向**服务器**，不再是本机后端。
 *   1) 模拟器 / 预览 / 真机调试：微信开发者工具 → 详情 → 本地设置 → 勾选
 *      「不校验合法域名、web-view、TLS 及 HTTPS 证书」。
 *      裸 IP + HTTP 只在开发期能用，体验版/正式版一定发不出请求（见第 3 条）。
 *   2) 本地联调想连自己机器的后端时，把 dev 改回 'http://127.0.0.1:8080'
 *      并在 server/ 下 `node src/app.js`。
 *   3) 上线前必须走 prod：微信只放行 HTTPS、且已在公众平台
 *      「开发 → 开发设置 → 服务器域名」里配置过的 request 合法域名，裸 IP 不行。
 *   4) 纯离线演示把 ENV 改回 'mock' 即可，无需改其他代码。
 */
const ENV = 'dev';

const BASE_URL = {
  // 云服务器：nginx 监听 80，反代到服务器本机的 127.0.0.1:8080。
  // 8080 未对公网开放（安全组未放行），小程序端必须走 80，别写成 :8080。
  // 本地联调时改成 http://127.0.0.1:8080（开发者工具需勾选「不校验合法域名」）
  // ⚠️ 当前为本地联调模式（2026-10-30）：本机 8080 已跑最新代码（含勋章/定向捐）；
  //    云服务器 8.140.54.21 还是旧版，story/feed 会 404，部署最新代码后再切回来。
  // 真机调试：127.0.0.1 在手机上指向手机自己，必须用电脑局域网 IP
  //（手机热点模式时改成电脑热点网段的 IP，如 http://192.168.43.83:8080）。
  // 当前为真机调试（2026-11-03 下午）：电脑（WLAN）局域网 IP 192.168.0.11，手机与电脑同一 WiFi。
  // 模拟器/工具联调访问本机局域网 IP 同样可达；DHCP 重新分配后需重新 ipconfig 核对。
  dev: 'http://192.168.0.11:8080',
  prod: 'https://api.xiangzhu-youxuan.example.com',
};

const config = {
  version: '1.0.0',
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
    pay: true,
  },

  request: {
    timeout: 15000,
    pageSize: 10,
    maxPageSize: 50,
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

  // ---------- v0.4 社区电商（M2~M4） ----------
  /** 定位降级时展示的默认城市（与后端 config.BIZ.lbs 兜底坐标同区域：长沙岳麓） */
  defaultCity: '长沙',

  /** LBS 距离分层（米）——与后端 geo.js 完全一致，前端只做展示不做判定 */
  LBS_NEAR_M: 1000,
  LBS_MID_M: 2000,
  /** 「附近好店」默认搜索半径 */
  LBS_RADIUS_M: 2000,
  /** 门店列表默认展示上限 */
  SHOP_LIST_LIMIT: 30,

  /** 履约方式（批次 4：只剩全国快递，fulfillType=2；1 为历史自提值，业务不再认） */
  FULFILL: {
    DELIVERY: 2,
  },
  /** 履约方式文案（1 仅作历史订单兜底渲染） */
  FULFILL_TEXT: {
    1: '到店自提',
    2: '全国快递',
  },
  /** 履约图标（用现有图标体系，不引入新资源） */
  FULFILL_ICON: {
    1: 'store',
    2: 'truck',
  },
  /** 全国快递默认参数（实际以店铺配置为准，这里只做展示兜底） */
  DELIVERY_FEE_FEN: 300,
  /** 满额包邮门槛（分） */
  FREE_DELIVERY_FEN: 4900,
  /** 偏远地区：不参与包邮，另加附加费 */
  REMOTE_PROVINCES: ['新疆', '西藏', '内蒙古', '青海', '宁夏', '海南'],
  REMOTE_SURCHARGE_FEN: 800,

  /** 门店状态 */
  SHOP_STATUS: {
    0: { text: '待审核', tone: 'amber' },
    1: { text: '营业中', tone: 'green' },
    2: { text: '暂停营业', tone: 'ink3' },
    3: { text: '已闭店', tone: 'ink3' },
  },

  /** 门店类型文案 */
  SHOP_TYPE_LABEL: {
    1: '社区水果店',
    2: '便利店',
    3: '农场直供点',
    4: '直供服务点',
  },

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
    2: '区域代理佣金',
    3: '履约补贴',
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
  /** 起播默认静音：故事流是打开小程序的第一屏，突然出声会吓到人，也让用户不敢在地铁里点开 */
  muted: true,
  /** 视频播完自动切下一条（像短视频那样），关了就一直停在最后一句，等用户自己点跳过 */
  autoNext: true,
};

/* ==================================================================
 * 爱心值（单轨口径：推广员唯一可变现资产）
 * 口径与后端 server/src/loveValue.js 一致：
 *   爱心值 = round(金额分 × 汇率 ÷ 100)，汇率由运营端配置（默认 10，即 1 元 = 10 爱心值）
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
    self_deduct: { text: '自购抵扣', desc: '历史自购订单的抵扣额折算（新订单不再折算）', tone: 'amber' },
    // 买货赠送 2026-11-02 下线：不再新增，文案只服务历史流水展示
    buy_bonus: { text: '购货赠送', desc: '历史买货赠送（已下线，新订单不再赠送）', tone: 'amber' },
    // 批次 G：每日暖心（每日暖心积分不可换零钱，只能捐赠/公益时长）
    // 首单奖励 2026-11-03 客户拍板下线：后端不再发放，这里删掉文案映射 ——
    // 万一历史库里有存量流水，会回落到「未知来源」兜底文案，而不是误展示成有效奖励
    daily_stay: { text: '每日暖心', desc: '每天打开故事流获得，仅可用于捐赠', tone: 'gold' },
    exchange: { text: '换零钱', desc: '兑换零钱（1 元 = 10 爱心值）', tone: 'ink' },
    // 兑换被拒时退回：与「换零钱」成对出现，用户能看懂一扣一退
    exchange_refund: { text: '换零钱退回', desc: '兑换未通过，爱心值已退回', tone: 'ink' },
    // 退款回收：客户 2026-10-26 拍板，退款时把已发放的爱心值收回（追加支出流水，不改历史）
    refund_reverse: { text: '退款收回', desc: '订单退款，已发放的爱心值收回', tone: 'ink' },
    // 爱心捐赠（F 批次）：即时扣减、不可撤回，与兑换单「可拒退回」的本质区别
    donate: { text: '爱心捐赠', desc: '捐给助残项目，感谢你的善意', tone: 'ink' },
    // 公益时长（F 批次）：人工审核发放，通过时才扣（拒绝不扣），对外不叫「志愿时长」
    duration: { text: '公益时长', desc: '兑换公益时长，人工审核后发放', tone: 'ink' },
  },
  /** 方向：1 收入 / -1 支出（与 server/src/loveValue.js 的 DIRECTION 同值，无负数冲正） */
  DIRECTION: { IN: 1, OUT: -1 },
  DIRECTION_TEXT: { 1: '收入', '-1': '支出' },
};


/** 一级分类（7 类，Q14 不做二级） */
config.CATEGORIES = [
  { categoryKey: 'veg', name: '时令蔬菜', icon: 'cat-veg', iconColor: 'green', bg: '#E4F1E9' },
  { categoryKey: 'fruit', name: '新鲜水果', icon: 'cat-fruit', iconColor: 'amber600', bg: '#FBEEE0' },
  { categoryKey: 'grain', name: '生态粮油', icon: 'cat-grain', iconColor: 'brown', bg: '#EFEBDD' },
  { categoryKey: 'egg', name: '散养禽蛋', icon: 'cat-egg', iconColor: 'amber700', bg: '#FBEEDD' },
  { categoryKey: 'dry', name: '山野干货', icon: 'cat-dry', iconColor: 'gray', bg: '#EDE9DE' },
  { categoryKey: 'honey', name: '天然蜂蜜', icon: 'cat-honey', iconColor: 'honey', bg: '#FDF3DC' },
  { categoryKey: 'hand', name: '竹编手作', icon: 'cat-hand', iconColor: 'brown2', bg: '#EFE9DC' },
];

/** 订单状态机（单一映射，两端共用） */
config.ORDER_STATUS = {
  0: { text: '待付款', tone: 'amber', mpActions: ['pay', 'cancel'] },
  1: { text: '待接单', tone: 'green', mpActions: ['detail'] },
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
  { key: 'ship', name: '待接单' },
  { key: 'receive', name: '待收货' },
  { key: 'done', name: '已完成' },
];

/** tab 状态键 → 订单状态码 */
config.TAB_STATUS_MAP = {
  all: null,
  pay: 0,
  ship: 1,
  receive: 2,
  done: 3,
  refund: 6,
};

/** 「我的」页订单入口（前 4 项带数量角标） */
config.MINE_ORDER_ENTRIES = [
  { key: 'pay', name: '待付款', icon: 'wallet' },
  { key: 'ship', name: '待接单', icon: 'box' },
  { key: 'receive', name: '待收货', icon: 'truck' },
  { key: 'done', name: '已完成', icon: 'check-circle' },
  { key: 'all', name: '全部订单', icon: 'file-text' },
];

/** 退款原因（仅退款，Q15） */
config.REFUND_REASONS = [
  '拍错了 / 不想要了',
  '商品变质或损坏',
  '商品与描述不符',
  '配送超时未送达',
  '其他原因',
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
  desc: '完成助残农户认证后即可开店卖货，订单收益直达本人账户',
};

/** 残疾类型（对齐运营端字典；前端仅展示类型，禁止展示证件号） */
config.DISABILITY_TYPES = ['肢体残疾', '听力障碍', '言语残疾', '视力残疾'];

/** 经营类型 */
config.MANAGE_TYPES = ['种植', '养殖', '加工', '手作'];

/**
 * 认证材料类型（最小必要采集）
 * required 为必传项；desc 为合规告知文案，需在提交页原样展示。
 */
config.FARMER_MATERIAL_TYPES = [
  { key: 'id_card', name: '身份证正面', required: true, desc: '仅用于身份核验，认证通过后 24 小时内自动删除' },
  { key: 'disability_card', name: '残疾人证', required: true, desc: '仅用于助残身份核验，通过后 24 小时内自动删除' },
  {
    key: 'food_license',
    name: '食品/生鲜类目资质',
    required: false,
    // 种养/加工属于食品类目，按微信审核要求必须提供；纯手作不强制
    requiredForManageTypes: ['种植', '养殖', '加工'],
    desc: '农产品/食品类必传：食品生产/经营许可证或生鲜类目资质；手作类可上传作品或经营资质',
  },
  { key: 'farm_photo', name: '种养 / 工坊实拍', required: false, desc: '选填，用于商品主图与农户故事素材' },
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
  SETTLE_TEXT: 'T+1 人工结算',
};

module.exports = config;
