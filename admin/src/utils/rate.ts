/**
 * 比例换算与空值处理工具（分账参数配置专用）
 *
 * 铁律（改动文档 1.2 / 1.3）：
 * - 比例一律「万分比」整数存储与传输（bp），界面上给人看百分比（%）；
 * - 空 ≠ 0：留空代表「未设置，继承上层」，绝不能 `|| 0` 把继承语义抹掉；
 * - 浮点不进后端：pct2bp 先乘 100 再取整（0.01% = 1bp，两位小数精度）。
 */

/** 万分比 → 百分比数值（6800 → 68）；null/undefined 原样返回（空值语义） */
export function bp2pct(bp: number | null | undefined): number | null {
  if (bp === null || bp === undefined) return null
  return Math.round(bp) / 100
}

/** 百分比数值 → 万分比（68 → 6800；'' / null / undefined → null，空值不提交） */
export function pct2bp(pct: number | string | null | undefined): number | null {
  if (pct === null || pct === undefined || pct === '') return null
  const n = Number(pct)
  if (!Number.isFinite(n)) return null
  return Math.round(n * 100)
}

/** 万分比 → 百分比展示文案（6800 → '68%'；空 → fallback） */
export function bp2pctText(bp: number | null | undefined, fallback = '未设置'): string {
  if (bp === null || bp === undefined) return fallback
  return bp2pct(bp) + '%'
}

/**
 * 小数比例 → 百分比文案（0.2473 → '24.73%'；0.0035 → '0.35%'；0.25 → '25%'）
 *
 * 佣金记录里的 rate 是 4 位小数（后端 `Math.round(x*10000)/10000`），
 * 不能用 toFixed(0) 取整：0.0035 会被打成「0%」，24.73% 会被打成「25%」，
 * 让运营看到「基数 × 比例 ≠ 佣金」的假账。
 * 用整数运算规整到 2 位百分比，避免浮点尾巴。
 */
export function ratio2pctText(ratio: number | null | undefined, fallback = '—'): string {
  const n = Number(ratio)
  if (ratio === null || ratio === undefined || !Number.isFinite(n)) return fallback
  return String(Math.round(n * 1e6) / 1e4) + '%'
}

/**
 * 剔除空值字段（保存 payload 用）。
 * 规则：null / undefined / '' 视为「未设置」剔除；0 / false / 数字 0 保留。
 * 例外字段（'' 有业务语义的，如 noReferrerOwner=''=挂起）由调用方单独补回。
 */
export function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(obj)) {
    const v = obj[k]
    if (v === null || v === undefined || v === '') continue
    out[k] = v
  }
  return out as Partial<T>
}
