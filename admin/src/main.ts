import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus, { ElMessage } from 'element-plus'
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
import { permDirective } from './directives/permission'
import { setUnauthorizedHandler, BizError } from './utils/request'
import { setLoadError } from './utils/pageLoad'
import { useUserStore } from './store/user'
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
  // 关键：必须同步清理 Pinia store（token/roleCodes/permissions），
  // 否则 handleUnauthorized 只删了 localStorage，内存里 isLogin 仍为 true，
  // 路由守卫会把 /login 弹回工作台，形成 401 → 重定向 → 再 401 的死循环。
  useUserStore().clearSession()
  if (router.currentRoute.value.path !== '/login') {
    const redirect = router.currentRoute.value.fullPath
    router.replace({ path: '/login', query: redirect !== '/' ? { redirect } : {} })
  }
})

/**
 * 兜网：页面里"用户操作触发的加载"（点查询、保存后刷新、切 tab）如果 reject，
 * 不在挂载钩子里，runLoad 覆盖不到。这里统一接住，转成同一条页面提示。
 *
 * 只对「接口失败」这一类做 preventDefault（请求层已经弹过提示、上方也有横幅，
 * 不该再算作未捕获错误）；其它异常（如代码里的 TypeError）照常抛到控制台，
 * 避免把真实缺陷一起吞掉。
 */
window.addEventListener('unhandledrejection', (ev) => {
  const reason = ev.reason as { isAxiosError?: boolean; code?: string } | undefined
  const isRequestFailure =
    reason instanceof BizError || reason?.isAxiosError === true || reason?.code === 'ERR_NETWORK'
  if (isRequestFailure) {
    // 只有接口失败才转成页面横幅；代码异常仍按原样抛到控制台，避免被伪装成"加载失败"。
    // 查询按钮直接 load() 的失败不在 runLoad 上下文里，请求层已经弹过 toast；
    // 这里收掉 toast，只保留可读、可持续的页面横幅，避免同一错误提示两遍。
    ElMessage.closeAll()
    setLoadError(reason, 'unhandled')
    ev.preventDefault()
    return
  }
  console.warn('[unhandledrejection]', reason)
})

app.mount('#app')
