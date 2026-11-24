/**
 * 页面加载统一兜底（2026-11-23）
 *
 * 背景：request 层在接口失败时已经弹过 ElMessage，但仍然会 `throw`。
 * 页面若在 onMounted 里直接 `await load()`，且只写了 try/finally 没有 catch，
 * 异常就会冒到 Vue 的挂载钩子，变成：
 *   Unhandled error during execution of mounted hook
 * 用户看到的是一块没有数据的空壳，控制台只留一条未捕获异常，排查时极难定位。
 *
 * 用法（每个页面一行）：
 *   onMounted(() => runLoad(load))
 *   await runLoad(() => Promise.all([loadA(), loadB()]))
 *
 * 兜底行为：捕获异常 → 写入 pageLoadState → 布局顶部统一展示一条提示。
 * 页面不需要各自实现 loadError；已实现的（如商家页）保留，横幅不会重复出现。
 *
 * 错误隔离（2026-11-23 二次修复）：
 * - 按「当前路由 + 加载键」存储错误，切页/迟到请求不会把错误串到新页面；
 * - runLoad 开始前先清掉自己的旧错误，重试成功后横幅自动消失；
 * - 同页多个加载各自用独立 key，失败信息聚合展示，不再互相覆盖。
 */
import { reactive } from 'vue'
import { BizError } from './request'
import { beginLoadContext, endLoadContext, setRequestSuccessHandler } from './uiFlags'

export const pageLoadState = reactive({ message: '' })

/** key = `${routeKey}::${loadKey}`，value = 给用户看的错误文案 */
const errors = new Map<string, string>()

/** 路由身份：后台使用 hash 路由，取 hash（含 query）作为页面标识 */
function currentRouteKey(): string {
  if (typeof window === 'undefined') return '/'
  const hash = window.location.hash.replace(/^#/, '')
  return hash || window.location.pathname || '/'
}

/** 把当前页面的错误汇总成一条横幅文案（最多展示 3 条，避免撑爆头部） */
function syncMessage(): void {
  const prefix = `${currentRouteKey()}::`
  const messages: string[] = []
  errors.forEach((value, key) => {
    if (key.startsWith(prefix) && !messages.includes(value)) messages.push(value)
  })
  if (messages.length === 0) {
    pageLoadState.message = ''
    return
  }
  const shown = messages.slice(0, 3).join('；')
  pageLoadState.message = messages.length > 3 ? `${shown}；等 ${messages.length} 项` : shown
}

/**
 * 清空错误。
 * - 不传 key：清空全部（切页、用户关闭横幅时使用）；
 * - 传 key：只清当前路由下该加载项的错误（页面内重试时使用）。
 */
export function clearLoadError(key?: string): void {
  if (key) errors.delete(`${currentRouteKey()}::${key}`)
  else errors.clear()
  syncMessage()
}

/**
 * 供「自己 catch 但不想静默」的页面显式上报。
 * 例：列表页 catch 后清空列表，同时要让用户知道是接口挂了，而不是"本来就没数据"。
 * key 建议与包裹该加载的 runLoad 保持一致，这样重试成功后能自动清掉。
 */
export function setLoadError(e: unknown, key = 'manual'): void {
  // 允许直接传一句已经组织好的文案（如“自动刷新已暂停”）
  errors.set(`${currentRouteKey()}::${key}`, typeof e === 'string' ? e : toReadableError(e))
  syncMessage()
}

/**
 * 把各种异常翻译成一句人话：
 * - BizError：后端业务错误，message 本身就是给用户看的，直接用；
 * - 网络断开 / 5xx：给人话，不暴露 "Request failed with status code 500" 这种原文。
 */
export function toReadableError(e: unknown): string {
  if (e instanceof BizError) return e.message || '加载失败'
  const err = e as
    | { code?: string; status?: number; response?: { status?: number }; message?: string }
    | null
    | undefined
  if (err?.code === 'ERR_NETWORK') return '网络异常，请检查服务端是否可用'
  const status = err?.status ?? err?.response?.status
  if (typeof status === 'number') {
    if (status === 401 || status === 403) return '登录已失效或没有访问权限，请重新登录'
    if (status >= 500) return '服务端暂时不可用，请稍后重试'
    return `请求失败（${status}），请稍后重试`
  }
  return '数据加载失败，请稍后重试'
}

/**
 * 包裹一次加载：永不抛出，失败时写入全局提示。
 * key 默认取函数名（load / loadList / loadSummary…），同名加载视为同一项，
 * 这样「重试同一个 load」会先清掉自己的旧错误，而不会误伤同页其它加载。
 */
export async function runLoad(fn: () => Promise<unknown>, key?: string): Promise<void> {
  const loadKey = key || fn.name || 'anonymous'
  const routeKey = currentRouteKey()
  const entry = `${routeKey}::${loadKey}`

  // 开始新一次加载：先清掉这一项上一次的失败，成功后横幅自然消失
  errors.delete(entry)
  syncMessage()

  // 这段时间内的接口失败由页面横幅统一提示，请求层不再弹 toast
  beginLoadContext()
  try {
    await fn()
  } catch (e) {
    // 页面已经切走：不要把旧页面的失败写到新页面
    if (currentRouteKey() !== routeKey) return
    errors.set(entry, toReadableError(e))
    syncMessage()
  } finally {
    endLoadContext()
  }
}

/**
 * 任何接口成功都说明服务已恢复：清掉「未归属具体加载项」的旧横幅。
 * 只清 manual / unhandled，不动 keyed 的加载项错误，避免一个成功盖掉另一个模块的失败。
 */
setRequestSuccessHandler(() => {
  const prefix = `${currentRouteKey()}::`
  errors.delete(`${prefix}manual`)
  errors.delete(`${prefix}unhandled`)
  syncMessage()
})
