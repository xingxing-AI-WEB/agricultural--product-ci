/** 空态 / 失败态 */
Component({
  options: { styleIsolation: 'apply-shared' },

  properties: {
    icon: { type: String, value: 'cart' },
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
