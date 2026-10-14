/** 时间工具 */

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

export function toDate(v: string | number | Date | null | undefined): Date | null {
  if (v === null || v === undefined || v === '') return null
  const d = v instanceof Date ? v : new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}

/** 2026-09-29 */
export function formatDate(v: string | number | Date | null | undefined): string {
  const d = toDate(v)
  if (!d) return '-'
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 09-28 16:40 */
export function formatShortTime(v: string | number | Date | null | undefined): string {
  const d = toDate(v)
  if (!d) return '-'
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 2026-09-29 10:12:33 */
export function formatDateTime(v: string | number | Date | null | undefined): string {
  const d = toDate(v)
  if (!d) return '-'
  return `${formatDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 距今天数（用于「提交于 2 天前」） */
export function daysAgoText(v: string | number | Date | null | undefined): string {
  const d = toDate(v)
  if (!d) return '-'
  const diff = Date.now() - d.getTime()
  const day = Math.floor(diff / 86400000)
  if (day <= 0) {
    const hour = Math.floor(diff / 3600000)
    return hour <= 0 ? '刚刚' : `${hour} 小时前`
  }
  return `${day} 天前`
}

/** 15 分钟倒计时文案 */
export function countdownText(ms: number): string {
  if (ms <= 0) return '00:00'
  const total = Math.floor(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${pad(m)}:${pad(s)}`
}

export interface RangeValue {
  start: string
  end: string
}

/** 常见时间范围 → [start, end]（ISO 字符串） */
export function resolveRange(key: string, custom?: [string, string] | null): RangeValue {
  const end = new Date()
  end.setHours(23, 59, 59, 999)
  const start = new Date()
  start.setHours(0, 0, 0, 0)

  if (key === 'custom' && custom?.length === 2) {
    return { start: `${custom[0]}T00:00:00`, end: `${custom[1]}T23:59:59` }
  }
  if (key === 'month') {
    start.setDate(1)
    return { start: start.toISOString(), end: end.toISOString() }
  }
  const days = key === '30d' ? 30 : 7
  start.setDate(start.getDate() - (days - 1))
  return { start: start.toISOString(), end: end.toISOString() }
}
