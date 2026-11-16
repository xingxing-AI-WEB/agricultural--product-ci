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
let observer: ResizeObserver | null = null
let disposed = false

const emit = defineEmits<{ 'chart-click': [params: { name?: string; seriesName?: string; value?: unknown }] }>()

async function ensureChart(): Promise<void> {
  // 容器未挂载 / 宽高为 0（父级 v-if、隐藏 tab、flex 尚未计算）时直接跳过；
  // echarts.init 在这种元素上会取不到 canvas 属性（线上实测 getAttribute of null）。
  if (disposed || !el.value || !el.value.clientWidth || !el.value.clientHeight) return
  if (!echartsMod) echartsMod = await import('echarts')
  // 异步 import 期间组件可能已卸载/切走
  if (disposed || !el.value) return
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
  // empty 态时模板渲染的是 el-empty，chart-canvas 还没挂载；切回数据态后再补观察
  if (!observer && typeof ResizeObserver !== 'undefined' && el.value) {
    observer = new ResizeObserver(() => resize())
    observer.observe(el.value)
  }
  await ensureChart()
  if (disposed) return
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
  disposed = true
  window.removeEventListener('resize', resize)
  if (observer) {
    observer.disconnect()
    observer = null
  }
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
