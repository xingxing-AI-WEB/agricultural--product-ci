<script setup lang="ts">
export interface TabOption {
  key: string | number
  name: string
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
      :class="{ on: opt.key === modelValue }"
      type="button"
      role="tab"
      :aria-selected="opt.key === modelValue"
      @click="emit('update:modelValue', opt.key)"
    >
      {{ opt.name }}
    </button>
  </div>
</template>

<style scoped lang="scss">
/* 等宽分组切换（ToggleGroup 观感）：灰底容器 + 选中项白底描边 */
.tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  background: hsl(var(--muted));
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius-md);
  overflow-x: auto;
}

.tab {
  flex: 0 0 auto;
  height: 26px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: hsl(var(--muted-foreground));
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  font-family: inherit;
  transition: background-color 0.12s ease, color 0.12s ease;

  &:hover {
    color: hsl(var(--foreground));
  }

  &.on {
    background: hsl(var(--card));
    border-color: hsl(var(--border));
    color: hsl(var(--foreground));
    box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.04);
  }
}
</style>
