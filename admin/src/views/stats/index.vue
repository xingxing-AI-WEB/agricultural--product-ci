<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { EChartsOption } from 'echarts'
import { CHART_INK, CHART_PALETTE } from '@/utils/chartTheme'
import { statsApi, type StatsOverview } from '@/api/stats'
import { PERM } from '@/config/constants'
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

/** 设计稿 A41：时间范围只有「近 7 日 / 近 30 日」两档 */
const ranges = [
  { key: '7d', name: '近 7 日' },
  { key: '30d', name: '近 30 日' },
]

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
  1: CHART_PALETTE[0], // 已付款
  2: CHART_PALETTE[1], // 已发货/待收货
  5: CHART_PALETTE[6], // 售后/退款
}

/** 下钻权限：无权限时提示，图表点击仍保留提示但不跳转 */
const canDrill = computed(() => user.hasPerm(PERM.STATS_DRILL))

const trendOption = computed<EChartsOption>(() => ({
  tooltip: { trigger: 'axis', renderMode: 'richText', confine: true },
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
      name: '销售额(¥)',
      nameGap: 18,
      nameTextStyle: { fontSize: 10, color: CHART_INK.label },
      splitLine: { lineStyle: { color: CHART_INK.split } },
      axisLabel: { fontSize: 11, color: CHART_INK.label },
    },
    {
      type: 'value',
      name: '订单量(笔)',
      nameGap: 18,
      nameTextStyle: { fontSize: 10, color: CHART_INK.label },
      splitLine: { show: false },
      axisLabel: { fontSize: 11, color: CHART_INK.label },
    },
  ],
  series: [
    {
      // 设计稿 A41：柱 = 销售额（浅绿），线 = 订单量（琥珀），点击数字可下钻
      name: '销售额(¥)',
      type: 'bar',
      barWidth: 14,
      data: trend.value.amounts,
      itemStyle: { color: CHART_PALETTE[1], borderRadius: [3, 3, 0, 0] },
    },
    {
      name: '订单量(笔)',
      type: 'line',
      yAxisIndex: 1,
      smooth: true,
      showSymbol: false,
      data: trend.value.orders,
      lineStyle: { color: CHART_PALETTE[2], width: 2 },
      itemStyle: { color: CHART_PALETTE[2] },
    },
  ],
}))

const stateTotal = computed(() => orderState.value.reduce((s, x) => s + (Number(x.value) || 0), 0))

const stateOption = computed<EChartsOption>(() => ({
  tooltip: { trigger: 'item', confine: true },
  legend: { bottom: 0, itemWidth: 8, itemHeight: 8, textStyle: { fontSize: 10 } },
  color: orderState.value.map((s) => STATE_COLOR[s.status] ?? CHART_PALETTE[1]),
  title: {
    text: stateTotal.value.toLocaleString('en-US'),
    subtext: '总订单',
    left: 'center',
    top: '36%',
    textStyle: { fontFamily: 'var(--font-serif)', fontSize: 18, fontWeight: 600, color: CHART_INK.label },
    subtextStyle: { fontSize: 10, color: CHART_INK.label },
  },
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
  title: {
    text: `${pie.value.length} 大类`,
    subtext: formatAmountCompact(overview.value?.amountFen ?? 0),
    left: 'center',
    top: '36%',
    textStyle: { fontFamily: 'var(--font-serif)', fontSize: 16, fontWeight: 600, color: CHART_INK.label },
    subtextStyle: { fontSize: 10, color: CHART_INK.label },
  },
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

/** 金额单位实时自适应：千元以下显示元，千/万自动切换 */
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
  grid: { left: 8, right: 64, top: 10, bottom: 4, containLabel: true },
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
    axisLabel: { fontSize: 11, color: CHART_INK.label },
  },
  series: [
    {
      type: 'bar',
      barWidth: 12,
      data: farmerTop.value.map((f) =>
        f.incomeFen !== undefined ? f.incomeFen / 100 : f.value * 10000,
      ),
      itemStyle: { color: CHART_PALETTE[0], borderRadius: [0, 6, 6, 0] },
      label: {
        show: true,
        position: 'right',
        formatter: (p: { value?: unknown }) => compactYuan(Number(p.value || 0)),
        fontSize: 11,
        color: CHART_INK.label,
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
    ElMessage.warning('当前账号无下钻权限，请联系超级管理员开通')
    return
  }
  try {
    const res = await statsApi.drill(dimension, value)
    router.push({ path: res.path, query: res.query })
  } catch {
    /* 下钻接口失败由 request 层提示，保持当前页 */
  }
}

function onPieClick(params: { name?: string }): void {
  if (params.name) drill('category', params.name)
}

/** 订单状态分布 → 订单列表对应状态 tab（保留 ORDER_VIEW 权限判断） */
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
    <!-- 设计稿 A41：独立标题行 -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">数据看板</div>
        <div class="ph-sub">趋势 · 结构 · 农户增收排行（日常待办与今日概览请回工作台）</div>
      </div>
    </div>

    <!-- 说明条 + 返回工作台 -->
    <div class="guide-bar">
      <span>本页为经营分析：趋势、结构、增收排行。日常待办与今日概览在工作台。</span>
      <span class="spacer" />
      <el-button link type="primary" @click="router.push('/dashboard')">返回工作台 ›</el-button>
    </div>

    <!-- 时间范围 FilterTabs + 下钻提示 -->
    <PanelCard body-class="no-pad">
      <div class="toolbar" style="padding: 12px 16px">
        <FilterTabs v-model="range" :options="ranges" @update:model-value="load" />
        <div class="spacer" />
        <span class="text-dim">提示：点击图表数字可下钻到对应明细</span>
      </div>
    </PanelCard>

    <!-- 4 KPI：金额走 .price（serif + amber），保留环比与口径 hint -->
    <div class="kpi-grid">
      <KpiCard
        class="kpi-money price"
        label="销售额"
        :value="formatAmountCompact(overview?.amountFen ?? 0)"
        icon="Money"
        icon-bg="#b45309"
        :delta="overview?.delta.amount ?? null"
        delta-text="环比上期"
        hint="成交额按已完成订单统计，退款订单不计入"
      />
      <KpiCard
        label="成交订单"
        :value="overview?.orderCount ?? 0"
        unit="笔"
        icon="Tickets"
        icon-bg="#2E6B4A"
        :delta="overview?.delta.order ?? null"
        delta-text="环比上期"
      />
      <KpiCard
        class="kpi-money price"
        label="平均客单价"
        :value="formatAmountCompact(overview?.avgAmountFen ?? 0)"
        icon="Wallet"
        icon-bg="#b45309"
        :delta="overview?.delta.avg ?? null"
        delta-text="环比上期"
        hint="销售额 ÷ 成交订单数"
      />
      <KpiCard
        label="复购率"
        :value="overview?.repurchaseRate ?? 0"
        unit="%"
        icon="Refresh"
        icon-bg="#71717a"
        :delta="overview?.delta.repurchase ?? null"
        delta-text="环比上期"
        :hint="`口径：${range === '7d' ? '7' : '30'} 日内购买 ≥2 次的用户占比`"
      />
    </div>

    <!-- 无下钻权限提示 -->
    <div v-if="!canDrill" class="drill-tip">
      ℹ 当前账号无「数据下钻」权限，图表点击将只提示不跳转；如需下钻请联系超级管理员。
    </div>

    <!-- 4 图：销售趋势双 Y 轴 / 订单状态环形 / 品类占比环形 / 农户增收 TOP5 -->
    <div class="stat-grid">
      <PanelCard title="销售趋势（双 Y 轴）" subtitle="柱 = 销售额（¥） · 线 = 订单量（笔） · 点击数字可下钻">
        <ChartBox :option="trendOption" height="280px" :empty="!trend.dates.length" />
      </PanelCard>

      <PanelCard :title="`订单状态分布${range === '7d' ? '（近 7 日）' : '（近 30 日）'}`" subtitle="环形 · 点击状态下钻订单列表">
        <ChartBox
          :option="stateOption"
          height="280px"
          :empty="!orderState.length"
          @chart-click="onStateClick"
        />
      </PanelCard>

      <PanelCard title="品类销售占比" subtitle="环形 · 点击品类下钻商品列表">
        <ChartBox :option="pieOption" height="280px" :empty="!pie.length" @chart-click="onPieClick" />
      </PanelCard>

      <PanelCard title="农户增收排行 TOP5" subtitle="横向条形 · 点击下钻农户台账">
        <ChartBox :option="farmerOption" height="280px" :empty="!farmerTop.length" @chart-click="onFarmerClick" />
      </PanelCard>
    </div>
  </div>
</template>

<style scoped lang="scss">
.guide-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--blue-100);
  border-radius: var(--radius-md);
  background: var(--blue-100);
  color: var(--ink-2);
  font-size: var(--fs-xs);
  line-height: 1.6;

  .spacer {
    flex: 1;
  }
}

.drill-tip {
  padding: 10px 14px;
  border: 1px solid var(--amber-100);
  border-radius: var(--radius-md);
  background: var(--amber-100);
  color: var(--amber-700);
  font-size: var(--fs-xs);
  line-height: 1.6;
}

/* KpiCard 数值区继承 .price 的 serif + amber（组件自身数值为 serif，这里只补色） */
.kpi-money :deep(.num) {
  color: var(--amber-600);
}
</style>
