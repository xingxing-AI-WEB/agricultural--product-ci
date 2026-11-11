/** 金额工具：全链路以「分」（int）为唯一单位 */

/** 分 → 元（字符串，两位小数） */
export function fen2yuan(fen: number | null | undefined): string {
  const n = Number(fen ?? 0)
  if (!Number.isFinite(n)) return '0.00'
  return (n / 100).toFixed(2)
}

/** 分 → 带千分位的元 */
export function fen2yuanThousands(fen: number | null | undefined): string {
  const s = fen2yuan(fen)
  const [int, dec] = s.split('.')
  return `${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${dec}`
}

/** 元 → 分（整数） */
export function yuan2fen(yuan: number | string): number {
  return Math.round(Number(yuan) * 100)
}

/** 分 → `¥12.80` */
export function formatPrice(fen: number | null | undefined): string {
  return `¥${fen2yuan(fen)}`
}

/**
 * 分 → KPI 自适应金额。
 * ¥999.00 / ¥1千 / ¥1.23千 / ¥2万 / ¥12.5万
 * 交易明细仍使用 fen2yuan，避免把实际结算金额四舍五入后用于对账。
 */
export function formatAmountCompact(fen: number | null | undefined): string {
  const n = Number(fen ?? 0)
  if (!Number.isFinite(n)) return '¥0.00'
  const sign = n < 0 ? '-' : ''
  const yuan = Math.abs(n) / 100
  if (yuan < 1000) return sign + '¥' + trimZero(yuan.toFixed(2))

  if (yuan < 10000) {
    const thousand = compactScaled(yuan / 1000)
    if (thousand < 10) return sign + '¥' + trimZero(thousand.toFixed(2)) + '千'
  }
  return sign + '¥' + trimZero(compactScaled(yuan / 10000).toFixed(2)) + '万'
}

/** 兼容旧代码；新代码统一使用 formatAmountCompact。 */
export const formatWan = formatAmountCompact

/** 分 → 万元数值（用于图表标签，如 `4.2`） */
export function fen2wanValue(fen: number | null | undefined): number {
  return Number(((Number(fen ?? 0) / 100 / 10000)).toFixed(2))
}

function trimZero(s: string): string {
  return s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')
}

function compactScaled(value: number): number {
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2
  return Number(value.toFixed(digits))
}
