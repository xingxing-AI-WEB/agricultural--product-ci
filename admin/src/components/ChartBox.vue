<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { ECharts, EChartsOption } from 'echarts'

const props = withDefaults(
  defineProps<{
    option: EChartsOption
    height?: string
    loading?: boolean
    empty?: boolean
  }>(),
  { height: '280px', loading: false, empty: false },
)

const el = ref<HTMLDivElement>()
const chart = shallowRef<ECharts | null>(null)
let echartsMod: typeof import('echarts') | null = null

const emit = defineEmits<{ 'chart-click': [params: { name?: string; seriesName?: string; value?: unknown }] }>()

async function ensureChart(): Promise<void> {
  if (!el.value) return
  if (!echartsMod) echartsMod = await import('echarts')
  if (!chart.value) {
    chart.value = echartsMod.init(el.value)
    chart.value.on('click', (params) => {
      emit('chart-click', params as { name?: string; seriesName?: string; value?: unknown })
    })
  }
}

async function render(): Promise<void> {
  await nextTick()
  if (props.empty) return
  await ensureChart()
  chart.value?.setOption(props.option, true)
  chart.value?.resize()
}

function resize(): void {
  chart.value?.resize()
}

onMounted(() => {
  render()
  window.addEventListener('resize', resize)
})

watch(() => props.option, render, { deep: true })
watch(
  () => props.empty,
  (v) => {
    if (v) {
      chart.value?.dispose()
      chart.value = null
    } else {
      render()
    }
  },
)

onBeforeUnmount(() => {
  window.removeEventListener('resize', resize)
  chart.value?.dispose()
  chart.value = null
})
</script>

<template>
  <div v-loading="loading" class="chart-box" :style="{ height }">
    <el-empty v-if="empty" description="暂无数据" />
    <div v-else ref="el" class="chart-canvas" />
  </div>
</template>

<style scoped lang="scss">
.chart-box {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.chart-canvas {
  width: 100%;
  height: 100%;
}
</style>
