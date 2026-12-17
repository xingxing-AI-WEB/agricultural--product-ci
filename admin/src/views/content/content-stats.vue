<script setup lang="ts">
/**
 * 内容数据看板（S3 / C3）
 *
 * 数据来源：track_events（story_exposure / story_play / story_complete / story_leave /
 * story_to_store / story_share / story_skip）+ 订单.sourceStoryVideoId。
 * 口径集中在 server/src/contentStats.js 顶部注释 —— 页面只做展示，不自己重算率。
 *
 * 三个维度：
 *   视频：哪条视频完播高、带来的进店与下单多；
 *   农户：哪位农户的内容最能带货；
 *   商品：哪个商品被内容带得最多。
 * 另附「视频加热档位 ROI」（按农户 × 生效时段归因，不假装归到单条视频）。
 */
import { computed, onMounted, ref } from 'vue'
import type { EChartsOption } from 'echarts'
import { contentStatsApi, type BoostRoiRow, type ContentStatsOverview, type ContentStatRow } from '@/api/contentStats'
import { CHART_INK, CHART_PALETTE } from '@/utils/chartTheme'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import ChartBox from '@/components/ChartBox.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import KpiCard from '@/components/KpiCard.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const ranges = [
  { key: '7d', name: '近 7 日' },
  { key: '30d', name: '近 30 日' },
  { key: 'month', name: '本月' },
]
const range = ref('30d')
const loading = ref(false)
const data = ref<ContentStatsOverview | null>(null)
const roiRows = ref<BoostRoiRow[]>([])
const dim = ref<'videos' | 'farmers' | 'goods'>('videos')

const summary = computed(() => data.value?.summary ?? {
  exposure: 0, play: 0, playRate: 0, complete: 0, completeRate: 0, avgDwellSec: 0,
  toStore: 0, storeRate: 0, share: 0, skip: 0, orderCount: 0, orderAmountFen: 0, orderRate: 0,
})

const rows = computed<ContentStatRow[]>(() => {
  if (!data.value) return []
  return dim.value === 'videos' ? data.value.videos
    : dim.value === 'farmers' ? data.value.farmers
      : data.value.goods
})

function rowLabel(row: ContentStatRow): string {
  if (dim.value === 'videos') return row.title || ('视频 ' + (row.storyVideoId ?? ''))
  return row.name || (dim.value === 'farmers' ? '农户 ' + (row.farmerId ?? '') : '商品 ' + (row.goodsId ?? ''))
}

/** 视频维度 TOP8 漏斗横向条形：曝光 / 起播 / 完播 / 进店 */
const funnelOption = computed<EChartsOption>(() => {
  const top = [...(data.value?.videos ?? [])].slice(0, 8).reverse()
  return {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true },
    legend: { top: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11 } },
    grid: { left: 8, right: 20, top: 34, bottom: 4, containLabel: true },
    xAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: CHART_INK.split } },
      axisLabel: { fontSize: 11, color: CHART_INK.label },
    },
    yAxis: {
      type: 'category',
      data: top.map((r) => (r.title || ('视频 ' + r.storyVideoId)).slice(0, 14)),
      axisLine: { lineStyle: { color: CHART_INK.axis } },
      axisTick: { show: false },
      axisLabel: { fontSize: 11, color: CHART_INK.label },
    },
    series: [
      { name: '曝光', type: 'bar', barWidth: 8, data: top.map((r) => r.exposure), itemStyle: { color: CHART_PALETTE[0] } },
      { name: '起播', type: 'bar', barWidth: 8, data: top.map((r) => r.play), itemStyle: { color: CHART_PALETTE[1] } },
      { name: '完播', type: 'bar', barWidth: 8, data: top.map((r) => r.complete), itemStyle: { color: CHART_PALETTE[2] } },
      { name: '进店', type: 'bar', barWidth: 8, data: top.map((r) => r.toStore), itemStyle: { color: CHART_PALETTE[3] } },
    ],
  }
})

const roiHas = computed(() => roiRows.value.length > 0)

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const [overview, roi] = await Promise.all([
      contentStatsApi.overview(range.value),
      contentStatsApi.boostRoi(range.value).catch(() => ({ rows: [] as BoostRoiRow[] })),
    ])
    if (!loadGuard.isLatest(my)) return
    data.value = overview
    roiRows.value = roi.rows ?? []
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">内容数据看板</div>
        <div class="ph-sub">故事流曝光 → 起播 → 完播 → 进店 → 下单 全链路归因；视频加热档位 ROI</div>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar" style="padding: 12px 16px">
        <FilterTabs v-model="range" :options="ranges" @update:model-value="load" />
        <div class="spacer" />
        <span class="text-dim">口径：曝光/起播/完播/进店 来自小程序埋点；下单来自订单 sourceStoryVideoId 定格</span>
      </div>
    </PanelCard>

    <div class="kpi-grid">
      <KpiCard label="内容曝光" :value="summary.exposure" unit="次" icon="View" icon-bg="#2E6B4A" />
      <KpiCard label="起播率" :value="summary.playRate" unit="%" icon="VideoPlay" icon-bg="#b45309"
        hint="起播次数 ÷ 曝光次数" />
      <KpiCard label="完播率" :value="summary.completeRate" unit="%" icon="CircleCheck" icon-bg="#2E6B4A"
        hint="完播次数 ÷ 起播次数" />
      <KpiCard label="平均停留" :value="summary.avgDwellSec" unit="秒" icon="Timer" icon-bg="#71717a"
        hint="每次起播的平均停留时长（story_leave 上报 dwellMs）" />
      <KpiCard label="进店率" :value="summary.storeRate" unit="%" icon="Shop" icon-bg="#b45309"
        hint="进店次数 ÷ 起播次数" />
      <KpiCard label="内容下单" :value="summary.orderCount" unit="笔" icon="Tickets" icon-bg="#2E6B4A"
        hint="下单时带有来源视频的订单数" />
      <KpiCard label="内容成交额" :value="fen2yuan(summary.orderAmountFen)" unit="元" icon="Money" icon-bg="#b45309"
        hint="来源视频订单的实付金额合计（不含退款）" />
      <KpiCard label="下单转化率" :value="summary.orderRate" unit="%" icon="TrendCharts" icon-bg="#71717a"
        hint="内容订单数 ÷ 起播次数" />
    </div>

    <PanelCard title="内容漏斗 TOP8（按视频）" subtitle="曝光 → 起播 → 完播 → 进店">
      <ChartBox :option="funnelOption" height="300px" :empty="!(data && data.videos.length)" />
    </PanelCard>

    <PanelCard title="按维度明细" subtitle="视频 / 农户 / 商品">
      <div class="dim-tabs">
        <FilterTabs
          v-model="dim"
          :options="[
            { key: 'videos', name: '视频' },
            { key: 'farmers', name: '农户' },
            { key: 'goods', name: '商品' },
          ]"
        />
      </div>
      <el-table :data="rows" empty-text="暂无内容埋点数据" style="width: 100%">
        <el-table-column label="对象" min-width="180">
          <template #default="{ row }">{{ rowLabel(row) }}</template>
        </el-table-column>
        <el-table-column label="曝光" prop="exposure" width="90" />
        <el-table-column label="起播" prop="play" width="90" />
        <el-table-column label="起播率" width="90">
          <template #default="{ row }">{{ row.playRate }}%</template>
        </el-table-column>
        <el-table-column label="完播" prop="complete" width="90" />
        <el-table-column label="完播率" width="90">
          <template #default="{ row }">{{ row.completeRate }}%</template>
        </el-table-column>
        <el-table-column label="平均停留(s)" prop="avgDwellSec" width="110" />
        <el-table-column label="进店" prop="toStore" width="80" />
        <el-table-column label="进店率" width="90">
          <template #default="{ row }">{{ row.storeRate }}%</template>
        </el-table-column>
        <el-table-column label="内容下单" prop="orderCount" width="100" />
        <el-table-column label="内容成交额" width="110">
          <template #default="{ row }">¥{{ fen2yuan(row.orderAmountFen) }}</template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <PanelCard title="视频加热档位 ROI" subtitle="按「农户 × 生效时段」归因；加热提升该农户全部视频权重 ×3">
      <el-table v-if="roiHas" :data="roiRows" style="width: 100%">
        <el-table-column label="加热订单" min-width="170">
          <template #default="{ row }">
            <div class="mono">{{ row.orderNo }}</div>
            <div class="sub">{{ row.shopName || '—' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="档位" min-width="90">
          <template #default="{ row }">{{ row.cycleText || row.cycle }}</template>
        </el-table-column>
        <el-table-column label="成本（爱心值）" min-width="120">
          <template #default="{ row }">{{ row.loveCost }}</template>
        </el-table-column>
        <el-table-column label="期间成交" min-width="110">
          <template #default="{ row }">{{ row.orderCount }} 笔</template>
        </el-table-column>
        <el-table-column label="成交额" min-width="110">
          <template #default="{ row }">¥{{ fen2yuan(row.amountFen) }}</template>
        </el-table-column>
        <el-table-column label="ROI" min-width="90">
          <template #default="{ row }">{{ row.roi === null ? '—' : row.roi + ' 倍' }}</template>
        </el-table-column>
      </el-table>
      <el-empty v-else description="该时间范围内没有已生效的视频加热订单" />
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 12px;
  margin: 12px 0;
}
.dim-tabs {
  display: flex;
  justify-content: flex-start;
  padding-bottom: 10px;
}
.mono {
  font-family: ui-monospace, Menlo, Consolas, monospace;
  font-size: var(--fs-sm);
}
.sub {
  margin-top: 3px;
  font-size: var(--fs-xs);
  color: var(--ink-3);
}
</style>
