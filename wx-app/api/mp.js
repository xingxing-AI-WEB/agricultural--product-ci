/**
 * C 端 API 层
 * 接口路径与「小程序端开发文档 第 7 章」一一对应。
 * 页面禁止直接访问 mock/，一律经此层，切换真实后端时只改 config.mock.enable。
 */

const http = require('../utils/request');

module.exports = {
  /* ---------------- 首页 ---------------- */
  getHomeBanner: function () {
    return http.get('/api/mp/home/banner');
  },
  getHomeNav: function () {
    return http.get('/api/mp/home/nav');
  },
  getPlatformStat: function () {
    return http.get('/api/mp/home/platform-stat', null, { silent: true });
  },
  getCharityZone: function () {
    return http.get('/api/mp/home/charity-zone');
  },
  getRecommend: function (params) {
    return http.get('/api/mp/home/recommend', params);
  },
  /** 故事流（原型 v2 首页）：一次拿全量，前端本地轮换 */
  getStoryFeed: function () {
    return http.get('/api/mp/story/feed');
  },

  /* ---------------- 关爱他一下 ---------------- */
  /** 关爱汇总：careTotal 去重人数 / caredToday 今日已关爱 / followed 是否已关注 */
  getCareSummary: function (farmerId) {
    return http.get('/api/mp/care/summary', { farmerId: farmerId }, { silent: true });
  },
  /** 提交关爱：每日一次；返回 first（是否第一个关心 TA 的人），不再发证书 */
  submitCare: function (farmerId) {
    return http.post('/api/mp/care', { farmerId: farmerId }, { silent: true });
  },
  /**
   * 谁关爱了他：最近关爱者（按人合并、时间倒序，昵称服务端已脱敏）。
   * 匿名也能读 —— 故事流本身匿名可看，这是公开的公益氛围信息，不是私密数据。
   */
  getCareCarers: function (farmerId, limit) {
    return http.get('/api/mp/care/carers', { farmerId: farmerId, limit: limit || 5 }, { silent: true });
  },

  /* ---------------- 商品 ---------------- */
  /** 一级分类（分类页左侧栏） */
  getCategoryList: function () {
    return http.get('/api/mp/category/list');
  },
  getGoodsList: function (params) {
    return http.get('/api/mp/goods/list', params);
  },
  /** 商品详情；options.silent=true 时由页面自己决定失败文案（详情页要区分 404 与网络异常） */
  getGoodsDetail: function (params, options) {
    return http.get('/api/mp/goods/detail', params, options);
  },
  /** 批量取商品（购物车刷新价格/库存/失效态用） */
  getGoodsBatch: function (params) {
    return http.get('/api/mp/goods/batch', params, { silent: true });
  },
  /** 热搜词（搜索页空态展示） */
  getHotKeywords: function () {
    return http.get('/api/mp/search/hot');
  },

  /* ---------------- 助残专区 ---------------- */
  getFarmerList: function (params) {
    return http.get('/api/mp/farmer/list', params);
  },
  getFarmerDetail: function (params) {
    return http.get('/api/mp/farmer/detail', params);
  },

  /* ---------------- 用户 ---------------- */
  login: function (data) {
    return http.post('/api/mp/auth/login', data, { silent: true });
  },
  getUserProfile: function () {
    return http.get('/api/mp/user/profile', null, { silent: true });
  },
  updateProfile: function (data) {
    return http.post('/api/mp/user/profile', data);
  },
  /** 微信头像上传（base64 落盘，返回带 avatar 的最新资料） */
  uploadAvatar: function (data) {
    return http.post('/api/mp/user/avatar', data);
  },

  /* ---------------- 订单 ---------------- */
  getOrderList: function (params) {
    return http.get('/api/mp/order/list', params);
  },
  getOrderDetail: function (params) {
    return http.get('/api/mp/order/detail', params);
  },
  /**
   * 支付成功 · 助农凭证：农户实得 / 分享者爱心值，全部来自成交时的结算快照。
   * 结算口径未就绪时金额为 null（页面显示「配置生效后自动计算」），前端不得自行估算。
   */
  getOrderReceipt: function (params) {
    return http.get('/api/mp/order/receipt', params);
  },
  getOrderCount: function () {
    return http.get('/api/mp/order/count', null, { silent: true });
  },
  createOrder: function (data) {
    return http.post('/api/mp/order/create', data);
  },
  /**
   * 下单前金额试算（货款侧）：返回自购抵扣与抵扣后货款。
   * 运费由 getFulfillOptions 给，两者相加才是实付 —— 前端不得自己按比例估抵扣。
   */
  quoteOrder: function (data) {
    return http.post('/api/mp/order/quote', data, { silent: true });
  },
  payOrder: function (data) {
    return http.post('/api/mp/order/pay', data);
  },
  /** 跨店拆单：groups=[{shopId, fulfillType, items, addressId}] */
  createOrderBatch: function (data) {
    return http.post('/api/mp/order/batch-create', data);
  },
  /** 拆单后合并支付：orderNos=[] */
  payOrderBatch: function (data) {
    return http.post('/api/mp/order/batch-pay', data);
  },
  cancelOrder: function (data) {
    return http.post('/api/mp/order/cancel', data);
  },
  confirmOrder: function (data) {
    return http.post('/api/mp/order/confirm', data);
  },
  refundOrder: function (data) {
    return http.post('/api/mp/order/refund', data);
  },
  /**
   * 通用图片上传（base64）：把 wx.chooseMedia 的临时文件换成服务端永久 URL。
   * 售后凭证必须走这里 —— 直接提交 tempFilePath 运营端打不开。
   */
  uploadImage: function (data) {
    return http.post('/api/mp/upload/image', data);
  },

  /* ---------------- 地址 ---------------- */
  getAddressList: function () {
    return http.get('/api/mp/address/list');
  },
  saveAddress: function (data) {
    return http.post('/api/mp/address/save', data);
  },
  deleteAddress: function (data) {
    return http.post('/api/mp/address/delete', data);
  },
  setDefaultAddress: function (data) {
    return http.post('/api/mp/address/setDefault', data);
  },

  /* ---------------- 消息中心 ---------------- */
  getMessageList: function (params) {
    return http.get('/api/mp/message/list', params);
  },
  readMessage: function (data) {
    return http.post('/api/mp/message/read', data);
  },

  /* ---------------- 农户侧（助残农户端） ---------------- */
  /** 农户工作台：认证状态 + 收益汇总 + 在售商品数 */
  getFarmerCenter: function () {
    return http.get('/api/mp/farmer/center');
  },
  /** 认证档案（材料清单 / 审核状态 / 驳回原因） */
  getFarmerCert: function () {
    return http.get('/api/mp/farmer/cert');
  },
  /** 提交 / 重新提交认证材料 */
  submitFarmerCert: function (data) {
    return http.post('/api/mp/farmer/cert/submit', data);
  },
  /** 输入驻码认领店铺（二期多商家账号）：运营后台代建后发放 6 位码 */
  enrollFarmer: function (code) {
    return http.post('/api/mp/farmer/enroll', { code: code });
  },
  /** 关爱隐私：是否让其他人看到「谁关爱了我」的头像（只影响头像，不影响人数） */
  setCareVisible: function (visible) {
    return http.post('/api/mp/farmer/care-visible', { visible: !!visible });
  },
  /** 只读收益账单（分页 + 汇总） */
  getFarmerIncome: function (params) {
    return http.get('/api/mp/farmer/income', params);
  },
  /** 认证材料访问记录（合规留痕，只读） */
  getFarmerMaterialLogs: function () {
    return http.get('/api/mp/farmer/material-log');
  },

  /* ---------------- 曝光位售卖（农户购买故事流推荐位） ---------------- */
  /** 档期位置与天/周/月价格 */
  getExposureSlots: function () {
    return http.get('/api/mp/exposure/slots');
  },
  /** 我的商品（选素材用） */
  getFarmerGoods: function () {
    return http.get('/api/mp/farmer/goods');
  },
  /** 我的曝光订单 */
  getExposureOrders: function () {
    return http.get('/api/mp/exposure/orders');
  },
  createExposureOrder: function (data) {
    return http.post('/api/mp/exposure/order', data);
  },
  payExposureOrder: function (data) {
    return http.post('/api/mp/exposure/pay', data);
  },

  /* ---------------- v0.4 社区电商：门店 / LBS ---------------- */
  /** 首页「周边好店」：按距离分层返回门店，params 需带 lng/lat */
  getNearbyShops: function (params) {
    return http.get('/api/mp/home/nearby', params);
  },
  /** 门店列表：支持 tier / shopType / keyword / radius 筛选 */
  getShopList: function (params) {
    return http.get('/api/mp/shop/list', params);
  },
  /** 门店详情 + 在售商品 */
  getShopDetail: function (params) {
    return http.get('/api/mp/shop/detail', params);
  },
  /** 「附近好货」：商品按所属门店距离排序 */
  getNearbyGoods: function (params) {
    return http.get('/api/mp/goods/nearby', params);
  },
  /** 上报定位（本期只落埋点），返回 LBS 与履约参数供页面初始化 */
  reportLocation: function (data) {
    return http.post('/api/mp/location/report', data, { silent: true });
  },

  /* ---------------- v0.4 M3 履约（批次 4：只剩全国快递） ---------------- */
  /** 履约方式选项：结算页展示「全国快递」单选项，含不可用原因 */
  getFulfillOptions: function (params) {
    return http.get('/api/mp/fulfill/options', params);
  },

  /* ---------------- v0.4 M4 一级分销（单轨：记账，解冻转爱心值） ---------------- */
  /** 我的分销身份：邀请码 / 我的邀请人 / 佣金汇总 / 规则说明 */
  getDistributeMe: function () {
    return http.get('/api/mp/distribute/me');
  },
  /** 我邀请的人（脱敏：昵称尾号 + 累计佣金） */
  getDistributeInvites: function () {
    return http.get('/api/mp/distribute/invites');
  },
  /**
   * 选品货架：分页 + 组合筛选（keyword / farmerId / categoryKey / priceMin / priceMax / sort）
   * 商品上千件时「去分享」的全量入口；精选位（/distribute/me 的 shareGoods）只是首屏引子
   */
  getShareGoods: function (params) {
    return http.get('/api/mp/distribute/share-goods', params);
  },
  /** 我的佣金流水（status: 0 冻结中 / 1 已解冻 / 3 已失效） */
  getDistributeRecords: function (params) {
    return http.get('/api/mp/distribute/records', params);
  },
  /** 绑定邀请码（一级永久绑定，绑定后不可改；不能填自己的码） */
  bindDistributeInvite: function (data) {
    return http.post('/api/mp/distribute/bind', data);
  },

  /**
   * 海报用的小程序码（scene = 我的推荐码）
   * 平台未配置 AppSecret 时 configured=false，海报改画推荐码区块
   */
  getPosterCode: function (params) {
    return http.get('/api/mp/poster/wxacode', params);
  },

  /* ---------------- v0.5 分账展示参数（免登录） ---------------- */
  /**
   * 运营端分账配置的 C 端展示口径：推广员比例 / 自购抵扣口径 / 爱心值汇率 / 兑换开关。
   * 未配置时返回 status='pending' + 比例 null（页面显示「未配置」，不兜默认值）。
   * 可带 categoryKey / skuId 命中更细的配置层（商品详情用）。
   */
  getSettlementParams: function (params) {
    return http.get('/api/mp/settlement/params', params, { silent: true });
  },

  /* ---------------- v0.5 爱心值账户 ---------------- */
  /** 爱心值账户摘要：余额 / 累计获得 / 累计消耗 / 本月获得 / 汇率 / 兑换开关 */
  getLoveSummary: function () {
    return http.get('/api/mp/love/summary');
  },
  /** 爱心值流水（type: commission / referral / first_order / daily_stay / self_deduct·buy_bonus 历史 / exchange / donate / duration / refund_reverse） */
  getLoveRecords: function (params) {
    return http.get('/api/mp/love/records', params);
  },
  /**
   * 提交兑换申请（换零钱）
   * @param {{amountFen:number}} data 兑现金额（分，只能是整数元）
   *
   * 金额校验（整数元 / 起兑额 / 单笔上限 / 余额）全部在服务端：
   * 页面上的校验只是让用户少点一次提交，不能当成防线。
   */
  exchangeLove: function (data) {
    return http.post('/api/mp/love/exchange', data);
  },
  /** 我的兑换记录 */
  getLoveExchanges: function (params) {
    return http.get('/api/mp/love/exchanges', params);
  },
  /**
   * 爱心捐赠（F 批次）
   * @param {{amount:number, targetFarmerId?:number}} data amount 为爱心值个数（整数，≥ donateMinLove）
   *
   * 校验（开关 40083 / 个数 40084 / 余额 40072）全部在服务端；
   * 捐赠不可撤回，页面提交前必须二次确认。
   */
  donateLove: function (data) {
    return http.post('/api/mp/love/donate', data);
  },
  /** 我的捐赠记录（C 端无 20/80 拆分字段） */
  getMyDonations: function (params) {
    return http.get('/api/mp/love/donations', params);
  },
  /**
   * 公益项目透明化（2026-11-03）：项目目标 / 实时已筹（来自真实捐赠台账）/
   * 帮扶成果 / 项目动态 / 最新支持者（脱敏）。捐赠页顶部公示区数据源。
   */
  getLoveProject: function () {
    return http.get('/api/mp/love/project', {}, { silent: true });
  },
  /**
   * 申请兑换公益时长（F 批次）
   * @param {{amount:number}} data amount 为爱心值个数，**须命中档位**（summary.durationTiers）
   *
   * 申请只挂单不扣钱，人工审核通过时才扣（拒绝不扣）；
   * 校验（开关 40085 / 档位 40086 / 余额 40072）全在服务端。
   */
  applyDuration: function (data) {
    return http.post('/api/mp/love/duration/apply', data);
  },
  /** 我的公益时长申请记录 */
  getMyDurations: function (params) {
    return http.get('/api/mp/love/durations', params);
  },
  /** 我的捐赠证书（2026-11-02 起只保留捐赠证书，一笔捐赠一张） */
  getMyCerts: function (params) {
    return http.get('/api/mp/cert/list', params);
  },
  /** 勋章墙（批次 G）：三组勋章 + 我的点亮状态 + 稀缺度；农户本人看残友组传 farmerId */
  getMedalList: function (params) {
    return http.get('/api/mp/medal/list', params, { silent: true });
  },
  /* ---------------- E 批次 内容与荣誉 ---------------- */
  /**
   * 曝光卡点击上报（跳转前打点，运营端看转化漏斗）。
   * 服务端对不存在的 id 也返回 ok —— 打点失败不拦跳转，这里同样不做强提示。
   */
  reportExposureClick: function (exposureId) {
    return http.post('/api/mp/exposure/click', { id: exposureId }, { silent: true });
  },
  /**
   * 提交供货/入驻线索（招商表单）。
   * 服务端校验：name 必填（40001）/ 手机号 1 开头 11 位（40080）/
   * 同手机号 24h 限频（40079）——限频时提示语由服务端下发，原样展示。
   */
  submitLead: function (data) {
    return http.post('/api/mp/lead/submit', data);
  },
};
