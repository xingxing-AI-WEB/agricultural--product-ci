import { get, post } from '@/utils/request'

export interface FreightTemplate {
  id: number
  name: string
  baseFeeFen: number
  baseFeeText: string
  freeThresholdFen: number
  freeThresholdText: string
  minOrderFen: number
  weightBilling?: boolean
  firstWeightG?: number
  extraWeightFeeFen?: number
  extraWeightFeeText?: string
  remoteProvinces: string[]
  remoteSurchargeFen: number
  remoteSurchargeText: string
  enabled: boolean
  updateTime: string
}

export const freightApi = {
  list: () => get<{ list: FreightTemplate[]; total: number }>('/admin/freight-template/list'),
  save: (data: Record<string, unknown>) => post<FreightTemplate>('/admin/freight-template/save', data),
  toggle: (id: number) => post<FreightTemplate>('/admin/freight-template/toggle', { id }),
}
