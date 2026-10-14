import type { Directive } from 'vue'
import { useUserStore } from '@/store/user'

/**
 * 按钮级权限指令：v-perm="'order:fulfill:accept'"
 * 注意：前端隐藏仅为体验，安全边界在服务端二次校验（主文档 C-2）。
 */
export const permDirective: Directive<HTMLElement, string> = {
  mounted(el, binding) {
    const code = binding.value
    if (!code) return
    const user = useUserStore()
    if (!user.hasPerm(code)) {
      el.parentNode?.removeChild(el)
    }
  },
}
