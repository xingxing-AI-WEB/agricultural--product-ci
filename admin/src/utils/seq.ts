/**
 * 列表加载竞态守卫。
 *
 * 场景：运营快速连切筛选（订单「全部 → 待付款 → 待发货」），三个请求并发；
 * 先发的慢请求后返回，会把后发的结果覆盖掉 —— 列表内容与选中的 tab 对不上。
 * 本地 mock 响应快、生产 MySQL 快照 + 跨地域网络下这个概率明显上升。
 *
 * 用法（每页 3 行）：
 * ```ts
 * const guard = createLoadGuard()
 * async function load() {
 *   const my = guard.start()
 *   loading.value = true
 *   try {
 *     const res = await goodsApi.list({ ...query })
 *     if (!guard.isLatest(my)) return       // 有更新的请求了，丢弃本次结果
 *     list.value = res.list
 *     total.value = res.total
 *   } finally {
 *     if (guard.isLatest(my)) loading.value = false   // 过期请求不要抢着关遮罩
 *   }
 * }
 * ```
 *
 * 注意：`finally` 里也要判 `isLatest`。否则过期请求返回时会把最新请求的
 * loading 关掉 —— 遮罩消失但列表还没到，用户会以为「筛出来是空的」。
 */

export interface LoadGuard {
  /** 开始一次加载，返回本次调用的序号 */
  start(): number
  /** 本次调用是否仍然是最新的一次 */
  isLatest(seq: number): boolean
}

export function createLoadGuard(): LoadGuard {
  let seq = 0
  return {
    start() {
      seq += 1
      return seq
    },
    isLatest(n: number) {
      return n === seq
    },
  }
}
