/** 空态 / 失败态 */
Component({
  options: { styleIsolation: 'apply-shared' },

  properties: {
    // v2 起全站无购物车：默认图标改为中性的「盒子」，不再暗示加购
    icon: { type: String, value: 'box' },
    iconColor: { type: String, value: 'ink3' },
    text: { type: String, value: '暂无数据' },
    desc: { type: String, value: '' },
    actionText: { type: String, value: '' },
    size: { type: String, value: 'lg' }, // lg | md
  },

  methods: {
    onAction: function () {
      this.triggerEvent('action');
    },
  },
});
