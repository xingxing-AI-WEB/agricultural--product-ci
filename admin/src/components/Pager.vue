<script setup lang="ts">
defineProps<{
  total: number
  pageNum: number
  pageSize: number
  unit?: string
}>()

const emit = defineEmits<{ 'update:pageNum': [value: number] }>()
</script>

<template>
  <div class="pager">
    <span class="text-muted">共 {{ total }} {{ unit || '条' }}</span>
    <el-pagination
      background
      layout="prev, pager, next"
      :total="total"
      :current-page="pageNum"
      :page-size="pageSize"
      :pager-count="7"
      @current-change="(p: number) => emit('update:pageNum', p)"
    />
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
</style>
