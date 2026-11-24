/**
 * 页面加载上下文标记（2026-11-23）
 *
 * runLoad 包裹的加载由页面级横幅统一提示，请求层不再逐条弹 ElMessage，
 * 避免同一次失败既弹 toast 又显示横幅。
 *
 * 独立成模块是为了避免 request.ts ↔ pageLoad.ts 的循环依赖。
 */
let loadContextDepth = 0

export function beginLoadContext(): void {
  loadContextDepth += 1
}

export function endLoadContext(): void {
  loadContextDepth = Math.max(0, loadContextDepth - 1)
}

/** 当前是否处于页面级加载上下文（请求层据此静默） */
export function isLoadContext(): boolean {
  return loadContextDepth > 0
}

/**
 * 请求成功回调：用于清掉「未归属到具体加载项」的旧错误。
 * 典型场景：页面查询按钮直接调用 load()，失败后由全局 unhandledrejection 记了一条横幅；
 * 用户重试成功时没有经过 runLoad，需要一个成功信号把旧横幅收掉。
 */
let requestSuccessHandler: (() => void) | null = null

export function setRequestSuccessHandler(fn: (() => void) | null): void {
  requestSuccessHandler = fn
}

export function notifyRequestSuccess(): void {
  if (requestSuccessHandler) requestSuccessHandler()
}
