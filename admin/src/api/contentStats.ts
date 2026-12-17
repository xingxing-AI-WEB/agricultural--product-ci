import { get } from '@/utils/request'

/** 内容效果漏斗行（视频 / 农户 / 商品三个维度同构） */
export interface ContentStatRow {
  storyVideoId?: number
  farmerId?: number
  goodsId?: number
  name?: string
  title?: string
  farmerName?: string
  exposure: number
  play: number
  playRate: number
  complete: number
  completeRate: number
  avgDwellSec: number
  toStore: number
  storeRate: number
  share: number
  skip: number
  orderCount: number
  orderAmountFen: number
  orderRate: number
}

export interface ContentStatsOverview {
  range: string
  window: { start: number; end: number }
  summary: ContentStatRow
  videos: ContentStatRow[]
  farmers: ContentStatRow[]
  goods: ContentStatRow[]
}

export interface BoostRoiRow {
  id: number
  orderNo: string
  farmerId: number
  shopName: string
  cycle: string
  cycleText: string
  startAt: number
  endAt: number
  status: number
  costFen: number
  loveCost: number
  orderCount: number
  amountFen: number
  roi: number | null
}

export const contentStatsApi = {
  overview: (range: string) => get<ContentStatsOverview>('/admin/content-stats/overview', { range }),
  boostRoi: (range: string) =>
    get<{ rows: BoostRoiRow[] }>('/admin/content-stats/boost-roi', { range }),
}
