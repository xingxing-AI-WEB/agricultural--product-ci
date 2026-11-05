<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { EChartsOption } from 'echarts'
import {
  dashboardApi,
  type DashboardKpi,
  type LatestOrder,
  type TodoItem,
  type TrendData,
} from '@/api/dashboard'
import { ORDER_STATUS, PERM } from '@/config/constants'
import { fen2yuan, fen2yuanThousands, formatWan } from '@/utils/money'
import { formatShortTime } from '@/utils/date'
import { useUserStore } from '@/store/user'
import KpiCard from '@/components/KpiCard.vue'
import PanelCard from '@/components/PanelCard.vue'
import ChartBox from '@/components/ChartBox.vue'
import StatusBadge from '@/components/StatusBadge.vue'

const router = useRouter()
const user = useUserStore()

/** 工作台是聚合页：没有对应模块权限的角色只看到自己能管的块 */
const showOrder = computed(() => user.hasPerm(PERM.ORDER_VIEW))
const showStats = computed(() => user.hasPerm(PERM.STATS_VIEW))
const canReviewFarmer = computed(() => user.hasPerm(PERM.FARMER_VIEW))

const kpi = ref<DashboardKpi | null>(null)
const trend = ref<TrendData>({ dates: [], amounts: [], orders: [] })
const pie = ref<{ name: string; value: number }[]>([])
const todos = ref<TodoItem[]>([])
/** 待办类型 → 提示色（新增待办类型在此登记，未登记的走绿色兜底） */
const TODO_TONE: Record<string, string> = {
  order: '#D97A2E',
  farmer: '#3B6EA5',
  aftersale: '#D64541',
  stock: '#D98E2B',
  duration: '#7B5EA7',
  enroll: '#C9A227',
  charity: '#3E8E5F',
}
/** 待办类型 → 提示色（新增待办类型在此登记，未登记的走绿色兜底） */

const latest = ref<LatestOrder[]>([])
const loading = ref(false)

const PIE_COLOR = ['#2E6B4A', '#3E8E5F', '#7DBB99', '#E8933F', '#F2C879', '#C96A20', '#8A6A3B']

const trendOption = computed<EChartsOption>(() => ({
  tooltip: {
    trigger: 'axis',
    renderMode: 'richText',
    confine: true,
  },
  legend: { right: 0, top: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11 } },
  grid: { left: 8, right: 8, top: 34, bottom: 4, containLabel: true },
  xAxis: {
    type: 'category',
    data: trend.value.dates,
    axisLine: { lineStyle: { color: '#E7E1D2' } },
    axisTick: { show: false },
    axisLabel: { fontSize: 11, color: '#A8A294' },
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
      symbol: 'circle',
      symbolSize: 5,
      yAxisIndex: 0,
      data: trend.value.amounts,
      itemStyle: { color: '#2E6B4A' },
      lineStyle: { color: '#2E6B4A', width: 2 },
      areaStyle: {
        color: {
          type: 'linear',
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: 'rgba(46,107,74,0.20)' },
            { offset: 1, color: 'rgba(46,107,74,0.02)' },
          ],
        },
      },
    },
    {
      name: '订单量(单)',
      type: 'bar',
      yAxisIndex: 1,
      barWidth: 10,
      data: trend.value.orders,
      itemStyle: { color: '#D97A2E', borderRadius: [4, 4, 0, 0] },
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
      avoidLabelOverlap: true,
      label: { formatter: '{b} {d}%', fontSize: 10 },
      labelLine: { length: 6, length2: 6 },
      data: pie.value,
    },
  ],
}))

async function loadAll(): Promise<void> {
  loading.value = true
  try {
    const [k, t, p, td, lo] = await Promise.all([
      dashboardApi.kpi(),
      dashboardApi.trend(14),
      dashboardApi.categoryPie(),
      dashboardApi.todo(),
      dashboardApi.latestOrders(5),
    ])
    kpi.value = k
    trend.value = t
    pie.value = p
    todos.value = td
    latest.value = lo
  } finally {
    loading.value = false
  }
}

function go(path: string): void {
  router.push(path)
}

function statusMeta(status: number) {
  return ORDER_STATUS[status] ?? { text: '未知', tone: 'n' as const }
}

onMounted(loadAll)
</script>

<template>
  <div v-loading="loading" class="page">
    <div v-if="showOrder || showStats" class="kpi-grid">
      <template v-if="showOrder">
        <KpiCard
          label="今日订单"
          :value="kpi?.todayOrder ?? 0"
          unit="单"
          icon="ShoppingCart"
          icon-bg="#2E6B4A"
          :delta="kpi?.todayOrderDelta ?? 0"
          delta-text="较昨日"
        />
        <KpiCard
          label="今日销售额"
          :value="fen2yuanThousands(kpi?.todayAmountFen ?? 0)"
          unit="元"
          icon="Money"
          icon-bg="#D97A2E"
          :delta="kpi?.todayAmountDelta ?? 0"
          delta-text="较昨日"
        />
        <KpiCard
          label="待接单订单"
          :value="kpi?.pendingAccept ?? 0"
          unit="单"
          icon="Van"
          icon-bg="#3B6EA5"
          :delta-text="
            kpi && (kpi.pendingAcceptOverdue ?? 0) > 0
              ? `超时 ${kpi.pendingAcceptOverdue} 笔（>24h）`
              : '需尽快接单'
          "
          :delta-danger="!!kpi && (kpi.pendingAcceptOverdue ?? 0) > 0"
        />
      </template>
      <KpiCard
        v-if="showStats"
        label="助残增收累计"
        :value="formatWan(kpi?.charityIncomeTotalFen ?? 0)"
        icon="Present"
        icon-bg="#3E8E5F"
        :delta-text="`帮扶农户 ${kpi?.farmerCount ?? 0} 户 · 含历史累计`"
      />
    </div>

    <div v-if="showStats" class="two-col">
      <PanelCard title="销售趋势" subtitle="近 14 日">
        <template #extra>
          <el-button link type="primary" @click="go('/stats')">前往统计 ›</el-button>
        </template>
        <ChartBox :option="trendOption" height="300px" :empty="!trend.dates.length" />
      </PanelCard>

      <PanelCard title="品类销售占比" subtitle="本月">
        <ChartBox :option="pieOption" height="300px" :empty="!pie.length" />
      </PanelCard>
    </div>

    <div :class="showOrder ? 'two-col-2' : ''">
      <PanelCard title="待办事项" :subtitle="`${todos.length} 项待处理`">
        <el-empty v-if="!todos.length" description="暂无待办" :image-size="70">
          <el-button v-if="canReviewFarmer" type="primary" plain @click="go('/farmer')">去农户管理</el-button>
        </el-empty>
        <div v-else class="todo-list">
          <div v-for="(t, i) in todos" :key="i" class="todo-item">
            <span class="ic" :style="{ background: TODO_TONE[t.type] || '#3E8E5F' }">
              <el-icon><Bell /></el-icon>
            </span>
            <div class="txt">
              <div class="tt">{{ t.title }}</div>
              <div class="ds">{{ t.desc }}</div>
            </div>
            <el-button link type="primary" @click="go(t.targetPage)">去处理</el-button>
          </div>
        </div>
      </PanelCard>

      <PanelCard v-if="showOrder" title="最新订单" subtitle="近 5 笔">
        <template #extra>
          <el-button link type="primary" @click="go('/order')">查看全部 ›</el-button>
        </template>
        <div class="table-scroll">
          <table class="mini-table">
            <thead>
              <tr>
                <th>订单号</th>
                <th>买家</th>
                <th>商品</th>
                <th>金额</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!latest.length">
                <td colspan="5" class="empty">暂无数据</td>
              </tr>
              <tr v-for="o in latest" :key="o.orderNo">
                <td class="oid">{{ o.orderNo }}</td>
                <td>{{ o.buyerName }}</td>
                <td class="ellipsis">{{ o.goodsText }}</td>
                <td><span class="price"><i>¥</i>{{ fen2yuan(o.payAmountFen) }}</span></td>
                <td><StatusBadge :tone="statusMeta(o.status).tone" :text="statusMeta(o.status).text" /></td>
              </tr>
            </tbody>
          </table>
        </div>
      </PanelCard>
    </div>
  </div>
</template>

<style scoped lang="scss">
.table-scroll {
  overflow-x: auto;
}

:deep(.mini-table),
.mini-table {
  width: 100%;
  border-collapse: collapse;

  th {
    background: #faf8f1;
    color: var(--ink-2);
    font-size: 12px;
    font-weight: 500;
    text-align: left;
    padding: 10px 8px;
    white-space: nowrap;
  }

  td {
    font-size: 13px;
    padding: 11px 8px;
    border-bottom: 1px solid var(--line);
    white-space: nowrap;
  }

  .oid {
    color: var(--ink-2);
    font-size: 12px;
  }

  .ellipsis {
    max-width: 220px;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .empty {
    text-align: center;
    color: var(--ink-3);
    padding: 24px 0;
  }
}

.todo-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.todo-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border-radius: 10px;
  background: #fbf9f3;
}

.todo-item .ic {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 26px;
}

.todo-item .txt {
  flex: 1;
  min-width: 0;
}

.todo-item .tt {
  font-size: 13px;
  font-weight: 500;
}

.todo-item .ds {
  font-size: 11px;
  color: var(--ink-3);
}
</style>
