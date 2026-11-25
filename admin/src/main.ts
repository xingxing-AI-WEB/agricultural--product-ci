import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import * as ElementPlusIconsVue from '@element-plus/icons-vue'
import 'element-plus/dist/index.css'

/* 本地 webfont（@fontsource 按 unicode-range 分片，浏览器只加载用到的字形） */
import '@fontsource/noto-sans-sc/400.css'
import '@fontsource/noto-sans-sc/500.css'
import '@fontsource/noto-sans-sc/700.css'
import '@fontsource/noto-serif-sc/600.css'
import '@fontsource/noto-serif-sc/700.css'

import App from './App.vue'
import router from './router'
import { useUserStore } from '@/store/user'
import { permDirective } from './directives/permission'
import { setUnauthorizedHandler } from './utils/request'
import './assets/styles/index.scss'

const app = createApp(App)
const pinia = createPinia()

app.use(pinia)
app.use(router)
app.use(ElementPlus, { locale: zhCn })
app.directive('perm', permDirective)

Object.entries(ElementPlusIconsVue).forEach(([key, comp]) => {
  app.component(key, comp)
})

setUnauthorizedHandler(() => {
  // 登录态失效：先清干净（storage + Pinia），否则 guard 会拿着残留 token 反复跳回工作台 → 死循环
  const user = useUserStore()
  user.clearSession()
  const path = router.currentRoute.value.path
  const inPortal = path === '/adm' || path === '/merch'
  if (!inPortal) {
    router.replace({ path: path.startsWith('/merchant') ? '/merch' : '/adm' })
  }
})

app.mount('#app')
