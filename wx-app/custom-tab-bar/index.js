/**
 * 自定义 TabBar（v2 结构：三页签）
 *
 * 口径来源：产品架构原型 v2「消费者端」——TabBar 只有 故事 / 我的爱心 / 我的 三项。
 * 分类、搜索、购物车、门店列表全部不进导航：打开小程序就是一条故事，
 * 故事下面两个按钮（我也来卖 / 看看她的店），不做主动找货的路径。
 *
 * 所以这里没有购物车角标了：加购链路整体下线，下单只走「立即购买」单品直购。
 */

Component({
  options: {
    styleIsolation: 'apply-shared',
  },

  data: {
    selected: 0,
    list: [
      { pagePath: '/pages/home/index', text: '故事', icon: 'leaf' },
      { pagePath: '/pages/love/index', text: '我的爱心', icon: 'star' },
      { pagePath: '/pages/mine/index', text: '我的', icon: 'user' },
    ],
  },

  methods: {
    onTap: function (e) {
      const index = e.currentTarget.dataset.index;
      const item = this.data.list[index];
      if (!item) return;
      if (index === this.data.selected) return;
      wx.switchTab({ url: item.pagePath });
    },
  },
});
