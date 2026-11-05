<script setup lang="ts">
import { computed } from 'vue'
import { ElMessage } from 'element-plus'
import type { MerchantAccountView } from '@/api/types'
import { formatDateTime } from '@/utils/date'

/**
 * 商家后台账号开通结果
 *
 * 审核通过后服务端自动建号，但**不落密码**：运营只把「工号 + 激活码」转交商家，
 * 商家在登录页自行输码设密码。口令全程不经过运营的手，也就没有了
 * 「线下发 123456、谁都登得进别人家店」这件事。
 */
const props = defineProps<{
  modelValue: boolean
  account: MerchantAccountView | null
  /** 主体名（门店名 / 农户名），让运营确认开的是哪家店 */
  subjectName?: string
}>()
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>()

const code = computed(() => props.account?.activateCode || '')
const expireAt = computed(() => props.account?.activateExpireAt || 0)
const expireText = computed(() => (expireAt.value ? formatDateTime(expireAt.value) : ''))
/** 已设过密码的账号（reused 场景）没有新码，此时只提示归属已补 */
const activated = computed(() => !!props.account && !code.value)

async function copyAll(): Promise<void> {
  if (!props.account) return
  const lines = [`登录账号：${props.account.account}`, `激活码：${code.value}`]
  if (expireText.value) lines.push(`有效期至：${expireText.value}`)
  try {
    await navigator.clipboard.writeText(lines.join('\n'))
    ElMessage.success('已复制，直接发给商家')
  } catch {
    ElMessage.warning('浏览器拒绝了自动复制，请手动选中复制')
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="商家后台账号已开通"
    width="460px"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template v-if="account">
      <el-descriptions :column="1" border size="small">
        <el-descriptions-item label="归属主体">{{ subjectName || account.name || '—' }}</el-descriptions-item>
        <el-descriptions-item label="登录账号">{{ account.account }}</el-descriptions-item>
        <el-descriptions-item v-if="code" label="激活码">
          <span class="code">{{ code }}</span>
        </el-descriptions-item>
        <el-descriptions-item v-if="expireText" label="有效期至">{{ expireText }}</el-descriptions-item>
      </el-descriptions>

      <p class="tip">
        <template v-if="code">
          激活码只显示这一次。把上面两行发给商家，让其在后台登录页点「激活账号」自设密码；
          忘记或过期了可在「系统管理 · 账号管理」重发。
        </template>
        <template v-else-if="activated">
          该主体已有工号且设过密码，本次只补齐归属，没有新建账号，也没有下发新激活码。
        </template>
      </p>
    </template>
    <template #footer>
      <el-button @click="emit('update:modelValue', false)">关闭</el-button>
      <el-button v-if="code" type="primary" @click="copyAll">复制账号与激活码</el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.code {
  font-family: 'JetBrains Mono', 'SFMono-Regular', Consolas, monospace;
  letter-spacing: 0.5px;
  user-select: all;
}

.tip {
  margin: 12px 0 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--el-text-color-secondary);
}
</style>
