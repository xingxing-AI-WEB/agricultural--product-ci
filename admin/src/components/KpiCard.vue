<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    label: string
    value: string | number
    unit?: string
    icon?: string
    iconBg?: string
    delta?: number | null
    deltaText?: string
    tone?: 'up-good' | 'down-good' | 'none'
    deltaDanger?: boolean
    /** 指标口径说明：有值时在标题旁显示问号 tooltip */
    hint?: string
  }>(),
  {
    unit: '',
    icon: 'TrendCharts',
    iconBg: '#2E6B4A',
    delta: null,
    deltaText: '',
    tone: 'up-good',
    deltaDanger: false,
    hint: '',
  },
)

/**
 * 把 6 位 hex 转成 10% 透明度的 rgba。
 * 页面传进来的是品牌色（#2E6B4A 等），shadcn 风格的图标块是
 * 「浅色底 + 同色图标」，不是实心色块，所以需要这一步派生。
 * 传入非 6 位 hex 时退化为透明底，不影响渲染。
 */
function tint(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return 'transparent'
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

const iconStyle = computed(() => ({ color: props.iconBg, background: tint(props.iconBg, 0.1) }))

const deltaClass = computed(() => {
  if (props.deltaDanger) return 'down'
  if (props.delta === null || props.delta === undefined) return ''
  const positive = props.delta >= 0
  if (props.tone === 'none') return 'text-muted'
  const isGood = props.tone === 'down-good' ? !positive : positive
  return isGood ? 'up' : 'down'
})

const deltaLabel = computed(() => {
  // 无环比时返回空串，交由 deltaText 单独渲染（避免文案重复）
  if (props.delta === null || props.delta === undefined) return ''
  const arrow = props.delta >= 0 ? '↑' : '↓'
  return `${arrow} ${Math.abs(props.delta)}%`
})
</script>

<template>
  <div class="kpi">
    <div class="lb">
      <span class="ic" :style="iconStyle">
        <el-icon><component :is="icon" /></el-icon>
      </span>
      <span class="lb-text">{{ label }}</span>
      <el-tooltip v-if="hint" :content="hint" placement="top">
        <el-icon class="hint"><QuestionFilled /></el-icon>
      </el-tooltip>
    </div>
    <div class="num">
      {{ value }}<small v-if="unit">{{ unit }}</small>
    </div>
    <div class="delta">
      <template v-if="deltaText && !deltaLabel">{{ deltaText }}</template>
      <template v-else>
        <span v-if="deltaText" class="pre">{{ deltaText }}</span>
        <span :class="deltaClass">{{ deltaLabel }}</span>
      </template>
    </div>
  </div>
</template>

<style scoped lang="scss">
.kpi {
  min-width: 0;
  background: hsl(var(--card));
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius-lg);
  padding: 14px 16px 15px;
  transition: border-color 0.15s ease;

  &:hover {
    border-color: hsl(var(--border-color-dark, 240 5% 84%));
  }
}

.lb {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: hsl(var(--muted-foreground));
}

.lb-text {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.hint {
  color: hsl(var(--muted-foreground) / 0.8);
  cursor: help;
  font-size: 12px;
  flex: none;
}

.ic {
  width: 24px;
  height: 24px;
  flex: none;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
}

.num {
  margin-top: 10px;
  /* 设计稿：数值 28px serif 衬线（与 .price 同一字体体系），更有质感 */
  font-family: var(--font-serif);
  font-size: 28px;
  font-weight: 600;
  line-height: 1.15;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums lining-nums;
  color: hsl(var(--foreground));
  display: flex;
  align-items: baseline;
  gap: 4px;
  /* 数值和单位各占自己的位置：窄卡片里不再互相压字 */
  white-space: nowrap;

  small {
    flex: 0 0 auto;
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 400;
    line-height: 1;
    color: hsl(var(--muted-foreground));
  }
}

.delta {
  margin-top: 6px;
  font-size: 12px;
  color: hsl(var(--muted-foreground));

  .pre {
    margin-right: 4px;
    color: hsl(var(--muted-foreground));
  }
}
</style>
