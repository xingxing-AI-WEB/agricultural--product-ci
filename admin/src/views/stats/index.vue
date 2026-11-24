<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { EChartsOption } from 'echarts'
import { CHART_INK, CHART_PALETTE } from '@/utils/chartTheme'
import { statsApi, type StatsOverview } from '@/api/stats'
import { ORDER_STATUS, TIME_RANGES, PERM } from '@/config/constants'
import { formatAmountCompact } from '@/utils/money'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import ChartBox from '@/components/ChartBox.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import KpiCard from '@/components/KpiCard.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const router = useRouter()
const user = useUserStore()

const range = ref('30d')
const loading = ref(false)
const overview = ref<StatsOverview | null>(null)
const trend = ref<{ dates: string[]; amounts: number[]; orders: number[] }>({ dates: [], amounts: [], orders: [] })
const orderState = ref<{ status: number; name: string; value: number }[]>([])
const pie = ref<{ name: string; value: number }[]>([])
const farmerTop = ref<{ name: string; value: number; incomeFen?: number }[]>([])

const PIE_COLOR = CHART_PALETTE
const STATE_COLOR: Record<number, string> = {
  0: CHART_PALETTE[2], // 待付款
  1: CHART_PALETTE[3], // 已付款
  2: CHART_PALETTE[6], // 已发货
  5: CHART_PALETTE[5], // 已退款
}

const trendOption = computed<EChartsOption>(() => ({
  tooltip: { trigger: 'axis', renderMode: 'richText', confine: true },
  // 图例居中，两个 Y 轴名下移：避免右侧「订单量(单)」与图例叠字
  legend: { left: 'center', top: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11 } },
  grid: { left: 8, right: 8, top: 48, bottom: 4, containLabel: true },
  xAxis: {
    type: 'category',
    data: trend.value.dates,
    axisTick: { show: false },
    axisLine: { lineStyle: { color: CHART_INK.axis } },
    axisLabel: { fontSize: 11, color: CHART_INK.label, interval: 4 },
  },
  yAxis: [
    {
      type: 'value',
      name: '销售额(元)',
      nameGap: 18,
      nameTextStyle: { fontSize: 10, color: CHART_INK.label },
      splitLine: { lineStyle: { color: CHART_INK.split } },
      axisLabel: { fontSize: 11, color: CHART_INK.label },
    },
    {
      type: 'value',
      name: '订单量(单)',
      nameGap: 18,
      nameTextStyle: { fontSize: 10, color: CHART_INK.label },
      splitLine: { show: false },
      axisLabel: { fontSize: 11, color: CHART_INK.label },
    },
  ],
  series: [
    {
      name: '销售额(元)',
      type: 'line',
      smooth: true,
      showSymbol: false,
      data: trend.value.amounts,
      lineStyle: { color: CHART_PALETTE[0], width: 2 },
      itemStyle: { color: CHART_PALETTE[0] },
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
      itemStyle: { color: CHART_PALETTE[2], borderRadius: [3, 3, 0, 0] },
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

/** 金额单位实时自适应：千元以下显示元，千/万自动切换，避免所有金额都硬套「万」 */
function compactYuan(yuan: number): string {
  return formatAmountCompact(Math.round(Number(yuan || 0) * 100))
}

const farmerOption = computed<EChartsOption>(() => ({
  tooltip: {
    trigger: 'axis',
    axisPointer: { type: 'shadow' },
    confine: true,
    valueFormatter: (v: unknown) => compactYuan(Number(v)),
  },
  grid: { left: 8, right: 56, top: 10, bottom: 4, containLabel: true },
  xAxis: {
    type: 'value',
    splitLine: { lineStyle: { color: CHART_INK.split } },
    axisLabel: { fontSize: 11, color: CHART_INK.label, formatter: (v: unknown) => compactYuan(Number(v)) },
  },
  yAxis: {
    type: 'category',
    inverse: true,
    data: farmerTop.value.map((f) => f.name),
    axisLine: { lineStyle: { color: CHART_INK.axis } },
    axisTick: { show: false },
    axisLabel: { fontSize: 11, color: '#6F6A5E' },
  },
  series: [
    {
      type: 'bar',
      barWidth: 12,
      // 统一换算成「元」作图，标签再用 compactYuan 自适应千/万
      data: farmerTop.value.map((f) =>
        f.incomeFen !== undefined ? f.incomeFen / 100 : f.value * 10000,
      ),
      itemStyle: { color: CHART_PALETTE[0], borderRadius: [0, 6, 6, 0] },
      label: {
        show: true,
        position: 'right',
        formatter: (p: { value?: unknown }) => compactYuan(Number(p.value || 0)),
        fontSize: 11,
        color: '#6F6A5E',
      },
    },
  ],
}))

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const [o, t, s, p, f] = await Promise.all([
      statsApi.overview(range.value),
      statsApi.trend(range.value === '7d' ? 7 : 30),
      statsApi.orderState(),
      statsApi.categoryPie(),
      statsApi.farmerTop(5),
    ])
    if (!loadGuard.isLatest(my)) return
    overview.value = o
    trend.value = t
    orderState.value = s
    pie.value = p
    farmerTop.value = f
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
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

/** 订单状态分布 → 订单列表对应状态 tab */
function onStateClick(params: { name?: string }): void {
  const row = orderState.value.filter((s) => s.name === params.name)[0]
  if (!row) return
  if (!user.hasPerm(PERM.ORDER_VIEW)) {
    ElMessage.warning('当前账号无订单查看权限')
    return
  }
  router.push({ path: '/order', query: { status: String(row.status) } })
}

function onFarmerClick(params: { name?: string }): void {
  if (params.name) drill('village', params.name)
}

onMounted(() => runLoad(load))
</script>

<template>
  <div v-loading="loading" class="page">
    <div class="page-note">
      <b>数据统计</b>：一段时间内的经营分析 —— 销售额、成交单量、客单价、复购率、订单状态、品类占比和农户增收排行。
      日常待办和今日概览请回「工作台」。
      <el-button link type="primary" @click="router.push('/dashboard')">返回工作台 ›</el-button>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar" style="padding: 14px 16px">
        <span class="label">时间范围</span>
        <FilterTabs
          v-model="range"
          :options="TIME_RANGES.filter((r) => r.key !== 'custom').map((r) => ({ key: r.key, name: r.name }))"
          @update:model-value="load"
        />
        <div class="spacer" />
        <span class="text-dim">点击图表数字可下钻到列表页（订单状态 / 分类 / 乡村）</span>
      </div>
    </PanelCard>

    <div class="kpi-grid">
      <KpiCard
        label="销售额"
        :value="formatAmountCompact(overview?.amountFen ?? 0)"
        icon="Money"
        icon-bg="#2E6B4A"
        :delta="overview?.delta.amount ?? null"
        delta-text="环比"
      />
      <KpiCard
        label="成交订单"
        :value="overview?.orderCount ?? 0"
        unit="笔"
        icon="Tickets"
        icon-bg="#2563eb"
        :delta="overview?.delta.order ?? null"
        delta-text="环比"
      />
      <KpiCard
        label="平均客单价"
        :value="formatAmountCompact(overview?.avgAmountFen ?? 0)"
        icon="Wallet"
        icon-bg="#b45309"
        :delta="overview?.delta.avg ?? null"
        delta-text="环比"
      />
      <KpiCard
        label="复购率"
        :value="overview?.repurchaseRate ?? 0"
        unit="%"
        icon="Refresh"
        icon-bg="#71717a"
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
        <ChartBox
          :option="stateOption"
          height="280px"
          :empty="!orderState.length"
          @chart-click="onStateClick"
        />
      </PanelCard>

      <PanelCard title="品类销售占比" subtitle="已完成订单累计 · 点击扇区可下钻">
        <ChartBox :option="pieOption" height="280px" :empty="!pie.length" @chart-click="onPieClick" />
      </PanelCard>

      <PanelCard title="农户增收排行" subtitle="累计增收 TOP5 · 点击可下钻">
        <ChartBox :option="farmerOption" height="280px" :empty="!farmerTop.length" @chart-click="onFarmerClick" />
      </PanelCard>
    </div>
  </div>
</template>

<style scoped lang="scss">
.page-note {
  margin-bottom: 14px;
  padding: 10px 14px;
  border-radius: var(--radius);
  background: #f7f4ea;
  color: var(--ink-2);
  font-size: 12px;
  line-height: 1.7;

  b {
    color: var(--ink-1);
  }
}

.label {
  font-size: 12px;
  color: var(--ink-2);
  margin-right: 4px;
}
</style>
