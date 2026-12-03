<script setup lang="ts">
import type { Tone } from '@/config/constants'

/**
 * 状态徽标 —— 对齐设计稿（A34 商品管理 / A35 订单管理）
 *
 * 设计稿形态：浅色底 + 同色系文字，**无圆点**，圆角 4px，12px。
 * 旧版左侧带一个小圆点，与设计稿不符，已去掉。
 */
withDefaults(
  defineProps<{
    tone: Tone
    text: string
    /** 是否显示左侧圆点（默认不显示，个别场景如消息类型需要时传 true） */
    dot?: boolean
  }>(),
  { dot: false },
)
</script>

<template>
  <span class="badge" :class="tone">
    <i v-if="dot" class="dot" />{{ text }}
  </span>
</template>

<style scoped lang="scss">
.badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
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

/* 上架 / 已完成 / 通过 —— 浅绿底 #EBF3EE */
.g {
  background: var(--green-100);
  color: var(--green-700);
}

/* 待发货 / 待复核 / 待处理 —— 浅黄底 #FEF3C7 */
.o {
  background: var(--amber-100);
  color: var(--amber-700);
}

/* 平台下架 / 超 24h / 失败 —— 浅红底 #FEF2F2 */
.r {
  background: var(--red-100);
  color: var(--red);
}

/* 已支付 / 已发货 —— 浅蓝底 #EFF6FF */
.b {
  background: var(--blue-100);
  color: var(--blue);
}

/* 下架 / 已取消 —— 浅灰底 */
.n {
  background: #f4f4f5;
  color: #52525b;
}
</style>
