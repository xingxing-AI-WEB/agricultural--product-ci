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

/** 分 → `¥128` / `¥128.5万` 形态（用于 KPI，按「万」聚合） */
export function formatWan(fen: number | null | undefined): string {
  const yuanVal = Number(fen ?? 0) / 100
  if (Math.abs(yuanVal) >= 10000) {
    const wan = yuanVal / 10000
    return `¥${trimZero(wan.toFixed(1))}万`
  }
  return `¥${trimZero(yuanVal.toFixed(2))}`
}

/** 分 → 万元数值（用于图表标签，如 `4.2`） */
export function fen2wanValue(fen: number | null | undefined): number {
  return Number(((Number(fen ?? 0) / 100 / 10000)).toFixed(2))
}

function trimZero(s: string): string {
  return s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')
}
