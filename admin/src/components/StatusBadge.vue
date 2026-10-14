<script setup lang="ts">
import type { Tone } from '@/config/constants'

defineProps<{
  tone: Tone
  text: string
}>()
</script>

<template>
  <span class="badge" :class="tone">
    <i class="dot" />{{ text }}
  </span>
</template>

<style scoped lang="scss">
.badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 7px;
  font-size: 12px;
  white-space: nowrap;
}

.dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}

.g {
  background: #e4f1e9;
  color: #2e6b4a;
}
.o {
  background: #fbeedd;
  color: #c96a20;
}
.r {
  background: #fbe9e8;
  color: #d64541;
}
.b {
  background: #eaf1f8;
  color: #3b6ea5;
}
.n {
  background: #f0eee6;
  color: #a8a294;
}
</style>
