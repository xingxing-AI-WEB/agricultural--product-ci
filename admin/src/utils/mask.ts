/** 脱敏工具：运营端列表/详情默认脱敏（主文档 4.4 合规硬要求） */

/** 姓名脱敏：张*伟 / 李*芳 */
export function maskName(name: string | null | undefined): string {
  const s = String(name ?? '').trim()
  if (!s) return '-'
  if (s.length === 1) return s
  if (s.length === 2) return `${s[0]}*`
  return `${s[0]}${'*'.repeat(Math.min(s.length - 2, 2))}${s[s.length - 1]}`
}

/** 手机号脱敏：138****8888 */
export function maskPhone(phone: string | null | undefined): string {
  const s = String(phone ?? '').trim()
  if (s.length < 7) return s || '-'
  return `${s.slice(0, 3)}****${s.slice(-4)}`
}

/** 身份证脱敏：110***********1234 */
export function maskIdCard(id: string | null | undefined): string {
  const s = String(id ?? '').trim()
  if (s.length < 8) return s || '-'
  return `${s.slice(0, 3)}${'*'.repeat(s.length - 7)}${s.slice(-4)}`
}

/** 地址脱敏：仅保留省市级 */
export function maskAddress(addr: string | null | undefined): string {
  const s = String(addr ?? '').trim()
  if (!s) return '-'
  return `${s.slice(0, 6)}***`
}

export function maskByType(value: string | null | undefined, type: 'name' | 'phone' | 'idcard' | 'address'): string {
  switch (type) {
    case 'phone':
      return maskPhone(value)
    case 'idcard':
      return maskIdCard(value)
    case 'address':
      return maskAddress(value)
    default:
      return maskName(value)
  }
}
