const cart = require('../store/cart');

Component({
  options: {
    styleIsolation: 'apply-shared',
  },

  data: {
    selected: 0,
    cartCount: 0,
    list: [
      { pagePath: '/pages/home/index', text: '首页', icon: 'home' },
      { pagePath: '/pages/category/index', text: '分类', icon: 'grid' },
      { pagePath: '/pages/cart/index', text: '购物车', icon: 'cart' },
      { pagePath: '/pages/mine/index', text: '我的', icon: 'user' },
    ],
  },

  lifetimes: {
    attached: function () {
      const self = this;
      this.refreshBadge();
      this._unsub = cart.subscribe(function () {
        self.refreshBadge();
      });
    },
    detached: function () {
      if (this._unsub) this._unsub();
    },
  },

  pageLifetimes: {
    show: function () {
      this.refreshBadge();
    },
  },

  methods: {
    refreshBadge: function () {
      const n = cart.count();
      if (n !== this.data.cartCount) this.setData({ cartCount: n });
    },

    onTap: function (e) {
      const index = e.currentTarget.dataset.index;
      const item = this.data.list[index];
      if (!item) return;
      if (index === this.data.selected) return;
      wx.switchTab({ url: item.pagePath });
    },
  },
});
