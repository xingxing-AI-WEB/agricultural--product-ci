/**
 * 消息中心（轻量级，Q14：顶栏红点 + 抽屉，仅认证 / 订单 / 资金 3 类）
 */

const api = require('../../api/mp');
const userStore = require('../../store/user');
const track = require('../../utils/track');

const TYPE_META = {
  order: { name: '订单', icon: 'box', bg: '#DDE9DA', color: 'green' },
  fund: { name: '资金', icon: 'wallet', bg: '#FAE6D2', color: 'amber' },
  cert: { name: '认证', icon: 'shield-check', bg: '#EFE7D3', color: 'green' },
  goods: { name: '商品', icon: 'file-text', bg: '#F8EBCB', color: 'amber' },
};

Page({
  data: {
    tabs: [
      { key: '', name: '全部' },
      { key: 'order', name: '订单' },
      { key: 'fund', name: '资金' },
      { key: 'cert', name: '认证' },
      { key: 'goods', name: '商品' },
    ],
    type: '',
    list: [],
    unread: 0,
    loading: true,
    failed: false,
  },

  onLoad: function (query) {
    if (query && query.type) this.setData({ type: query.type });
    this.loadList();
    track.track('page_view', { pageName: 'message' }, 'message');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  loadList: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api
      .getMessageList({ type: this.data.type })
      .then(function (data) {
        const list = (data.list || []).map(function (m) {
          const meta = TYPE_META[m.type] || TYPE_META.order;
          return Object.assign({}, m, { meta: meta, typeName: meta.name });
        });
        self.setData({ list: list, unread: data.unread || 0, loading: false, failed: false });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onTabTap: function (e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.type) return;
    this.setData({ type: key, list: [] });
    this.loadList();
  },

  onItemTap: function (e) {
    const id = e.currentTarget.dataset.id;
    const self = this;
    const current = this.data.list.filter(function (m) {
      return String(m.msgId) === String(id);
    })[0];
    // 乐观更新：先本地标已读，服务端失败再回滚，弱网下红点不会「点了没反应」
    const prevList = this.data.list;
    const prevUnread = this.data.unread;
    this.setData({
      list: prevList.map(function (m) {
        return String(m.msgId) === String(id) ? Object.assign({}, m, { read: true }) : m;
      }),
      unread: Math.max(0, prevUnread - 1),
    });
    api.readMessage({ msgId: id }).then(function () {
      const app = getApp();
      if (app.refreshUnread) {
        app.refreshUnread().then(function (n) {
          userStore.setUnread(n);
        });
      }
      if (current && current.type === 'goods' && current.goodsId) {
        wx.navigateTo({
          url: '/pages/merchant/goods-edit/index?id=' + current.goodsId + '&resubmit=1',
        });
      }
    }).catch(function () {
      // 标记失败：恢复本地已读状态，下次进入可重试
      self.setData({ list: prevList, unread: prevUnread });
    });
  },

  onReadAll: function () {
    const self = this;
    api.readMessage({}).then(function () {
      self.setData({
        list: self.data.list.map(function (m) {
          return Object.assign({}, m, { read: true });
        }),
        unread: 0,
      });
      const app = getApp();
      if (app.refreshUnread) app.refreshUnread();
      wx.showToast({ title: '已全部标为已读', icon: 'none' });
    });
  },

  onRetry: function () {
    this.loadList();
  },
});
