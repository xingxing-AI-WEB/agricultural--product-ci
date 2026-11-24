/**
 * 输出安全工具：对后端下发的 URL 做协议校验，防止 `javascript:` 等伪协议
 * 被绑定到 :href 后点击执行（存储型 XSS 向量）。
 * 仅放行 http/https 与站内相对路径，其余返回空串（调用方可用 v-if 隐藏）。
 */
export function safeUrl(raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  // 站内相对路径：以单个 / 开头（排除 // 协议相对 URL）
  if (s.startsWith('/') && !s.startsWith('//')) return s
  try {
    const u = new URL(s, window.location.origin)
    return u.protocol === 'http:' || u.protocol === 'https:' ? s : ''
  } catch {
    return ''
  }
}

/** 取错误的安全摘要（只保留 message/code，避免把含 token 的请求配置打进日志） */
export function errBrief(e: unknown): string {
  if (e == null) return ''
  if (typeof e === 'string') return e
  const o = e as { message?: unknown; code?: unknown }
  const msg = typeof o.message === 'string' ? o.message : String(e)
  const code = o.code != null ? ` (${String(o.code)})` : ''
  return msg + code
}
