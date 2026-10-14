<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { downloadCsv, timestampSuffix } from '@/utils/download'
import type { ExportPayload } from '@/api/farmer'

const props = withDefaults(
  defineProps<{
    handler: () => Promise<ExportPayload>
    label?: string
    plain?: boolean
  }>(),
  { label: '导出', plain: true },
)

const loading = ref(false)

async function run(): Promise<void> {
  loading.value = true
  try {
    const payload = await props.handler()
    downloadCsv(`${payload.filename}_${timestampSuffix()}.csv`, payload.header, payload.rows)
    ElMessage.success(`已导出 ${payload.rows.length} 条数据`)
  } catch {
    /* 错误提示已在 request 层处理 */
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <el-button :plain="plain" :loading="loading" @click="run">
    <el-icon style="margin-right: 4px"><Download /></el-icon>{{ label }}
  </el-button>
</template>
