import { defineStore } from 'pinia'
import { MENU_GROUPS, type MenuGroup } from '@/config/menu'
import { useUserStore } from './user'

export const usePermissionStore = defineStore('permission', {
  getters: {
    /** 依据当前账号权限过滤后的菜单 */
    menus(): MenuGroup[] {
      const user = useUserStore()
      return MENU_GROUPS.map((g) => ({
        title: g.title,
        items: g.items.filter((it) => user.hasPerm(it.permission)),
      })).filter((g) => g.items.length > 0)
    },
  },
})
