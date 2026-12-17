/**
 * 农户入驻介绍（设计稿 M56）
 *
 * 2026-12-07 新建：此前「农户入驻」入口点进去直接是表单（farmer-apply），
 * 中间缺了这一页「先讲清楚再填」的介绍页 —— 设计稿 M56 的 5 个模块全无落点。
 *
 * 页面是纯静态的（无接口依赖），只有底部「开始认证」一个动作跳表单。
 */
Page({
  data: {
    // 「我们能帮到什么」四条
    benefits: [
      { icon: 'camera', title: '免费拍故事视频', desc: '运营上门拍摄并发布' },
      { icon: 'file-text', title: '帮你写商品说明', desc: '有违禁词会提前提醒你' },
      { icon: 'wallet', title: '钱直接到你账户', desc: '确认收货后 T+3 打款' },
      { icon: 'truck', title: '有人帮你发货', desc: '可让家人代管' },
    ],
    // 「你需要做什么」三条
    duties: [
      '有真实的手艺或山货',
      '能按 48 小时发货',
      '提供残疾证与身份证明用于认证',
    ],
    // 「准备这三样材料」三条
    materials: [
      '身份证正反西（用于身份核验）',
      '残疾证（用于资质认证）',
      '手写授权书（我们提供模板）',
    ],
    // 「关于钱」三条
    moneyFacts: [
      '平台服务费 5%，由平台承担不从中扣',
      '卖不出去不收费，也没有任何保证金',
      '每一笔都能在「收益账单」里查到',
    ],
  },

  onLoad() {
    const track = require('../../utils/track');
    track.track('page_view', { pageName: 'farmer_apply_intro' }, 'farmer');
  },

  /** 底部「开始认证」→ 入驻申请表 */
  onStart() {
    wx.navigateTo({ url: '/pages/farmer-apply/index' });
  },
});
