/**
 * ECharts 配色 —— 与 shadcn token 对齐的单一来源。
 *
 * 之前几个统计页各自把 '#A8A294' / '#F0EEE6' / '#E7E1D2' 这类暖纸色
 * 硬编码在 option 里，换设计语言时全局 CSS 变量改不到它们，只能逐页改。
 * 统一收敛到这里，以后调色只改这一个文件。
 *
 * 注意：ECharts 走 canvas 渲染，读不到 CSS 变量（getComputedStyle 拿到的
 * 是 hsl(...) 字符串，部分系列不认），所以这里用与 var.scss 对应的十六进制值。
 * 也只导出「字符串」这类简单值，避免把 ECharts 的 option 结构类型搅乱。
 */

/** 中性阶（对应 --border / --muted-foreground / --line） */
export const CHART_INK = {
  /** 轴线：zinc-200 */
  axis: '#e4e4e7',
  /** 刻度文字：zinc-500，比 --ink-3 深一档，保证图表内可读 */
  label: '#71717a',
  /** 分隔线：比轴线更淡 */
  split: '#f1f1f4',
} as const

/**
 * 系列主色：品牌绿打头，其余为中性偏冷的低饱和色。
 * 旧调色板（#3E8E5F / #E8933F / #8A6A3B…）土色偏重，在 zinc 中性底上显脏。
 */
export const CHART_PALETTE: string[] = [
  '#2e6b4a', // 品牌绿
  '#3e8e5f', // 品牌绿浅
  '#b45309', // 琥珀（金额向）
  '#2563eb', // 蓝（对比向）
  '#7c3aed', // 紫
  '#dc2626', // 红
  '#71717a', // 中性
]

/**
 * 把 hex 转成 rgba 字符串，用于面积图渐变。
 * 传参非法时退回品牌绿，保证不会渲染出 'rgba(NaN,…)' 这种空图。
 */
export function alpha(hex: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex).trim())
  if (!m) return `rgba(46, 107, 74, ${a})`
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}
