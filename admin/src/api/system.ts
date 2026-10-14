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
  mfaEnabled: boolean
  lastLoginTime: string
  roleCodes: string[]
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
  adminSave: (data: Record<string, unknown>) => post<AdminItem>('/admin/system/admin/save', data),
  operationLogs: (params: Record<string, unknown>) =>
    get<PageResult<OperationLogItem>>('/admin/audit/operation/list', params),
  materialLogs: (params: Record<string, unknown>) =>
    get<PageResult<MaterialLogItem>>('/admin/audit/material/list', params),
}
