<script setup lang="ts">
/**
 * 可复制文本
 *
 * 为什么需要：运营要把用户 ID、兑换单号、捐赠编号搬进工单 / 微信 / Excel 时，
 * 全靠手抄 8–17 位字符 —— 抄错就意味着客服消息对不上人、财务对不上账。
 * 全后台此前只有「商家账号开通」那一处做了复制，其余全是纯文本。
 *
 * 降级：https 之外的部署环境 navigator.clipboard 会直接失败，
 * 此时退回 textarea + execCommand，并明确提示用户手动选中 —— 不能静默失败。
 */
import { ref } from 'vue'
import { ElMessage } from 'element-plus'

const props = withDefaults(defineProps<{
  value: string | number | null | undefined
  /** 提示词，如「用户 ID」，用于成功文案 */
  label?: string
  /** 是否显示等宽字体 */
  mono?: boolean
}>(), {
  label: '内容',
  mono: false,
})

const copied = ref(false)

async function copy(): Promise<void> {
  const text = props.value === null || props.value === undefined ? '' : String(props.value)
  if (!text) return
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
    } else {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      if (!ok) throw new Error('execCommand failed')
    }
    copied.value = true
    ElMessage.success('已复制' + props.label)
    setTimeout(() => { copied.value = false }, 1200)
  } catch {
    ElMessage.warning('浏览器拒绝了自动复制，请手动选中复制')
  }
}
</script>

<template>
  <span class="copy-text" :class="{ mono }" :title="'点击复制' + label" @click.stop="copy">
    <slot>{{ value }}</slot>
    <span class="copy-ic">{{ copied ? '✓' : '⧉' }}</span>
  </span>
</template>

<style scoped lang="scss">
.copy-text {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;

  &.mono {
    font-family: Menlo, Consolas, monospace;
  }

  .copy-ic {
    font-size: 11px;
    color: var(--ink-3, #909399);
    opacity: 0.55;
    transition: opacity 0.15s;
  }

  &:hover .copy-ic {
    opacity: 1;
    color: var(--el-color-primary);
  }
}
</style>
