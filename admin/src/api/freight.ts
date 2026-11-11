import { get, post } from '@/utils/request'

export interface FreightTemplate {
  id: number
  name: string
  baseFeeFen: number
  baseFeeText: string
  freeThresholdFen: number
  freeThresholdText: string
  minOrderFen: number
  packagingWeightG?: number
  weightBilling?: boolean
  firstWeightG?: number
  extraWeightFeeFen?: number
  extraWeightFeeText?: string
  remoteProvinces: string[]
  remoteSurchargeFen: number
  remoteSurchargeText: string
  regionRules: {
    id: string
    name: string
    provinces: string[]
    default: boolean
    disabled: boolean
    firstWeightG: number
    firstFeeFen: number
    firstFeeText: string
    extraWeightUnitG: number
    extraFeeFen: number
    extraFeeText: string
    freeThresholdFen: number
    freeThresholdText: string
  }[]
  enabled: boolean
  updateTime: string
}

export interface FreightDefaults {
  baseFeeFen: number
  freeThresholdFen: number
  minOrderFen: number
  packagingWeightG: number
  weightBilling: boolean
  firstWeightG: number
  extraWeightFeeFen: number
  remoteProvinces: string[]
  remoteSurchargeFen: number
  regionRules: FreightTemplate['regionRules']
}

export const freightApi = {
  options: () => get<{ defaults: FreightDefaults }>('/admin/freight-template/options'),
  list: () => get<{ list: FreightTemplate[]; total: number }>('/admin/freight-template/list'),
  save: (data: Record<string, unknown>) => post<FreightTemplate>('/admin/freight-template/save', data),
  toggle: (id: number) => post<FreightTemplate>('/admin/freight-template/toggle', { id }),
}
