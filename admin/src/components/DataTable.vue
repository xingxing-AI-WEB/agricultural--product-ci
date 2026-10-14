<script setup lang="ts">
withDefaults(
  defineProps<{
    data: unknown[]
    loading?: boolean
    emptyText?: string
    minWidth?: number
  }>(),
  { loading: false, emptyText: '暂无数据', minWidth: 760 },
)
</script>

<template>
  <div class="table-wrap">
    <el-table
      v-loading="loading"
      :data="data"
      :empty-text="emptyText"
      :style="{ minWidth: `${minWidth}px` }"
      style="width: 100%"
    >
      <slot />
    </el-table>
  </div>
</template>

<style scoped lang="scss">
.table-wrap {
  overflow-x: auto;
}
</style>
