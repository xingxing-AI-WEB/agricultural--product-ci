<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    total: number
    pageNum: number
    pageSize: number
    unit?: string
    /**
     * 每页条数选项：不传则不显示选择器（多数页面沿用固定 pageSize）。
     * 设计稿 A02 违禁词库右侧有「每页 20 条」，传了这个才出现。
     */
    pageSizes?: number[]
  }>(),
  { pageSizes: undefined },
)

const emit = defineEmits<{
  'update:pageNum': [value: number]
  'update:pageSize': [value: number]
}>()

/** 设计稿是「共 1,286 条」：四位数以上带千分位，逗号用半角 */
const totalText = computed(() => Number(props.total || 0).toLocaleString('en-US'))

const showSizer = computed(() => Array.isArray(props.pageSizes) && props.pageSizes.length > 0)
</script>

<template>
  <div class="pager">
    <span class="text-muted">共 {{ totalText }} {{ unit || '条' }}</span>
    <div class="pager-right">
      <el-pagination
        background
        :layout="showSizer ? 'prev, pager, next, sizes' : 'prev, pager, next'"
        :total="total"
        :current-page="pageNum"
        :page-size="pageSize"
        :page-sizes="pageSizes"
        :pager-count="7"
        @current-change="(p: number) => emit('update:pageNum', p)"
        @size-change="(s: number) => emit('update:pageSize', s)"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
.pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-top: 1px solid var(--line);
  flex-wrap: wrap;
}

.pager-right {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
</style>
