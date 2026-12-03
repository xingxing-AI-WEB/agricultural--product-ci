/**
 * 手绘爱心发芽装饰（设计稿 M31/M46/M51 等爱心系列页面的标志性图案）
 *
 * 设计稿里是一枚蜡笔质感的手绘爱心，底下两片叶子撑着，像从土里长出来。
 * 用内联 SVG 画出来：矢量清晰、颜色走 CSS 变量（可随页面主色调变）、体积 < 2KB。
 *
 * 用法：<love-sprout size="160" /> 或 <love-sprout size="160" heart="#C9642F" leaf="#4A7A60" />
 */
Component({
  options: { styleIsolation: 'apply-shared' },

  properties: {
    /** 整体宽度，单位 rpx */
    size: { type: Number, value: 140 },
    /** 心形颜色（默认陶土橙） */
    heart: { type: String, value: '' },
    /** 叶子颜色（默认山林绿） */
    leaf: { type: String, value: '' },
    /** 叶子深色描边 */
    leafDark: { type: String, value: '' },
    /** 是否轻微摇摆 */
    sway: { type: Boolean, value: false },
  },

  data: {
    /** 内联 style：把颜色下发成 CSS 变量，避免 SVG 属性上绑 {{}} 失效 */
    colorStyle: '',
  },

  observers: {
    'heart, leaf, leafDark': function () {
      this.applyColors();
    },
  },

  lifetimes: {
    attached: function () {
      this.applyColors();
    },
  },

  methods: {
    applyColors: function () {
      const parts = [];
      if (this.data.heart) parts.push('--sp-heart:' + this.data.heart);
      if (this.data.leaf) parts.push('--sp-leaf:' + this.data.leaf);
      if (this.data.leafDark) parts.push('--sp-leaf-dark:' + this.data.leafDark);
      this.setData({ colorStyle: parts.join(';') });
    },
  },
});
