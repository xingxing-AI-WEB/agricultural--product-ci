import { get, post } from '@/utils/request'
import type { PageResult } from './types'

export interface FarmerStoreItem {
  storeId: number
  farmerId: number
  storeName: string
  farmerName: string
  contactName: string
  phoneMasked: string
  intro: string
  logo: string
  dispatchContactName: string
  dispatchPhoneMasked: string
  dispatchAddress: string
  dispatchRegion: string
  dispatchConfigured: boolean
  status: string
  goodsCount: number
  onSaleCount: number
  pendingShipCount: number
  createTime: string
  updateTime: string
}

export interface PickupPointItem {
  pickupPointId: number
  storeId: number
  farmerId: number
  name: string
  farmerName: string
  pointType: string
  pointTypeText: string
  contactName: string
  phoneMasked: string
  province: string
  city: string
  district: string
  address: string
  businessHours: string
  pickupEnabled: boolean
  status: string
}

export const storeApi = {
  list: (params: Record<string, unknown>) => get<PageResult<FarmerStoreItem>>('/admin/store/list', params),
  save: (data: Record<string, unknown>) => post<FarmerStoreItem>('/admin/store/save', data),
  points: (params: Record<string, unknown>) =>
    get<PageResult<PickupPointItem>>('/admin/pickup-point/list', params),
  savePoint: (data: Record<string, unknown>) =>
    post<PickupPointItem>('/admin/pickup-point/save', data),
}
