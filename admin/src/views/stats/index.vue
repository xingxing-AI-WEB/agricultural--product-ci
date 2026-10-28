<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { EChartsOption } from 'echarts'
import { statsApi, type StatsOverview } from '@/api/stats'
import { ORDER_STATUS, TIME_RANGES, PERM } from '@/config/constants'
import { fen2yuan, fen2yuanThousands } from '@/utils/money'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import ChartBox from '@/components/ChartBox.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import KpiCard from '@/components/KpiCard.vue'

const router = useRouter()
const user = useUserStore()

const range = ref('30d')
const loading = ref(false)
const overview = ref<StatsOverview | null>(null)
const trend = ref<{ dates: string[]; amounts: number[]; orders: number[] }>({ dates: [], amounts: [], orders: [] })
const orderState = ref<{ status: number; name: string; value: number }[]>([])
const pie = ref<{ name: string; value: number }[]>([])
const farmerTop = ref<{ name: string; value: number }[]>([])

const PIE_COLOR = ['#2E6B4A', '#3E8E5F', '#7DBB99', '#E8933F', '#F2C879', '#C96A20', '#8A6A3B']
const STATE_COLOR: Record<number, string> = { 0: '#E8933F', 1: '#3B6EA5', 2: '#A8A294', 5: '#D64541' }

const trendOption = computed<EChartsOption>(() => ({
  tooltip: { trigger: 'axis', renderMode: 'richText', confine: true },
  legend: { right: 0, top: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11 } },
  grid: { left: 8, right: 8, top: 34, bottom: 4, containLabel: true },
  xAxis: {
    type: 'category',
    data: trend.value.dates,
    axisTick: { show: false },
    axisLine: { lineStyle: { color: '#E7E1D2' } },
    axisLabel: { fontSize: 11, color: '#A8A294', interval: 4 },
  },
  yAxis: [
    {
      type: 'value',
      name: '销售额(元)',
      nameTextStyle: { fontSize: 10, color: '#A8A294' },
      splitLine: { lineStyle: { color: '#F0EEE6' } },
      axisLabel: { fontSize: 11, color: '#A8A294' },
    },
    {
      type: 'value',
      name: '订单量(单)',
      nameTextStyle: { fontSize: 10, color: '#A8A294' },
      splitLine: { show: false },
      axisLabel: { fontSize: 11, color: '#A8A294' },
    },
  ],
  series: [
    {
      name: '销售额(元)',
      type: 'line',
      smooth: true,
      showSymbol: false,
      data: trend.value.amounts,
      lineStyle: { color: '#2E6B4A', width: 2 },
      itemStyle: { color: '#2E6B4A' },
      areaStyle: {
        color: {
          type: 'linear',
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: 'rgba(46,107,74,0.22)' },
            { offset: 1, color: 'rgba(46,107,74,0.02)' },
          ],
        },
      },
    },
    {
      name: '订单量(单)',
      type: 'bar',
      yAxisIndex: 1,
      barWidth: 8,
      data: trend.value.orders,
      itemStyle: { color: '#D97A2E', borderRadius: [3, 3, 0, 0] },
    },
  ],
}))

const stateOption = computed<EChartsOption>(() => ({
  tooltip: { trigger: 'item', confine: true },
  legend: { bottom: 0, itemWidth: 8, itemHeight: 8, textStyle: { fontSize: 10 } },
  color: orderState.value.map((s) => STATE_COLOR[s.status] ?? '#7DBB99'),
  series: [
    {
      type: 'pie',
      radius: ['42%', '66%'],
      center: ['50%', '44%'],
      label: { formatter: '{b} {d}%', fontSize: 10 },
      data: orderState.value.map((s) => ({ name: s.name, value: s.value })),
    },
  ],
}))

const pieOption = computed<EChartsOption>(() => ({
  color: PIE_COLOR,
  tooltip: { trigger: 'item', confine: true, formatter: '{b}: ¥{c} ({d}%)' },
  legend: { bottom: 0, itemWidth: 8, itemHeight: 8, textStyle: { fontSize: 10 } },
  series: [
    {
      type: 'pie',
      radius: ['42%', '66%'],
      center: ['50%', '44%'],
      label: { formatter: '{b} {d}%', fontSize: 10 },
      data: pie.value,
    },
  ],
}))

const farmerOption = computed<EChartsOption>(() => ({
  tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true },
  grid: { left: 8, right: 40, top: 10, bottom: 4, containLabel: true },
  xAxis: { type: 'value', splitLine: { lineStyle: { color: '#F0EEE6' } }, axisLabel: { fontSize: 11, color: '#A8A294' } },
  yAxis: {
    type: 'category',
    inverse: true,
    data: farmerTop.value.map((f) => f.name),
    axisLine: { lineStyle: { color: '#E7E1D2' } },
    axisTick: { show: false },
    axisLabel: { fontSize: 11, color: '#6F6A5E' },
  },
  series: [
    {
      type: 'bar',
      barWidth: 12,
      data: farmerTop.value.map((f) => f.value),
      itemStyle: { color: '#2E6B4A', borderRadius: [0, 6, 6, 0] },
      label: { show: true, position: 'right', formatter: '{c} 万', fontSize: 11, color: '#6F6A5E' },
    },
  ],
}))

async function load(): Promise<void> {
  loading.value = true
  try {
    const [o, t, s, p, f] = await Promise.all([
      statsApi.overview(range.value),
      statsApi.trend(range.value === '7d' ? 7 : 30),
      statsApi.orderState(),
      statsApi.categoryPie(),
      statsApi.farmerTop(5),
    ])
    overview.value = o
    trend.value = t
    orderState.value = s
    pie.value = p
    farmerTop.value = f
  } finally {
    loading.value = false
  }
}

async function drill(dimension: string, value: string): Promise<void> {
  if (!user.hasPerm(PERM.STATS_DRILL)) {
    ElMessage.warning('当前账号无下钻权限')
    return
  }
  try {
    const res = await statsApi.drill(dimension, value)
    router.push({ path: res.path, query: res.query })
  } catch {
    /* ignore */
  }
}

function onPieClick(params: { name?: string }): void {
  if (params.name) drill('category', params.name)
}

function onFarmerClick(params: { name?: string }): void {
  if (params.name) drill('village', params.name)
}

onMounted(load)
</script>

<template>
  <div v-loading="loading" class="page">
    <PanelCard body-class="no-pad">
      <div class="toolbar" style="padding: 14px 16px">
        <span class="label">时间范围</span>
        <FilterTabs
          v-model="range"
          :options="TIME_RANGES.filter((r) => r.key !== 'custom').map((r) => ({ key: r.key, name: r.name }))"
          @update:model-value="load"
        />
        <div class="spacer" />
        <span class="text-dim">点击图表数字可下钻到列表页（固定维度：分类 / 乡村）</span>
      </div>
    </PanelCard>

    <div class="kpi-grid">
      <KpiCard
        label="销售额"
        :value="fen2yuanThousands(overview?.amountFen ?? 0)"
        unit="元"
        icon="Money"
        icon-bg="#2E6B4A"
        :delta="overview?.delta.amount ?? null"
        delta-text="环比"
      />
      <KpiCard
        label="订单量"
        :value="overview?.orderCount ?? 0"
        unit="笔"
        icon="Tickets"
        icon-bg="#3B6EA5"
        :delta="overview?.delta.order ?? null"
        delta-text="环比"
      />
      <KpiCard
        label="平均客单价"
        :value="fen2yuan(overview?.avgAmountFen ?? 0)"
        unit="元"
        icon="Wallet"
        icon-bg="#D97A2E"
        :delta="overview?.delta.avg ?? null"
        delta-text="环比"
      />
      <KpiCard
        label="复购率"
        :value="overview?.repurchaseRate ?? 0"
        unit="%"
        icon="Refresh"
        icon-bg="#A8A294"
        :delta="overview?.delta.repurchase ?? null"
        delta-text="环比"
        hint="按买家（收货人）去重；仅统计累计已完成订单 ≥2 单的买家，样本少时会偏高"
      />
    </div>

    <div class="stat-grid">
      <PanelCard title="销售趋势" :subtitle="range === '7d' ? '近 7 日' : '近 30 日'">
        <ChartBox :option="trendOption" height="280px" :empty="!trend.dates.length" />
      </PanelCard>

      <PanelCard title="订单状态分布" subtitle="当前在途">
        <ChartBox :option="stateOption" height="280px" :empty="!orderState.length" />
      </PanelCard>

      <PanelCard title="品类销售占比" subtitle="点击扇区可下钻到商品列表">
        <ChartBox :option="pieOption" height="280px" :empty="!pie.length" @chart-click="onPieClick" />
      </PanelCard>

      <PanelCard title="农户增收排行" subtitle="累计增收 TOP5 · 点击可下钻">
        <ChartBox :option="farmerOption" height="280px" :empty="!farmerTop.length" @chart-click="onFarmerClick" />
      </PanelCard>
    </div>
  </div>
</template>

<style scoped lang="scss">
.label {
  font-size: 12px;
  color: var(--ink-2);
  margin-right: 4px;
}
</style>
