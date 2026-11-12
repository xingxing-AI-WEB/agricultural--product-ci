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
      <span class="ic" :style="{ background: iconBg }">
        <el-icon><component :is="icon" /></el-icon>
      </span>
      {{ label }}
      <el-tooltip v-if="hint" :content="hint" placement="top">
        <el-icon class="hint"><QuestionFilled /></el-icon>
      </el-tooltip>
    </div>
    <div class="num num-font">
      {{ value }}<small v-if="unit"> {{ unit }}</small>
    </div>
    <div class="delta">
      <template v-if="deltaText && !deltaLabel">{{ deltaText }} —</template>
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
  background: var(--paper);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  padding: 14px 16px;
}

.lb {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--ink-2);
}

.hint {
  color: var(--ink-3);
  cursor: help;
  font-size: 13px;
}

.ic {
  width: 24px;
  height: 24px;
  border-radius: 8px;
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
}

.num {
  margin-top: 10px;
  font-size: 26px;
  font-weight: 700;
  line-height: 1.2;
  display: flex;
  align-items: baseline;
  gap: 4px;
  /* 数值和单位各占自己的位置：窄卡片里不再互相压字 */
  white-space: nowrap;

  small {
    flex: 0 0 auto;
    font-size: 12px;
    font-weight: 400;
    line-height: 1;
    color: var(--ink-3);
  }
}

.delta {
  margin-top: 8px;
  font-size: 12px;
  color: var(--ink-3);

  .pre {
    margin-right: 4px;
    color: var(--ink-3);
  }
}
</style>
