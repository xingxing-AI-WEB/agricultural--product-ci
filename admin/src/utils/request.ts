/** 统一请求封装：鉴权 / 错误码 / loading / Mock 分流 */

import axios, { type AxiosRequestConfig } from 'axios'
import { ElMessage } from 'element-plus'
import { storage, TOKEN_KEY, USER_KEY } from './storage'
import { isLoadContext, notifyRequestSuccess } from './uiFlags'

export interface ApiResponse<T = unknown> {
  code: number
  message: string
  data: T
  traceId: string
}

/** 业务错误：带上后端错误码，调用方要按码分流（如 40106 未激活 → 跳激活页） */
export class BizError extends Error {
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.name = 'BizError'
    this.code = code
  }
}

export interface RequestOptions {
  url: string
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  params?: Record<string, unknown>
  data?: Record<string, unknown>
  /** 静默：不弹全局错误提示，由调用方处理 */
  silent?: boolean
}

const USE_MOCK = import.meta.env.VITE_USE_MOCK === 'true'
const API_BASE = import.meta.env.VITE_API_BASE || '/api'

let onUnauthorized: (() => void) | null = null

export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn
}

function getToken(): string {
  return storage.get<string>(TOKEN_KEY, '')
}

function handleUnauthorized(): void {
  storage.remove(TOKEN_KEY)
  storage.remove(USER_KEY)
  if (onUnauthorized) onUnauthorized()
}

const http = axios.create({
  baseURL: API_BASE,
  timeout: 15000,
})

http.interceptors.request.use((config) => {
  const token = getToken()
  if (token) {
    config.headers = config.headers ?? {}
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

export async function request<T = unknown>(options: RequestOptions): Promise<T> {
  const method = options.method ?? 'GET'
  const silent = options.silent ?? false

  try {
    let res: ApiResponse<T>

    if (USE_MOCK) {
      const { handleMockRequest } = await import('@/mock')
      res = (await handleMockRequest<T>({
        url: `${API_BASE}${options.url}`,
        method,
        params: options.params,
        data: options.data,
        token: getToken(),
      })) as ApiResponse<T>
    } else {
      const config: AxiosRequestConfig = {
        url: options.url,
        method,
        params: options.params,
        data: options.data,
      }
      const raw = await http.request<ApiResponse<T>>(config)
      res = raw.data
    }

    if (res.code === 0) {
      // 服务已恢复：清掉「未归属具体加载项」的旧横幅（如查询按钮直接 load 的失败）
      notifyRequestSuccess()
      return res.data
    }

    if (res.code >= 40100 && res.code < 40200) {
      handleUnauthorized()
      // 页面级加载由顶部横幅统一提示，避免同一次失败既弹 toast 又出横幅
      if (!silent && !isLoadContext()) ElMessage.error(res.message || '登录已失效，请重新登录')
      throw new BizError(res.code, res.message || 'unauthorized')
    }

    if (!silent && !isLoadContext()) ElMessage.error(res.message || '操作失败')
    throw new BizError(res.code, res.message || 'business error')
  } catch (err) {
    // HTTP 层 401/403：axios 对非 2xx 直接 reject，走不到上面的业务码判断。
    // 若后端以标准 HTTP 状态表达会话失效，这里必须同样触发登出，否则会话卡死。
    const ax = err as { response?: { status?: number }; code?: string }
    if (ax?.response?.status === 401) {
      handleUnauthorized()
      if (!silent && !isLoadContext()) ElMessage.error('登录已失效，请重新登录')
      throw new BizError(40101, 'unauthorized')
    }
    if (ax?.code === 'ERR_NETWORK') {
      if (!silent && !isLoadContext()) ElMessage.error('网络异常，请检查服务端是否可用')
    }
    throw err
  }
}

export const get = <T = unknown>(url: string, params?: Record<string, unknown>, silent = false) =>
  request<T>({ url, method: 'GET', params, silent })

export const post = <T = unknown>(url: string, data?: Record<string, unknown>, silent = false) =>
  request<T>({ url, method: 'POST', data, silent })

/**
 * raw 二进制直传（故事视频上传专用）：
 * mp4 走 base64 会膨胀 1/3，服务端对 /api/admin/upload/video 特判按二进制收。
 * mock 模式无法消费二进制，直接回占位地址保证链路演示不中断。
 */
export async function postRaw<T = unknown>(
  url: string,
  params: Record<string, unknown>,
  body: Blob | ArrayBuffer,
  silent = false,
): Promise<T> {
  if (USE_MOCK) {
    const { handleMockRequest } = await import('@/mock')
    const mocked = (await handleMockRequest<T>({
      url: `${API_BASE}${url}`,
      method: 'POST',
      params,
      data: params,
      token: getToken(),
    })) as ApiResponse<T>
    if (mocked.code === 0) return mocked.data
    throw new BizError(mocked.code, mocked.message)
  }
  try {
    const qs = new URLSearchParams()
    Object.entries(params).forEach(([k, v]) => qs.set(k, String(v)))
    const raw = await http.request<ApiResponse<T>>({
      url: `${url}?${qs.toString()}`,
      method: 'POST',
      data: body as AxiosRequestConfig['data'],
      headers: { 'Content-Type': 'application/octet-stream' },
      timeout: 600000,
    })
    const res = raw.data
    if (res.code === 0) {
      notifyRequestSuccess()
      return res.data
    }
    if (res.code >= 40100 && res.code < 40200) {
      handleUnauthorized()
      if (!silent) ElMessage.error(res.message || '登录已失效，请重新登录')
      throw new Error(res.message || 'unauthorized')
    }
    if (!silent) ElMessage.error(res.message || '操作失败')
    throw new Error(res.message || 'business error')
  } catch (err) {
    const e = err as Error & { code?: string }
    if (e?.code === 'ERR_NETWORK' && !silent) ElMessage.error('网络异常，请检查服务端是否可用')
    throw err
  }
}

export const isMockMode = USE_MOCK
