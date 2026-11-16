/** 商品录入前端预检：与服务端 server/src/goodsValidation.js 同源口径。 */

export const MAX_NAME_LEN = 30
export const MAX_PRICE_FEN = 99999999
export const MAX_STOCK = 999999

const BANNED = [
  { category: '极限词', words: ['最好', '最佳', '最优', '最强', '最高级', '最低价', '第一', '顶级', '国家级', '世界级', '绝无仅有', '独一无二', '史无前例', '万能', '百分百', '100%有效'] },
  { category: '医疗功效', words: ['治疗', '治愈', '根治', '包治百病', '药效', '抗癌', '降血压', '降血糖', '增强免疫', '预防疾病', '疗效'] },
  { category: '站外导流', words: ['微信号', '加微信', '加V', 'QQ号', '联系方式', '扫码加', '私聊'] },
]

const BANNED_MAP: Record<string, string> = {}
BANNED.forEach((group) => group.words.forEach((word) => (BANNED_MAP[word.toLowerCase()] = group.category)))

/** 返回命中词，保持出现顺序；用于在表单里逐个高亮。extraWords = 运营词库里新加的词 */
export function findBannedWords(text: string, extraWords?: string[], includeDefaults = true): string[] {
  const src = String(text || '')
  const lower = src.toLowerCase()
  const hits: string[] = []
  if (includeDefaults) {
    Object.keys(BANNED_MAP).forEach((word) => {
      if (lower.includes(word) && !hits.includes(word)) hits.push(word)
    })
  }
  ;(extraWords || []).forEach((word) => {
    const w = String(word || '').toLowerCase()
    if (w && lower.includes(w) && !hits.includes(word)) hits.push(word)
  })
  return hits
}

export function bannedMessage(hits: string[]): string {
  return `商品文案包含违禁词：${hits.join('、')}，请修改后再提交`
}

/** 商品名：非空、≤30 字、无违禁词 */
export function checkName(name: string, extraWords?: string[], includeDefaults = true): string {
  const text = String(name || '').trim()
  if (!text) return '请填写商品名称'
  if (Array.from(text).length > MAX_NAME_LEN) return `商品名称最多 ${MAX_NAME_LEN} 个字`
  const hits = findBannedWords(text, extraWords, includeDefaults)
  if (hits.length) return bannedMessage(hits)
  return ''
}

export interface ParsedPrice {
  ok: boolean
  fen: number
  message: string
}

/** 价格输入（元字符串）→ 分；超过两位小数显式报错，不静默四舍五入 */
export function parsePriceInput(input: string): ParsedPrice {
  const text = String(input == null ? '' : input).trim()
  if (!text) return { ok: false, fen: 0, message: '请输入商品价格' }
  if (!/^\d+(\.\d+)?$/.test(text)) return { ok: false, fen: 0, message: '请输入正确的商品价格' }
  const parts = text.split('.')
  if (parts[1] && parts[1].length > 2) {
    return { ok: false, fen: 0, message: '商品价格最多保留两位小数' }
  }
  const fen = Math.round(Number(text) * 100)
  if (!Number.isFinite(fen)) return { ok: false, fen: 0, message: '请输入正确的商品价格' }
  if (fen <= 0) return { ok: false, fen: 0, message: '商品价格必须大于 0' }
  if (fen > MAX_PRICE_FEN) {
    return { ok: false, fen: 0, message: `商品价格不能超过 ¥${(MAX_PRICE_FEN / 100).toFixed(2)}` }
  }
  return { ok: true, fen, message: '' }
}

export interface ParsedStock {
  ok: boolean
  value: number
  message: string
}

/** 库存输入 → 非负整数；小数/负数显式报错 */
export function parseStockInput(input: string): ParsedStock {
  const text = String(input == null ? '' : input).trim()
  if (!text) return { ok: false, value: 0, message: '请输入库存' }
  if (!/^\d+$/.test(text)) {
    // 负号 / 小数点 / 其它字符都归到整数错误，文案与后端一致
    if (/^-/.test(text)) return { ok: false, value: 0, message: '库存不能为负数' }
    return { ok: false, value: 0, message: '库存必须为整数' }
  }
  const n = Number(text)
  if (!Number.isSafeInteger(n)) return { ok: false, value: 0, message: '库存必须为整数' }
  if (n > MAX_STOCK) return { ok: false, value: 0, message: `库存不能超过 ${MAX_STOCK} 件` }
  return { ok: true, value: n, message: '' }
}
