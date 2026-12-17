/**
 * C 端 API 层
 * 接口路径与「小程序端开发文档 第 7 章」一一对应。
 * 页面禁止直接访问 mock/，一律经此层，切换真实后端时只改 config.mock.enable。
 */

const http = require('../utils/request');

module.exports = {
  /* ---------------- 首页 ---------------- */
  /** 故事流（原型 v2 首页）：一次拿全量，前端本地轮换 */
  getStoryFeed: function (params) {
    return http.get('/api/mp/story/feed', params);
  },

  /**
   * 内容运营配置（运营端 A45「平台设置 → 内容运营」下发）
   * 启动页 slogan / 品牌副标 / 证书落款与寄语模板 / 开屏活动位。
   * silent：拿不到配置不该弹错误提示，页面用本地兜底继续渲染。
   */
  getContentConfig: function () {
    return http.get('/api/mp/content/config', {}, { silent: true });
  },

  /* ---------------- 协议同意（合规留痕） ---------------- */
  /**
   * 我的协议同意状态：consented / needsReconsent / bundleVersion / docs。
   * silent：未登录或接口异常时不该弹错，页面按「未同意」保守处理。
   */
  getAgreementStatus: function () {
    return http.get('/api/mp/agreement/status', {}, { silent: true });
  },
  /** 记录一次同意（版本由服务端决定，前端不传版本号） */
  acceptAgreement: function (data) {
    return http.post('/api/mp/agreement/accept', data || {});
  },
  /** 撤回同意（只标记，记录保留） */
  revokeAgreement: function () {
    return http.post('/api/mp/agreement/revoke', {});
  },

  /* ---------------- 爱心捐赠协议（L4） ---------------- */
  /** 捐赠协议正文 + 我的签署状态（免登录可读；未登录 signed 恒 false） */
  getDonationAgreement: function () {
    return http.get('/api/mp/donation-agreement', {}, { silent: true });
  },
  /** 签署捐赠协议（版本由服务端定，前端不传版本号） */
  signDonationAgreement: function (data) {
    return http.post('/api/mp/donation-agreement/sign', data || {});
  },
  /** 撤回捐赠协议签署（撤回后下次捐赠需重新同意） */
  revokeDonationAgreement: function () {
    return http.post('/api/mp/donation-agreement/revoke', {});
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
   * 谁关爱了 Ta：最近关爱者（按人合并、时间倒序，昵称服务端已脱敏）。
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
  /** 商品评价列表（详情页半屏弹层）：{ goodsId, pageNum, pageSize } */
  getGoodsReviews: function (params) {
    return http.get('/api/mp/goods/reviews', params, { silent: true });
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

  /** 店铺主页聚合（设计稿 M44）：在售数 / 累计成交 / 好评率 / 分类 chips */
  getShopHome: function (params) {
    return http.get('/api/mp/farmer/shop-home', params);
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
   * 下单前金额试算（货款侧）：返回爱心值抵扣与抵扣后货款。
   * 运费由 getFulfillOptions 给，两者相加才是实付 —— 前端不得自己按比例估抵扣。
   */
  quoteOrder: function (data) {
    return http.post('/api/mp/order/quote', data, { silent: true });
  },
  payOrder: function (data) {
    return http.post('/api/mp/order/pay', data);
  },
  /** 真实支付：服务端下单并签名，返回 wx.requestPayment 所需的一次性参数 */
  preparePayment: function (data) {
    return http.post('/api/mp/order/payment/prepare', data);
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
  /**
   * 提交订单评价（订单完成后）
   * @param {{orderNo:string, items:Array<{goodsId:number, skuId:number, rating:number, content?:string}>}} data
   * 星级/归属/重复评价全部由服务端校验；已评价商品幂等跳过。
   */
  submitOrderReview: function (data) {
    return http.post('/api/mp/order/review', data);
  },
  /**
   * 我的评价：待评价订单 + 已提交评价。
   * @param {{pageNum?:number,pageSize?:number}} params
   */
  getMyReviews: function (params) {
    return http.get('/api/mp/reviews/mine', params);
  },
  refundOrder: function (data) {
    return http.post('/api/mp/order/refund', data);
  },
  /**
   * 售后原因目录 + 当前窗口（F2）。
   * 原因编码/举证要求/坏果包赔窗口由服务端下发，前端不再硬编码一份，
   * 避免后台改了窗口、前端文案还是旧的。
   */
  getRefundReasons: function () {
    return http.get('/api/mp/order/refund/reasons', null, { silent: true });
  },
  /**
   * 通用图片上传（base64）：把 wx.chooseMedia 的临时文件换成服务端永久 URL。
   * 售后凭证必须走这里 —— 直接提交 tempFilePath 运营端打不开。
   */
  uploadImage: function (data) {
    return http.post('/api/mp/upload/image', data);
  },
  /** 商家版商品视频上传（multipart 直传，避免大视频 base64/JSON 膨胀） */
  uploadMerchantGoodsVideo: function (filePath, name) {
    return http.uploadFile(
      '/api/mp/upload/goods-video?name=' + encodeURIComponent(name || 'goods.mp4'),
      filePath,
      { name: name || 'goods.mp4' }
    );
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
  /** 删除消息：{ msgId } 单条；{ scope, type, all: true } 清空当前端/分类 */
  deleteMessage: function (data) {
    return http.post('/api/mp/message/delete', data);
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
  /** 我收藏的店铺（关爱即自动收藏，数据源 follows） */
  getFollowing: function (params) {
    return http.get('/api/mp/farmer/following', params, { silent: true });
  },
  getRecentStoreViews: function (params) {
    return http.get('/api/mp/farmer/recent-views', params, { silent: true });
  },
  /** 认证材料访问记录（合规留痕，只读，分页） */
  getFarmerMaterialLogs: function (params) {
    return http.get('/api/mp/farmer/material-log', params);
  },

  /* ---------------- 小程序商家版（认证通过后切换） ---------------- */
  getMerchantContext: function () {
    // 普通用户没有农户档案时会 40030，这是预期分支，不弹全局错误
    return http.get('/api/mp/merchant/context', {}, { silent: true });
  },
  searchMerchant: function (keyword) {
    return http.get('/api/mp/merchant/search', { keyword: keyword });
  },
  getMerchantVideos: function () {
    return http.get('/api/mp/merchant/videos');
  },
  getMerchantGoods: function (params) {
    return http.get('/api/mp/merchant/goods/list', params);
  },
  getMerchantGoodsDetail: function (goodsId) {
    return http.get('/api/mp/merchant/goods/detail', { goodsId: goodsId });
  },
  getMerchantGoodsOptions: function () {
    return http.get('/api/mp/merchant/goods/options');
  },
  getMerchantQualificationContext: function (params) {
    return http.get('/api/mp/merchant/goods/qualification-context', params);
  },
  saveMerchantGoods: function (data) {
    return http.post('/api/mp/merchant/goods/save', data);
  },
  getMerchantGoodsMediaStatus: function (ids) {
    return http.get('/api/mp/merchant/goods/media-status', { ids: (ids || []).join(',') });
  },
  removeMerchantGoodsVideo: function (mediaId) {
    return http.post('/api/mp/merchant/goods/media-remove', { mediaId: mediaId }, { silent: true });
  },
  setMerchantGoodsStatus: function (goodsId, status, options) {
    return http.post('/api/mp/merchant/goods/status', { goodsId: goodsId, status: status }, options || {});
  },
  getMerchantOrders: function (params) {
    return http.get('/api/mp/merchant/order/list', params);
  },
  acceptMerchantOrder: function (data) {
    return http.post('/api/mp/merchant/order/accept', data);
  },
  getMerchantOrderDetail: function (orderNo) {
    return http.get('/api/mp/merchant/order/detail', { orderNo: orderNo });
  },
  approveMerchantRefund: function (orderNo) {
    return http.post('/api/mp/merchant/refund/approve', { orderNo: orderNo });
  },
  rejectMerchantRefund: function (orderNo, reason) {
    return http.post('/api/mp/merchant/refund/reject', { orderNo: orderNo, reason: reason });
  },
  getMerchantSettlementSummary: function (params) {
    return http.get('/api/mp/merchant/settlement/summary', params);
  },
  /** 商家评价列表（含回复状态，按创建时间倒序） */
  getMerchantReviews: function (params) {
    return http.get('/api/mp/merchant/reviews', params);
  },
  /** 商家回复 / 修改回复评价：{ reviewId, content } */
  replyMerchantReview: function (data) {
    return http.post('/api/mp/merchant/review/reply', data);
  },
  getMerchantShop: function () {
    return http.get('/api/mp/merchant/shop');
  },
  saveMerchantShop: function (data) {
    return http.post('/api/mp/merchant/shop/save', data);
  },
  /**
   * 商家自助提交主体证照。
   * 提交 ≠ 核验通过：服务端会把核验时间清零转「待核验」，复核期间 C 端不公示主体信息。
   * 返回 { changed, license }：changed=false 表示内容一字未改（此时不会动核验状态）。
   */
  saveMerchantLicense: function (data) {
    return http.post('/api/mp/merchant/shop/license', data);
  },

  /* ---------------- 商家代管（plans/009）：D1 只能发货 ---------------- */
  /**
   * 生成邀请码（仅店主）：{ code, expireAt, expireText, memberCount, maxMembers, scope }
   * 一次调用生成一个新码，24 小时有效、一次性。
   */
  createDelegateInvite: function () {
    return http.post('/api/mp/merchant/delegate/invite', {});
  },
  /** 兑换邀请码（代管人自己）：{ shopId, shopName, ownerName, role, delegated } */
  acceptDelegateInvite: function (code) {
    return http.post('/api/mp/merchant/delegate/accept', { code: code });
  },
  /** 解绑：不传 memberId = 代管人退出自己；传 memberId = 店主移除某人 */
  revokeDelegate: function (memberId) {
    return http.post('/api/mp/merchant/delegate/revoke', memberId ? { memberId: memberId } : {});
  },
  /** 代管列表：店主看本店代管人；代管人看「我在代管哪家店」 */
  getDelegateList: function () {
    return http.get('/api/mp/merchant/delegate/list', {}, { silent: true });
  },

  /* ---------------- 视频加热（提升该商家全部视频权重） ---------------- */
  /** 周期与价格 */
  getExposurePlans: function () {
    return http.get('/api/mp/exposure/plans');
  },
  /** 我的商品（选素材用） */
  getFarmerGoods: function () {
    return http.get('/api/mp/farmer/goods');
  },
  /** 我的视频加热订单 */
  getExposureOrders: function () {
    return http.get('/api/mp/exposure/orders');
  },
  createExposureOrder: function (data) {
    return http.post('/api/mp/exposure/order', data);
  },
  payExposureOrder: function (data) {
    return http.post('/api/mp/exposure/pay', data);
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
   * @param {{amount:number, targetFarmerId?:number, blessing?:string}} data amount 为爱心值个数（整数，≥ donateMinLove）
   *
   * 校验（开关 40083 / 个数 40084 / 余额 40072）全部在服务端；
   * 捐赠不可撤回，页面提交前必须二次确认。blessing 选填，只随捐赠留档。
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
  getLoveProjects: function (params) {
    return http.get('/api/mp/love/projects', params || {}, { silent: true });
  },
  getRecommendedLoveProject: function () {
    return http.get('/api/mp/love/projects/recommended', {}, { silent: true });
  },
  getLoveProjectDetail: function (projectId) {
    return http.get('/api/mp/love/projects/detail', { projectId: projectId }, { silent: true });
  },
  /**
   * 历史爱心值兑换公益时长入口（2026-11-12 起停用）。
   *
   * 现改为购物确认收货自动发放 + 运营端发放；本接口只为老版本小程序保留，
   * 调用会固定返回 40085（提示改为购物自动发放），不要在新页面里使用。
   */
  applyDuration: function (data) {
    return http.post('/api/mp/love/duration/apply', data);
  },
  /** 我的公益时长明细（含余额与折算口径） */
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
   * 视频点击上报（跳转商品前打点，运营端看转化漏斗）。
   * 服务端对不存在的 id 也返回 ok —— 打点失败不拦跳转，这里同样不做强提示。
   */
  reportStoryClick: function (storyVideoId) {
    return http.post('/api/mp/story/click', { storyVideoId: storyVideoId }, { silent: true });
  },
  /**
   * 提交供货/入驻线索（招商表单）。
   * 服务端校验：name 必填（40001）/ 手机号 1 开头 11 位（40080）/
   * 同手机号 24h 限频（40079）——限频时提示语由服务端下发，原样展示。
   */
  submitLead: function (data) {
    return http.post('/api/mp/lead/submit', data);
  },

  /* ---------------- 商家主体信息公示 ---------------- */
  /**
   * 店铺主体信息（《电子商务法》第十五条）。
   * 只返回「已核验且未过期」的内容，未核验时 license.disclosed=false；
   * 刻意不含营业执照照片地址（照片是平台核验留档，公示的是登记信息）。
   */
  getShopLicense: function (shopId) {
    return http.get('/api/mp/shop/license', { shopId: shopId });
  },
};
