import { defineStore } from 'pinia'
import { CATEGORIES } from '@/config/constants'

export const useDictStore = defineStore('dict', {
  state: () => ({
    categories: CATEGORIES,
    loaded: false,
  }),
  actions: {
    ensureLoaded(): void {
      // 字典目前为本地常量；接后端后可在此拉取
      this.loaded = true
    },
  },
})
