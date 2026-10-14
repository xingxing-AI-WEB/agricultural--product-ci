/** 区块标题：橙色竖条 + 标题 + 右侧「全部」 */
Component({
  options: { styleIsolation: 'apply-shared' },

  properties: {
    title: { type: String, value: '' },
    extra: { type: String, value: '' },
    plain: { type: Boolean, value: false },
  },

  methods: {
    onExtra: function () {
      this.triggerEvent('extra');
    },
  },
});
