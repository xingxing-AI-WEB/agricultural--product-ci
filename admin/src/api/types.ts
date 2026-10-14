export interface PageResult<T> {
  list: T[]
  total: number
  pageNum: number
  pageSize: number
}

export interface LoginResult {
  token?: string
  mfaRequired?: boolean
  mfaToken?: string
  userInfo?: { id: number; account: string; name: string; orgName: string }
  roleCodes?: string[]
  permissions?: string[]
}

export interface ProfileResult {
  userInfo: { id: number; account: string; name: string; orgName: string }
  roleCodes: string[]
  permissions: string[]
}

export type Dict = Record<string, unknown>
