/**
 * 商家主体信息公示（《中华人民共和国电子商务法》第十五条）
 *
 * 第十五条要求电子商务经营者在其首页显著位置持续公示营业执照信息、
 * 以及与经营业务有关的行政许可信息；依照第十条规定不需要办理市场主体
 * 登记的，则公示「属于该情形」的信息。平台内商家同样属于「电子商务经营者」。
 *
 * 三条口径（服务端 shopLicense.publicView 是唯一来源，前端不做二次判断）：
 *   1. 只展示已核验且未过期的 —— 未核验时 license.disclosed=false，页面
 *      走「暂未公示」分支，不会把没核过的材料挂出来；
 *   2. 豁免户（个人销售自产农副产品）展示「依法无需办理市场主体登记」
 *      加上一句人话解释，而不是把法条编号甩给顾客；
 *   3. 页面拿不到营业执照照片 —— 照片属于平台核验留档，公示的是登记信息，
 *      原图外流会被拿去冒用开店。因此这里刻意没有图片展示区。
 */
const api = require('../../api/mp');

Page({
  data: {
    shopId: 0,
    name: '',
    /** 服务端公示视图；null = 还在加载 */
    license: null,
    /** 2026-11-26（修复②）：食品加工资质（已审核通过且未过期的） */
    foodQualifications: [],
    loading: true,
    /** 加载失败文案（40405 = 店铺已停业/不存在，属于正常下线） */
    error: '',
    gone: false,
  },

  onLoad: function (query) {
    const shopId = Number((query && query.shopId) || 0);
    this.setData({ shopId: shopId });
    if (!shopId) {
      this.setData({ loading: false, error: '缺少店铺参数，请从商品页重新进入' });
      return;
    }
    this.loadLicense();
  },

  loadLicense: function () {
    const self = this;
    this.setData({ loading: true, error: '', gone: false });
    api.getShopLicense(this.data.shopId)
      .then(function (d) {
        self.setData({
          loading: false,
          name: (d && d.name) || '',
          license: (d && d.license) || { disclosed: false },
          foodQualifications: (d && d.foodQualifications) || [],
        });
      })
      .catch(function (e) {
        const code = Number((e && e.code) || 0);
        // 40405：店铺停业或不存在。C 端本来就不展示这家店，
        // 公示页跟着下线即可，不必提示「刷新重试」这种无意义动作。
        self.setData({
          loading: false,
          gone: code === 40405,
          error: code === 40405 ? '该店铺已停止营业' : ((e && e.message) || '加载失败，请稍后重试'),
        });
      });
  },

  /** 长按/点击复制信用代码：顾客要核验时通常拿去国家企业信用信息公示系统查 */
  onCopyNo: function () {
    const license = this.data.license || {};
    if (!license.licenseNo) return;
    wx.setClipboardData({ data: license.licenseNo });
  },

  /** 加载失败重试 */
  onRetry: function () {
    if (this.data.gone) return;
    if (!this.data.shopId) return;
    this.loadLicense();
  },
});
