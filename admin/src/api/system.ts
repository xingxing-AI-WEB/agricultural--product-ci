import { get, post } from '@/utils/request'
import type { PageResult } from './types'
import type { PermNode } from '@/config/constants'

export interface RoleItem {
  id: number
  roleCode: string
  roleName: string
  builtin: boolean
  status: number
  remark: string
  permissions: string[]
}

export interface AdminItem {
  id: number
  account: string
  name: string
  orgName: string
  status: number
  failCount: number
  locked: boolean
  lockedUntil: number
  passwordUpdatedAt: string
  lastLoginTime: string
  roleCodes: string[]
  /** 商家归属（商家 = 店铺 = 助残农户）；两个都是 0 表示平台账号或尚未绑定 */
  shopId: number
  farmerId: number
  /** 归属主体名，列表直接展示 */
  merchantName: string
  /** true = 商家还没用激活码设密码，此时登录被 40106 拦下 */
  unactivated: boolean
}

/** 新建账号返回值：未直接给密码时下发一次性激活码 */
export interface AdminSaveResult extends AdminItem {
  activateCode?: string
  activateExpireAt?: number
  /** 该店铺/农户原本已有工号，本次只补归属（一家店只留一个工号） */
  reused?: boolean
}

export interface OperationLogItem {
  id: number
  adminId: number
  adminName: string
  module: string
  action: string
  targetId: string
  targetDesc: string
  beforeJson: string
  afterJson: string
  ip: string
  location: string
  createTime: string
  /** 操作结果（成功/失败）；后端暂未下发，列为设计稿预留，缺失时显示「—」 */
  result?: string
}

export interface MaterialLogItem {
  id: number
  farmerId: number
  farmerName: string
  adminId: number
  adminName: string
  materialType: string
  action: string
  purpose: string
  ip: string
  location: string
  createTime: string
}

export const systemApi = {
  roleList: () => get<PageResult<RoleItem>>('/admin/system/role/list'),
  roleSave: (data: Record<string, unknown>) => post<RoleItem>('/admin/system/role/save', data),
  permissionTree: () => get<PermNode[]>('/admin/system/permission/tree'),
  roleAssign: (adminId: number, roleCodes: string[]) =>
    post<AdminItem>('/admin/system/role/assign', { adminId, roleCodes }),
  adminList: () => get<PageResult<AdminItem>>('/admin/system/admin/list'),
  adminSave: (data: Record<string, unknown>) => post<AdminSaveResult>('/admin/system/admin/save', data),
  adminUnlock: (adminId: number) => post<AdminItem>('/admin/system/admin/unlock', { adminId }),
  adminResetPassword: (adminId: number, password: string) =>
    post<AdminItem>('/admin/system/admin/reset-password', { adminId, password }),
  /** 重发商家激活码（仅未激活账号），运营把新码转交商家 */
  adminReissue: (adminId: number) =>
    post<{ account: string; activateCode: string; activateExpireAt: number; activateTtlDays: number }>(
      '/admin/system/admin/reissue', { adminId }),
  operationLogs: (params: Record<string, unknown>) =>
    get<PageResult<OperationLogItem>>('/admin/audit/operation/list', params),
  materialLogs: (params: Record<string, unknown>) =>
    get<PageResult<MaterialLogItem>>('/admin/audit/material/list', params),
}
