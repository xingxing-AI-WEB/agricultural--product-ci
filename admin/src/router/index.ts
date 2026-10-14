import { createRouter, createWebHashHistory } from 'vue-router'
import { routes } from './routes'
import { setupGuard } from './guard'

export const router = createRouter({
  history: createWebHashHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
})

setupGuard(router)

export default router
