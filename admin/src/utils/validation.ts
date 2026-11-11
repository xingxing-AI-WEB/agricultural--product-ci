/** 运营端营业信息共用校验，规则与 server/src/inputValidation.js 对齐。 */

const MOBILE_RE = /^1[3-9]\d{9}$/
const LANDLINE_RE = /^0\d{2,3}-?\d{7,8}$/
const BUSINESS_HOURS_RE = /^(?:[01]\d|2[0-3]):[0-5]\d-(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/

export function isValidPhone(value: string): boolean {
  const text = String(value || '').trim()
  return MOBILE_RE.test(text) || LANDLINE_RE.test(text)
}

export function isValidBusinessHours(value: string): boolean {
  const text = String(value || '').trim()
  if (!text) return false
  // 服务端 inputValidation.js 同时接受中英文逗号/分号，前端不能更严
  return text.split(/[,，;；]/).every((raw) => {
    const range = raw.trim()
    if (!BUSINESS_HOURS_RE.test(range)) return false
    const [start, end] = range.split('-')
    return start !== end
  })
}
