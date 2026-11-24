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
import { fundAuditApi, type FundAuditSummary } from '@/api/fundAudit'
import { ORDER_STATUS, PERM } from '@/config/constants'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
import { formatShortTime } from '@/utils/date'
import { CHART_INK, CHART_PALETTE, alpha } from '@/utils/chartTheme'
import { useUserStore } from '@/store/user'
import KpiCard from '@/components/KpiCard.vue'
import PanelCard from '@/components/PanelCard.vue'
import ChartBox from '@/components/ChartBox.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import { runLoad } from '@/utils/pageLoad'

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
  order: '#b45309',
  farmer: '#2563eb',
  aftersale: '#dc2626',
  stock: '#d97706',
  duration: '#7c3aed',
}

const latest = ref<LatestOrder[]>([])
const fundAlerts = ref<FundAuditSummary | null>(null)
const loading = ref(false)

const PIE_COLOR = CHART_PALETTE

const trendOption = computed<EChartsOption>(() => ({
  tooltip: {
    trigger: 'axis',
    renderMode: 'richText',
    confine: true,
  },
  // 图例放中间、轴名放在图例下方：旧版图例在右上角，和右侧「订单量(单)」轴名
  // 完全重叠，运营看到的就是文字叠字。
  legend: { left: 'center', top: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11 } },
  grid: { left: 8, right: 8, top: 48, bottom: 4, containLabel: true },
  xAxis: {
    type: 'category',
    data: trend.value.dates,
    axisLine: { lineStyle: { color: CHART_INK.axis } },
    axisTick: { show: false },
    axisLabel: { fontSize: 11, color: CHART_INK.label },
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
      symbol: 'circle',
      symbolSize: 5,
      yAxisIndex: 0,
      data: trend.value.amounts,
      itemStyle: { color: CHART_PALETTE[0] },
      lineStyle: { color: CHART_PALETTE[0], width: 2 },
      areaStyle: {
        color: {
          type: 'linear',
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: alpha(CHART_PALETTE[0], 0.18) },
            { offset: 1, color: alpha(CHART_PALETTE[0], 0.01) },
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
      itemStyle: { color: CHART_PALETTE[2], borderRadius: [4, 4, 0, 0] },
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
    // 每个区块独立赋值：一个接口抖动不应让其它已经拿到的数据也一起消失。
    // 全部结束后只要有一项失败，就抛给 runLoad 统一展示横幅。
    const results = await Promise.allSettled([
      dashboardApi.kpi().then((v) => { kpi.value = v }),
      dashboardApi.trend(14).then((v) => { trend.value = v }),
      dashboardApi.categoryPie().then((v) => { pie.value = v }),
      dashboardApi.todo().then((v) => { todos.value = v }),
      dashboardApi.latestOrders(5).then((v) => { latest.value = v }),
      fundAuditApi.dashboardAlerts().then((v) => { fundAlerts.value = v }).catch(() => null),
    ])
    const failed = results.find((r) => r.status === 'rejected')
    if (failed && failed.status === 'rejected') throw failed.reason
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

onMounted(() => runLoad(loadAll))
</script>

<template>
  <div v-loading="loading" class="page">
    <div class="page-note">
      <b>工作台</b>：今天要处理什么 —— 今日订单 / 销售额、待办事项、近 14 日趋势和最新订单。
      看一段时间的经营分析和排行，请前往「数据统计」。
      <el-button link type="primary" @click="go('/stats')">前往数据统计 ›</el-button>
    </div>

    <!-- 资金对账告警：超管必读，发现即为异常，不等人工打开台账 -->
    <div
      v-if="fundAlerts?.visible && !fundAlerts.ok"
      class="fund-alert"
      :class="fundAlerts.criticalCount > 0 ? 'is-critical' : 'is-warning'"
      @click="go('/finance')"
    >
      <div class="fund-alert-title">
        <el-icon><WarningFilled /></el-icon>
        资金对账异常 {{ fundAlerts.issueCount }} 笔
        <span class="fund-alert-sub">
          严重 {{ fundAlerts.criticalCount }} / 高风险 {{ fundAlerts.highCount }} ·
          {{ fundAlerts.checkedAtText }} · 点击前往资金台账处理
        </span>
      </div>
      <div class="fund-alert-layers">
        <span>支付与订单 {{ fundAlerts.layers.payment.count }}</span>
        <span>退款与结算 {{ fundAlerts.layers.refund.count }}</span>
        <span>总账复核 {{ fundAlerts.layers.ledger.count }}</span>
        <span v-if="fundAlerts.balance.outflowExceedsInflow" class="bad">资金流出 &gt; 流入</span>
      </div>
      <ul>
        <li v-for="(item, idx) in fundAlerts.issues.slice(0, 3)" :key="item.code + item.orderNo + idx">
          <b>{{ item.severity === 'critical' ? '严重' : '高风险' }}</b>
          {{ item.orderNo ? item.orderNo + '：' : '' }}{{ item.message }}
        </li>
      </ul>
    </div>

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
          :value="formatAmountCompact(kpi?.todayAmountFen ?? 0)"
          icon="Money"
          icon-bg="#b45309"
          :delta="kpi?.todayAmountDelta ?? 0"
          delta-text="较昨日"
        />
        <KpiCard
          label="待发货订单"
          :value="kpi?.pendingAccept ?? 0"
          unit="单"
          icon="Van"
          icon-bg="#2563eb"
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
        :value="formatAmountCompact(kpi?.charityIncomeTotalFen ?? 0)"
        icon="Present"
        icon-bg="#3E8E5F"
        :delta-text="`帮扶农户 ${kpi?.farmerCount ?? 0} 户`"
        hint="仅统计已入库的农户收益账单，不含演示历史基线；上线后从 0 开始累计"
      />
    </div>

    <div v-if="showStats" class="two-col">
      <PanelCard title="销售趋势" subtitle="近 14 日">
        <template #extra>
          <el-button link type="primary" @click="go('/stats')">前往统计 ›</el-button>
        </template>
        <ChartBox :option="trendOption" height="300px" :empty="!trend.dates.length" />
      </PanelCard>

      <PanelCard title="品类销售占比" subtitle="已完成订单累计">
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

.fund-alert {
  margin-bottom: 14px;
  padding: 12px 16px;
  border-radius: var(--radius);
  border: 1px solid rgba(214, 69, 65, 0.35);
  background: rgba(214, 69, 65, 0.07);
  cursor: pointer;

  &.is-warning {
    border-color: rgba(217, 142, 43, 0.4);
    background: rgba(217, 142, 43, 0.08);
  }

  .fund-alert-title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 14px;
    font-weight: 700;
    color: var(--red, #d64541);
  }

  &.is-warning .fund-alert-title {
    color: #b26a12;
  }

  .fund-alert-sub {
    font-size: 12px;
    font-weight: 400;
    color: var(--ink-2);
  }

  .fund-alert-layers {
    display: flex;
    gap: 12px;
    flex-wrap: wrap;
    margin-top: 8px;
    font-size: 12px;
    color: var(--ink-2);

    .bad {
      color: var(--red, #d64541);
      font-weight: 700;
    }
  }

  ul {
    margin: 8px 0 0;
    padding-left: 18px;
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-1);

    b {
      margin-right: 6px;
      color: var(--red, #d64541);
    }
  }
}

.table-scroll {
  overflow-x: auto;
}

:deep(.mini-table),
.mini-table {
  width: 100%;
  border-collapse: collapse;

  th {
    background: hsl(var(--muted) / 0.55);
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
  border-radius: var(--radius-md);
  background: hsl(var(--muted) / 0.45);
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
