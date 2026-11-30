import { post } from '@/utils/request'

/**
 * AI 辅助文案生成（问题4：商品故事 / 产地工艺说明农户难写）
 *
 * 后端契约（server/src/routes/admin/ai.js）：
 *   POST /api/admin/ai/goods-story
 *   resp { text: string; degraded?: boolean; reason?: string }
 *
 * `degraded=true` 表示后端未配置大模型（LLM_API_KEY 缺失 / 调用失败），
 * 已用本地模板兜底生成 —— 前端**仍然要回填**，只是提示一句「已使用模板文案」，
 * 不能让运营白等或填不了表。
 */
export interface GoodsStoryPayload {
  /** 商品名，如「高山有机番茄 3斤装」 */
  goodsName: string
  categoryKey?: string
  /** 分类中文名，如「时令蔬菜」 */
  categoryName?: string
  farmerName?: string
  /** 去重后的地区文本，如「天津市武清区」 */
  farmerRegion?: string
  /** 残疾类型，如「肢体」 */
  disabilityType?: string
  /** 经营类型，如「种植」 */
  businessType?: string
  /** 农户自己填的卖点，作为润色输入 */
  highlights?: string
}

export interface GoodsStoryResult {
  text: string
  /** true = 后端未配置大模型，已用本地模板兜底 */
  degraded?: boolean
  reason?: string
}

export const aiApi = {
  /** 生成 / 润色商品助残故事宣传语 */
  goodsStory: (payload: GoodsStoryPayload) =>
    post<GoodsStoryResult>('/admin/ai/goods-story', payload as unknown as Record<string, unknown>),
}
