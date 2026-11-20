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
/*
 * shadcn Badge：浅色底 + 同色系 1px 描边 + 深色文字。
 * 旧版是无描边的纯色块，和新的「描边优先」体系不搭。
 */
.badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}

.dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}

/* 正常 / 已完成 */
.g {
  background: #f0faf5;
  border-color: #c7e8d9;
  color: #146c47;
}

/* 待处理 / 预警 */
.o {
  background: #fef8ee;
  border-color: #f7ddb8;
  color: #96550b;
}

/* 异常 / 已驳回 */
.r {
  background: #fef3f2;
  border-color: #fad4d1;
  color: #b42318;
}

/* 进行中 / 信息 */
.b {
  background: #f0f6ff;
  border-color: #d1e3fb;
  color: #1d4ed8;
}

/* 已关闭 / 无状态 */
.n {
  background: hsl(var(--muted));
  border-color: hsl(var(--border));
  color: hsl(var(--muted-foreground));
}
</style>
