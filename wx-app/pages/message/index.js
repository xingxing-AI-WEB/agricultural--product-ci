/**
 * 消息中心（认证 / 订单 / 资金 / 商品 4 类）
 *
 * scope=user（默认）：我的-消息中心，只看买家消息；
 * scope=merchant：商家工作台-商家消息，只看经营消息。
 * 同一微信用户可能既是买家又是商家，两端未读与全部已读互不影响。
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
    // user=买家消息中心；merchant=商家工作台消息。同一用户两种身份各看各的
    scope: 'user',
    pageTitle: '消息中心',
    type: '',
    list: [],
    unread: 0,
    loading: true,
    failed: false,
    /* 分页：每页 20 条，最新在前；以前一次返回全量，消息多了会越来越慢 */
    pageNum: 1,
    pageSize: 20,
    hasMore: true,
    listLoading: false,
    total: 0,
  },

  onLoad: function (query) {
    const q = query || {};
    const scope = q.scope === 'merchant' ? 'merchant' : 'user';
    const self = this;
    this.setData({
      scope: scope,
      pageTitle: scope === 'merchant' ? '商家消息' : '消息中心',
      type: q.type || '',
    });
    this.loadList(true).then(function (ok) {
      // 打开消息中心即视为「已看过」：先把当前端全部标为已读，入口红点才会在返回时消失。
      // 只在列表加载成功后才清，弱网/接口失败时保留未读，下次进来还能看到。
      if (ok) self.markScopeRead();
    });
    track.track('page_view', { pageName: scope === 'merchant' ? 'merchant_message' : 'message' }, 'message');
  },

  /**
   * 标记当前端（买家/商家）全部已读。
   *
   * 页内本次展示的未读样式保留（用户还能看到哪些是新消息），
   * 只把服务端未读与全局 store 清零 —— 2026-11-13 客户反馈
   * 「订单消息打开再关闭后小红点一直存在」，根因是只标了被点开的那一条。
   */
  markScopeRead: function () {
    const self = this;
    const app = getApp();
    // 只清当前分类：从「商品」分类进来（带 type）时，不该顺手把资金/认证也标已读
    const payload = { scope: this.data.scope };
    if (this.data.type) payload.type = this.data.type;
    return api.readMessage(payload).then(function () {
      if (app && app.refreshUnread) {
        app.refreshUnread().then(function (n) {
          userStore.setUnread(n || 0);
        });
      }
      self.setData({ unread: 0 });
    }).catch(function () {
      // 弱网失败不影响浏览，下次进入消息中心会再标一次
    });
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  loadList: function (reset) {
    const self = this;
    if (this.data.listLoading) return Promise.resolve(false);
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData(reset
      ? { loading: true, failed: false }
      : { listLoading: true });
    return api
      .getMessageList({
        type: this.data.type,
        scope: this.data.scope,
        pageNum: pageNum,
        pageSize: this.data.pageSize,
      })
      .then(function (data) {
        const rows = (data.list || []).map(function (m) {
          const meta = TYPE_META[m.type] || TYPE_META.order;
          return Object.assign({}, m, { meta: meta, typeName: meta.name });
        });
        self.setData({
          list: reset ? rows : self.data.list.concat(rows),
          unread: data.unread || 0,
          total: Number(data.total || 0),
          pageNum: Number(data.pageNum || pageNum),
          hasMore: !!data.hasMore,
          loading: false,
          listLoading: false,
          failed: false,
        });
        return true;
      })
      .catch(function () {
        self.setData({
          loading: false,
          listLoading: false,
          failed: reset && !self.data.list.length,
        });
        return false;
      });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.loading || this.data.listLoading) return;
    this.loadList(false);
  },

  onTabTap: function (e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.type) return;
    this.setData({ type: key, list: [], pageNum: 1, hasMore: true, total: 0 });
    this.loadList(true);
  },

  /** 从消息正文里抽订单号：历史消息没有结构化 orderNo，正文都带「订单 2026...」 */
  orderNoOf: function (m) {
    if (!m) return '';
    if (m.orderNo) return String(m.orderNo);
    const hit = /订单\s*([0-9]{8,})/.exec(String(m.content || '') + ' ' + String(m.title || ''));
    return hit ? hit[1] : '';
  },

  /**
   * 消息 → 目标页。
   *
   * 不同消息来源的目标不同，不能一律「只标已读」：
   *   订单 → 买家/商家订单详情（抽不到单号就进列表）
   *   资金 → 爱心值明细 / 商家结算
   *   认证 → 我的证书（买家）/ 商家工作台（商家）
   *   商品 → 商品编辑（商家）
   * 服务端以后下发 link 时优先用 link。
   */
  targetUrlOf: function (m) {
    if (!m) return '';
    const scope = this.data.scope;
    if (m.link) return String(m.link);
    if (m.type === 'goods' && m.goodsId) {
      return '/pages/merchant/goods-edit/index?id=' + m.goodsId + '&resubmit=1';
    }
    if (m.type === 'order') {
      const no = this.orderNoOf(m);
      if (scope === 'merchant') {
        return no
          ? '/pages/merchant/order-detail/index?orderNo=' + no
          : '/pages/merchant/order-list/index';
      }
      return no ? '/pages/order-detail/index?orderNo=' + no : '/pages/order-list/index';
    }
    if (m.type === 'fund') {
      return scope === 'merchant' ? '/pages/merchant/settlement/index' : '/pages/love/index';
    }
    if (m.type === 'cert') {
      /*
       * cert 是「农户入驻 / 认证审核」的消息，不是捐赠证书：
       * 买家侧进农户中心看审核结果；商家侧进商家工作台。
       * （捐赠证书走 fund 类型，目标是 /pages/cert-list）
       */
      return scope === 'merchant' ? '/pages/merchant/workbench/index' : '/pages/farmer-center/index';
    }
    return '';
  },

  goTarget: function (url) {
    if (!url) return;
    // 爱心页是 tabBar 页，只能 switchTab；其余页面走 navigateTo，失败再兜底 switchTab
    if (url === '/pages/love/index') {
      wx.switchTab({ url: url });
      return;
    }
    wx.navigateTo({
      url: url,
      fail: function () {
        wx.switchTab({ url: url, fail: function () {} });
      },
    });
  },

  onItemTap: function (e) {
    // 长按删除后紧跟的 tap 不再跳转
    if (this._skipTapAt && Date.now() - this._skipTapAt < 800) return;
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
    // 跳转不依赖「标已读」请求成功：弱网下用户点消息也应该能进详情页
    const url = this.targetUrlOf(current);
    if (url) this.goTarget(url);
    api.readMessage({ msgId: id }).then(function () {
      const app = getApp();
      if (app.refreshUnread) {
        app.refreshUnread().then(function (n) {
          userStore.setUnread(n);
        });
      }
    }).catch(function () {
      // 标记失败：恢复本地已读状态，下次进入可重试（页面已经跳走了就无需回滚）
      if (!url) self.setData({ list: prevList, unread: prevUnread });
    });
  },

  onReadAll: function () {
    const self = this;
    api.readMessage({ scope: this.data.scope }).then(function () {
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

  /** 长按单条消息 → 删除 */
  onItemLongPress: function (e) {
    const id = e.currentTarget.dataset.id;
    const self = this;
    this._skipTapAt = Date.now();
    wx.showModal({
      title: '删除消息',
      content: '删除这条消息？删除后不可恢复。',
      confirmText: '删除',
      confirmColor: '#C44B3B',
      success: function (res) {
        if (!res.confirm) return;
        api.deleteMessage({ msgId: id }).then(function () {
          wx.showToast({ title: '已删除', icon: 'none' });
          self.loadList(true);
          const app = getApp();
          if (app.refreshUnread) {
            app.refreshUnread().then(function (n) { userStore.setUnread(n || 0); });
          }
        }).catch(function (err) {
          // QA 一般项：删除失败若静默，用户会以为这条已经删掉了
          wx.showToast({ title: (err && err.message) || '删除失败，请重试', icon: 'none' });
        });
      },
    });
  },

  /** 清空当前分类（全部/订单/资金/认证/商品）当前端的消息 */
  onClearMessages: function () {
    if (!this.data.list.length) {
      wx.showToast({ title: '当前没有可删除的消息', icon: 'none' });
      return;
    }
    const self = this;
    const typeName = this.data.type
      ? ({ order: '订单', fund: '资金', cert: '认证', goods: '商品' })[this.data.type] || this.data.type
      : '全部';
    wx.showModal({
      title: '清空消息',
      content: '清空「' + typeName + '」分类的全部消息？删除后不可恢复。',
      confirmText: '清空',
      confirmColor: '#C44B3B',
      success: function (res) {
        if (!res.confirm) return;
        const payload = { scope: self.data.scope, all: true };
        if (self.data.type) payload.type = self.data.type;
        api.deleteMessage(payload).then(function (out) {
          wx.showToast({ title: '已删除 ' + (out.deleted || 0) + ' 条', icon: 'none' });
          self.loadList(true);
          const app = getApp();
          if (app.refreshUnread) {
            app.refreshUnread().then(function (n) { userStore.setUnread(n || 0); });
          }
        }).catch(function (err) {
          // QA 一般项：批量清空失败若静默，用户会以为消息已清空
          wx.showToast({ title: (err && err.message) || '清空失败，请重试', icon: 'none' });
        });
      },
    });
  },

  onRetry: function () {
    this.loadList(true);
  },
});
