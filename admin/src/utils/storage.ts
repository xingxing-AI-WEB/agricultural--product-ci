/** 本地存储封装（带命名空间与 JSON 容错） */

const NS = 'xiangzhu_admin__'

export const storage = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(NS + key)
      if (!raw) return fallback
      return JSON.parse(raw) as T
    } catch {
      return fallback
    }
  },
  set(key: string, value: unknown): void {
    try {
      localStorage.setItem(NS + key, JSON.stringify(value))
    } catch {
      /* ignore quota errors */
    }
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(NS + key)
    } catch {
      /* ignore */
    }
  },
}

export const TOKEN_KEY = 'token'
export const USER_KEY = 'user'
