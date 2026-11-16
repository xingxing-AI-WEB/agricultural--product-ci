<script setup lang="ts">
import { computed } from 'vue'
import { codeToText, regionData, type DataItem } from 'element-china-area-data'

const props = defineProps<{
  province?: string
  city?: string
  district?: string
}>()

const emit = defineEmits<{
  'update:province': [value: string]
  'update:city': [value: string]
  'update:district': [value: string]
}>()

function findPath(nodes: DataItem[], names: string[], prefix: string[] = []): string[] | null {
  for (const node of nodes) {
    const next = prefix.concat(node.value)
    const normalizedLabel = node.label.replace(/(省|市|自治区|特别行政区|自治州|地区)$/u, '')
    const normalizedName = String(names[0] || '').replace(/(省|市|自治区|特别行政区|自治州|地区)$/u, '')
    if (normalizedLabel === normalizedName) {
      if (names.length === 1) return next
      if (node.children) {
        const found = findPath(node.children, names.slice(1), next)
        if (found) return found
      }
    }
  }
  return null
}

const selected = computed(() =>
  findPath(regionData, [props.province || '', props.city || '', props.district || '']) ?? [],
)

function onChange(codes: string[]): void {
  emit('update:province', codeToText[codes[0]] ?? '')
  emit('update:city', codeToText[codes[1]] ?? '')
  emit('update:district', codeToText[codes[2]] ?? '')
}
</script>

<template>
  <el-cascader
    :model-value="selected"
    :options="regionData"
    :props="{ expandTrigger: 'hover' }"
    placeholder="请选择省 / 市 / 区县"
    clearable
    filterable
    style="width: 100%"
    @update:model-value="onChange"
  />
</template>
