import { ALL_PERMISSIONS } from '@/config/constants'

/** 判断权限码是否命中（支持 `*` 全量、`module:*` 通配） */
export function matchPerm(owned: string[] | undefined, code: string | undefined): boolean {
  if (!code) return true
  if (!owned?.length) return false
  if (owned.includes('*')) return true
  if (owned.includes(code)) return true
  const [mod] = code.split(':')
  return owned.includes(`${mod}:*`)
}

export function hasAnyPerm(owned: string[] | undefined, codes: string[]): boolean {
  return codes.some((c) => matchPerm(owned, c))
}

export { ALL_PERMISSIONS }
