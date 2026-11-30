/**
 * 上传会话持久化（跨刷新断点续传的钥匙）
 *
 * 从 `uploadChunk.ts` 抽出来的**纯逻辑模块**，零依赖：
 * 不引 axios、不碰 DOM，所以能被 Node 直接跑起来做单元测试。
 *
 * 要解决的问题：分片上传的 `uploadId` 原先只存在 Vue 组件内存里，
 * 刷新页面就丢了，120MB 得从 0 传。这里按**文件指纹**把会话号存进 localStorage，
 * 刷新后重选同一个文件仍能续传。
 *
 * 续传窗口 = 前后端「短的那个」：服务端 `uploadChunked.SESSION_TTL_MS` 与这里的
 * SESSION_TTL_MS 都是 **24h**（两侧必须同步改，否则窗口被短的那侧吃掉）。
 */

const STORE_KEY = 'xz.upload.sessions'
/** 会话保留时长：24h 后视为过期清理（服务端那边是 2h TTL，这里宽松些） */
const SESSION_TTL_MS = 24 * 60 * 60 * 1000

export interface StoredSession {
  uploadId: string
  /** 上次活跃时间，用于清理陈旧会话 */
  updatedAt: number
  /** 校验用：换了个同名文件就不该续传旧会话 */
  name: string
  totalBytes: number
}

/**
 * 文件指纹：`name|size|lastModified`。
 *
 * 为什么不做内容哈希：120MB 全读一遍算 SHA 要好几秒，还得把整份文件缓冲进内存，
 * 正好抵消分片上传省下的东西。`name+size+lastModified` 是业界断点续传的通用做法，
 * 同一个文件在原地被改写而三个字段都不变的概率可忽略。
 *
 * 注意：**只在同一台机器、同一个浏览器**内匹配 —— 这正是需求（刷新页面后续传）。
 */
export function fileFingerprint(name: string, file: { size: number; lastModified?: number }): string {
  const last = (file as { lastModified?: number }).lastModified || 0
  return `${name}|${file.size}|${last}`
}

/** localStorage 抽象：便于测试注入假实现；隐私模式下取不到就退化为「无跨刷新续传」 */
type Storage = { getItem(k: string): string | null; setItem(k: string, v: string): void }

function defaultStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

export function readStore(storage?: Storage | null): Record<string, StoredSession> {
  const s = storage === undefined ? defaultStorage() : storage
  if (!s) return {}
  try {
    const raw = s.getItem(STORE_KEY)
    return raw ? (JSON.parse(raw) as Record<string, StoredSession>) : {}
  } catch {
    return {}
  }
}

export function writeStore(map: Record<string, StoredSession>, storage?: Storage | null): void {
  const s = storage === undefined ? defaultStorage() : storage
  if (!s) return
  try {
    s.setItem(STORE_KEY, JSON.stringify(map))
  } catch {
    /* 存不下就算了，续传退化为会话内续传 */
  }
}

/** 清掉过期会话，避免 localStorage 无限膨胀 */
export function sweepStore(
  map: Record<string, StoredSession>,
  now = Date.now(),
): Record<string, StoredSession> {
  const out: Record<string, StoredSession> = {}
  Object.keys(map).forEach((k) => {
    const v = map[k]
    if (v && now - Number(v.updatedAt || 0) < SESSION_TTL_MS) out[k] = v
  })
  return out
}

/** 读出该文件上次未完成的会话号（没有则空串） */
export function readStoredUploadId(fp: string, storage?: Storage | null): string {
  if (!fp) return ''
  const map = sweepStore(readStore(storage))
  return map[fp]?.uploadId || ''
}

/** 记录/刷新会话（每片成功后都刷 updatedAt，活跃会话不会被误清） */
export function storeUpload(fp: string, session: StoredSession, storage?: Storage | null): void {
  if (!fp) return
  const map = sweepStore(readStore(storage))
  map[fp] = session
  writeStore(map, storage)
}

/** 上传成功 / 主动放弃后清掉，别留脏会话 */
export function clearStoredUpload(fp: string, storage?: Storage | null): void {
  if (!fp) return
  const map = readStore(storage)
  delete map[fp]
  writeStore(map, storage)
}
