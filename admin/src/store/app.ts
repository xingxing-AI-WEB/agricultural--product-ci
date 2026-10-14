import { defineStore } from 'pinia'

export const useAppStore = defineStore('app', {
  state: () => ({
    sidebarCollapsed: false,
    mobileDrawerOpen: false,
    globalLoading: false,
  }),
  actions: {
    toggleSidebar(): void {
      this.sidebarCollapsed = !this.sidebarCollapsed
    },
    openDrawer(): void {
      this.mobileDrawerOpen = true
    },
    closeDrawer(): void {
      this.mobileDrawerOpen = false
    },
  },
})
