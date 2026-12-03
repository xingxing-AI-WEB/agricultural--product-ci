<script setup lang="ts">
/**
 * 筛选胶囊组 —— 对齐设计稿（A34 商品管理 / A35 订单管理 / A37 资金台账）
 *
 * 设计稿形态：每个胶囊独立（不是灰底容器内切分），
 *   - 未选中：白底 + 1px 描边 + 次级文字
 *   - 选中：品牌绿实心 + 白字
 *   - 危险项（售后/失败）：文字与描边描红
 *   - 可带数量徽标（如「待处理 12」）
 */
export interface TabOption {
  key: string | number
  name: string
  /** 数量徽标 */
  count?: number
  /** 危险项：售后、失败、异常等 */
  danger?: boolean
}

defineProps<{
  modelValue: string | number
  options: TabOption[]
}>()

const emit = defineEmits<{ 'update:modelValue': [value: string | number] }>()
</script>

<template>
  <div class="tabs" role="tablist">
    <button
      v-for="opt in options"
      :key="opt.key"
      class="tab"
      :class="{ on: opt.key === modelValue, danger: opt.danger && opt.key !== modelValue }"
      type="button"
      role="tab"
      :aria-selected="opt.key === modelValue"
      @click="emit('update:modelValue', opt.key)"
    >
      {{ opt.name }}
      <span v-if="opt.count !== undefined" class="cnt">{{ opt.count }}</span>
    </button>
  </div>
</template>

<style scoped lang="scss">
/* 独立胶囊：白底描边，选中绿底白字（设计稿 A34/A35 形态） */
.tabs {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.tab {
  flex: 0 0 auto;
  height: 32px;
  padding: 0 14px;
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius-md);
  background: hsl(var(--card));
  color: hsl(var(--muted-foreground));
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  font-family: inherit;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;

  &:hover {
    color: hsl(var(--foreground));
    border-color: hsl(var(--border));
    background: hsl(var(--muted) / 0.6);
  }

  &.danger {
    color: var(--red);
    border-color: hsl(0 72% 51% / 0.35);
  }

  &.on {
    background: var(--el-color-primary);
    border-color: var(--el-color-primary);
    color: #fff;

    &:hover {
      background: #25563b;
      border-color: #25563b;
      color: #fff;
    }

    .cnt {
      background: rgb(255 255 255 / 0.26);
      color: #fff;
    }
  }
}

.cnt {
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 4px;
  background: hsl(var(--muted));
  color: hsl(var(--muted-foreground));
  font-size: 11px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}
</style>
