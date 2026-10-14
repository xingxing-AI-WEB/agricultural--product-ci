/**
 * 数量步进器
 * - change：正常增减，detail = { value }
 * - minus：已在最小值仍继续减，由父组件决定「移除」等行为
 * - overmax：超过上限时触发（父组件负责 Toast 提示）
 */
Component({
  options: { styleIsolation: 'apply-shared' },

  properties: {
    value: { type: Number, value: 1 },
    min: { type: Number, value: 1 },
    max: { type: Number, value: 99 },
    disabled: { type: Boolean, value: false },
    size: { type: String, value: 'md' }, // sm | md
  },

  methods: {
    emit: function (v) {
      this.setData({ value: v });
      this.triggerEvent('change', { value: v });
    },

    onMinus: function () {
      if (this.data.disabled) return;
      const v = this.data.value;
      if (v <= this.data.min) {
        this.triggerEvent('minus', { value: v });
        return;
      }
      this.emit(v - 1);
    },

    onPlus: function () {
      if (this.data.disabled) return;
      const v = this.data.value;
      if (v >= this.data.max) {
        this.triggerEvent('overmax', { max: this.data.max });
        return;
      }
      this.emit(v + 1);
    },

    onBlur: function (e) {
      if (this.data.disabled) return;
      let v = parseInt(e.detail.value, 10);
      if (isNaN(v)) v = this.data.min;
      if (v < this.data.min) v = this.data.min;
      if (v > this.data.max) {
        v = this.data.max;
        this.triggerEvent('overmax', { max: this.data.max });
      }
      this.emit(v);
    },
  },
});
