import { defineStore } from 'pinia'
import { buildMenuGroups, type MenuGroup } from '@/config/menu'
import { useUserStore } from './user'

export const usePermissionStore = defineStore('permission', {
  getters: {
    /** 依据当前账号权限过滤后的菜单 */
    menus(): MenuGroup[] {
      const user = useUserStore()
      return buildMenuGroups(user.isMerchant).map((g) => ({
        title: g.title,
        items: g.items.filter((it) => user.hasPerm(it.permission)),
      })).filter((g) => g.items.length > 0)
    },
  },
})
