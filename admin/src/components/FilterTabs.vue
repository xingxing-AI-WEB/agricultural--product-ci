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
  <div class="tabs">
    <button
      v-for="opt in options"
      :key="opt.key"
      class="tab"
      :class="{ on: opt.key === modelValue }"
      type="button"
      @click="emit('update:modelValue', opt.key)"
    >
      {{ opt.name }}
    </button>
  </div>
</template>

<style scoped lang="scss">
.tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px;
  background: var(--bg);
  border-radius: 12px;
  overflow-x: auto;
}

.tab {
  flex: 0 0 auto;
  height: 30px;
  padding: 0 12px;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: var(--ink-2);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  font-family: inherit;

  &.on {
    background: var(--paper);
    color: var(--green-700);
    font-weight: 600;
    box-shadow: 0 2px 6px rgba(52, 60, 44, 0.08);
  }
}
</style>
