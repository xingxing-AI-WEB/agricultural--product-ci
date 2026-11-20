<script setup lang="ts">
/**
 * 商家数据统计
 *
 * 与工作台的分工：工作台回答「今天该干什么」（待办优先），
 * 这一页回答「最近卖得怎么样」——趋势、品类结构、爆款、下单时段。
 *
 * 数据全部来自 /admin/merchant/stats，服务端已按 merchantScope 收窄；
 * 前端不做任何「猜归属」的过滤，避免把隔离逻辑写成两份。
 */
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { EChartsOption } from 'echarts'
import { CHART_INK, CHART_PALETTE } from '@/utils/chartTheme'
import { merchantApi, type MerchantStats } from '@/api/merchant'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
import KpiCard from '@/components/KpiCard.vue'
import PanelCard from '@/components/PanelCard.vue'
import ChartBox from '@/components/ChartBox.vue'

const router = useRouter()

/** 只给三档：再细就是「自己拿 Excel 拉」，后台不需要把这个做成 BI */
const RANGES = [
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' },
]

const range = ref(30)
const loading = ref(false)
const loadError = ref('')
const data = ref<MerchantStats | null>(null)

const s = computed(() => data.value?.summary)

const BRAND = CHART_PALETTE

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    data.value = await merchantApi.stats(range.value)
  } catch (e) {
    loadError.value = (e as Error)?.message || '统计数据加载失败'
  } finally {
    loading.value = false
  }
}

function changeRange(v: number): void {
  range.value = v
  load()
}

/** el-radio-group 的 v-model 事件类型是宽联合，这里显式收口，避免模板里隐式 any */
function onRangeChange(v: string | number | boolean | undefined): void {
  changeRange(Number(v))
}

onMounted(load)

/** 环比文案：上一周期为 0 时不编造百分比 */
const deltaText = computed(() => {
  const d = s.value?.gmvDelta
  if (d === null || d === undefined) return '上期无成交，暂无可比'
  return `${d >= 0 ? '+' : ''}${d}% 较上一周期`
})

const trendOption = computed<EChartsOption>(() => ({
  tooltip: { trigger: 'axis', renderMode: 'richText', confine: true },
  legend: { right: 0, top: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11 } },
  grid: { left: 8, right: 8, top: 34, bottom: 4, containLabel: true },
  xAxis: {
    type: 'category',
    data: data.value?.trend.dates ?? [],
    axisLine: { lineStyle: { color: CHART_INK.axis } },
    axisTick: { show: false },
    axisLabel: { fontSize: 11, color: CHART_INK.label, interval: range.value > 30 ? 6 : 0 },
  },
  yAxis: [
    {
      type: 'value',
      name: '销售额(元)',
      nameTextStyle: { fontSize: 10, color: CHART_INK.label },
      splitLine: { lineStyle: { color: CHART_INK.split } },
      axisLabel: { fontSize: 10, color: CHART_INK.label },
    },
    {
      type: 'value',
      name: '订单数',
      nameTextStyle: { fontSize: 10, color: CHART_INK.label },
      splitLine: { show: false },
      axisLabel: { fontSize: 10, color: CHART_INK.label },
    },
  ],
  series: [
    {
      name: '销售额',
      type: 'bar',
      barMaxWidth: 20,
      itemStyle: { color: CHART_PALETTE[1], borderRadius: [4, 4, 0, 0] },
      data: (data.value?.trend.amounts ?? []).map((v) => Number((v / 100).toFixed(2))),
    },
    {
      name: '订单数',
      type: 'line',
      yAxisIndex: 1,
      smooth: true,
      symbolSize: 5,
      lineStyle: { width: 2, color: CHART_PALETTE[2] },
      itemStyle: { color: CHART_PALETTE[2] },
      data: data.value?.trend.orders ?? [],
    },
  ],
}))

const pieOption = computed<EChartsOption>(() => {
  const rows = data.value?.categoryPie ?? []
  return {
    color: BRAND,
    tooltip: { trigger: 'item', renderMode: 'richText', confine: true, formatter: '{b}：{c} 元（{d}%）' },
    legend: { bottom: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11 } },
    series: [
      {
        type: 'pie',
        radius: ['46%', '70%'],
        center: ['50%', '44%'],
        avoidLabelOverlap: true,
        itemStyle: { borderColor: '#fff', borderWidth: 2 },
        label: { show: false },
        data: rows.map((x) => ({ name: x.name, value: Number((x.amountFen / 100).toFixed(2)) })),
      },
    ],
  }
})

const hourOption = computed<EChartsOption>(() => ({
  tooltip: { trigger: 'axis', renderMode: 'richText', confine: true },
  grid: { left: 8, right: 8, top: 24, bottom: 4, containLabel: true },
  xAxis: {
    type: 'category',
    data: Array.from({ length: 24 }, (_, i) => `${i}`),
    axisLine: { lineStyle: { color: CHART_INK.axis } },
    axisTick: { show: false },
    axisLabel: { fontSize: 10, color: CHART_INK.label, interval: 2 },
  },
  yAxis: {
    type: 'value',
    minInterval: 1,
    splitLine: { lineStyle: { color: CHART_INK.split } },
    axisLabel: { fontSize: 10, color: CHART_INK.label },
  },
  series: [
    {
      type: 'bar',
      barMaxWidth: 14,
      itemStyle: { color: '#6BA97F', borderRadius: [3, 3, 0, 0] },
      data: data.value?.hourDist ?? [],
    },
  ],
}))

/** 峰谷时段：给一句人话结论，商家不用自己盯 24 根柱子 */
const peakText = computed(() => {
  const rows = data.value?.hourDist ?? []
  if (!rows.some((v) => v > 0)) return '这段时间还没有成交，暂无时段规律'
  let best = 0
  rows.forEach((v, i) => { if (v > rows[best]) best = i })
  const from = String(best).padStart(2, '0')
  const to = String((best + 1) % 24).padStart(2, '0')
  return `下单最集中在 ${from}:00–${to}:00，可据此安排备货与在线客服`
})
</script>

<template>
  <div v-loading="loading" class="page">
    <el-alert
      v-if="loadError"
      type="warning"
      :closable="false"
      show-icon
      title="统计数据暂时取不到"
      :description="loadError"
      style="margin-bottom: 16px"
    />

    <div class="hd">
      <div class="hd-t">
        <h2 class="hd-title">数据统计</h2>
        <p class="hd-sub">只统计本店的商品与订单，不含平台代销与他店数据</p>
      </div>
      <el-radio-group :model-value="range" size="small" @update:model-value="onRangeChange">
        <el-radio-button v-for="r in RANGES" :key="r.value" :value="r.value">{{ r.label }}</el-radio-button>
      </el-radio-group>
    </div>

    <div class="kpi-grid">
      <KpiCard
        label="销售额"
        :value="formatAmountCompact(s?.gmvFen ?? 0)"
        icon="Money"
        icon-bg="#3E8E5F"
        :delta-text="deltaText"
        :delta-danger="(s?.gmvDelta ?? 0) < 0"
      />
      <KpiCard
        label="已付款订单"
        :value="s?.paidCount ?? 0"
        unit="单"
        icon="Tickets"
        icon-bg="#2E6B4A"
        :delta-text="`共下单 ${s?.orderCount ?? 0} 单`"
      />
      <KpiCard
        label="客单价"
        :value="formatAmountCompact(s?.avgAmountFen ?? 0)"
        icon="Wallet"
        icon-bg="#b45309"
        :delta-text="`退款 ${s?.refundCount ?? 0} 单 · 取消 ${s?.cancelCount ?? 0} 单`"
      />
      <KpiCard
        label="支付转化"
        :value="s?.paidRate ?? 0"
        unit="%"
        icon="TrendCharts"
        icon-bg="#2563eb"
        :delta-text="(s?.paidRate ?? 0) >= 80 ? '下单意愿很好' : '有较多未付款订单'"
      />
    </div>

    <PanelCard title="销售趋势" subtitle="柱=已付款金额，线=订单数">
      <ChartBox :option="trendOption" height="280px" :loading="loading" />
    </PanelCard>

    <div class="two-col">
      <PanelCard title="品类结构" subtitle="按已付款商品金额占比">
        <ChartBox v-if="(data?.categoryPie.length ?? 0) > 0" :option="pieOption" height="260px" :loading="loading" />
        <div v-else class="empty">这段时间还没有成交，暂无品类数据</div>
      </PanelCard>

      <PanelCard title="下单时段" :subtitle="peakText">
        <ChartBox :option="hourOption" height="260px" :loading="loading" />
      </PanelCard>
    </div>

    <PanelCard title="商品榜" subtitle="按销售额排序（本店商品）" body-class="no-pad">
      <template #extra>
        <el-button link type="primary" @click="router.push('/goods')">去管理商品</el-button>
      </template>
      <el-table :data="data?.topGoods ?? []" empty-text="这段时间还没有成交" style="width: 100%">
        <el-table-column label="商品" min-width="260">
          <template #default="{ row, $index }">
            <div class="goods-cell">
              <span class="rank" :class="{ top: $index < 3 }">{{ $index + 1 }}</span>
              <img v-if="row.image" class="thumb" :src="row.image" alt="" />
              <span class="nm">{{ row.name }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="销量" min-width="90" prop="qty" />
        <el-table-column label="销售额" min-width="120">
          <template #default="{ row }">
            <span class="price"><i>¥</i>{{ fen2yuan(row.amountFen) }}</span>
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.hd {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}

.hd-title {
  margin: 0;
  font-family: var(--font-serif, serif);
  font-size: 18px;
  font-weight: 600;
}

.hd-sub {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--ink-3);
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}

.two-col {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
  margin: 12px 0;
}

.goods-cell {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.rank {
  flex: 0 0 20px;
  height: 20px;
  line-height: 20px;
  text-align: center;
  border-radius: 6px;
  font-size: 11px;
  color: var(--ink-3);
  background: var(--bg-2, #f4f2ec);

  &.top {
    color: #fff;
    background: #3e8e5f;
  }
}

.thumb {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  object-fit: cover;
  flex: 0 0 auto;
}

.nm {
  min-width: 0;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.empty {
  padding: 40px 0;
  text-align: center;
  font-size: 13px;
  color: var(--ink-3);
}

@media (max-width: 1100px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .two-col {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
