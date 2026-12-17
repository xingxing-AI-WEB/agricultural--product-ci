/**
 * 认证结果（设计稿 M60 · 入驻通过）
 *
 * 2026-12-07 新建。此前「认证通过」只体现在 farmer-center 时间轴的一个节点上，
 * 设计稿要求的 5 个模块全无落点：
 *   ① 通过大卡（对勾 + 姓名 + 朱红「认证通过」印章 + 时间/审核员）
 *   ② 你的商家账号（工号 + 激活码 + 复制 + 只显示一次提示）
 *   ③ 接下来三步（设置发货信息 / 上架第一件商品 / 让运营拍故事）
 *   ④ 材料隐私说明（24 小时内删除或匿名化 + 材料访问记录）
 *   ⑤ T+3 打款提示 + 看收益账单
 *
 * 数据来自 api.getFarmerCert()（服务端已补下 merchant 字段）。
 */
const api = require('../../api/mp');
const track = require('../../utils/track');

Page({
  data: {
    loading: true,
    failed: false,
    cert: null,
    merchant: null,
    /** 「接下来三步」静态清单（设计稿 M60 原文） */
    steps: [
      {
        n: 1,
        title: '设置店铺发货信息',
        desc: '运费与营业地址，不设置无法打单',
        url: '/pages/merchant/shop/index',
      },
      {
        n: 2,
        title: '上架第一件商品',
        desc: '拍照、写价格与库存，默认下架需手动上架',
        url: '/pages/merchant/goods-edit/index',
      },
      {
        n: 3,
        title: '让运营帮你拍故事',
        desc: '拍完自动发布到首页',
        url: '/pages/merchant/videos/index',
      },
    ],
  },

  onLoad() {
    this.load();
    track.track('page_view', { pageName: 'farmer_cert_result' }, 'farmer');
  },

  load() {
    const self = this;
    return api.getFarmerCert()
      .then(function (cert) {
        self.setData({
          loading: false,
          failed: false,
          cert: cert || null,
          merchant: (cert && cert.merchant) || null,
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onRetry() {
    this.setData({ loading: true, failed: false });
    this.load();
  },

  /** 复制激活码（设计稿 M60 的「复制」按钮） */
  onCopyCode() {
    const code = (this.data.merchant && this.data.merchant.activateCode) || '';
    if (!code) {
      wx.showToast({ title: '激活码已失效，请联系运营重发', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: code,
      success: function () {
        // setClipboardData 自带 toast，不重复弹
      },
    });
  },

  /** 三步引导 */
  onStepTap(e) {
    const url = (e.currentTarget.dataset || {}).url;
    if (!url) return;
    wx.navigateTo({ url: url });
  },

  /** 材料访问记录 */
  onOpenMaterialLog() {
    wx.navigateTo({ url: '/pages/farmer-material-log/index' });
  },

  /** 非通过态：去农户中心看进度 */
  onOpenCenter() {
    wx.navigateTo({ url: '/pages/farmer-center/index' });
  },

  /** 看收益账单 */
  onOpenIncome() {
    wx.navigateTo({ url: '/pages/farmer-income/index' });
  },

  /** 看店铺主页（设计稿 M60 左下按钮） */
  onOpenShop() {
    const fid = this.data.cert && this.data.cert.farmerId;
    if (!fid) return;
    wx.navigateTo({ url: '/pages/shop-home/index?farmerId=' + fid });
  },

  /** 进入商家版（设计稿 M60 右下主按钮） */
  onEnterMerchant() {
    wx.switchTab({
      url: '/pages/merchant/workbench/index',
      fail: function () {
        // 商家工作台不是 tabBar 项时用 navigateTo 兜底
        wx.navigateTo({
          url: '/pages/merchant/workbench/index',
          fail: function () {
            wx.showToast({ title: '商家工作台暂不可用', icon: 'none' });
          },
        });
      },
    });
  },
});
