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

/** 待办类型 → 图标（设计稿每条待办用各自语义的图标，未登记的走铃铛兜底） */
const TODO_ICON: Record<string, string> = {
  order: 'Clock',
  farmer: 'Document',
  aftersale: 'Tickets',
  stock: 'Warning',
  duration: 'Timer',
}
function todoIcon(type: string): string {
  return TODO_ICON[type] || 'Bell'
}

/** 6 位 hex → 透明度 rgba，用于「浅色底 + 同色图标」的待办图标块 */
function tint(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex).trim())
  if (!m) return 'transparent'
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

/**
 * 图表配色：全部取自 var.scss 的品牌绿阶（主绿 / 浅绿 / 最浅），
 * 比原来的多色板更贴设计稿的「同一色系深浅表达占比」。
 */
const PIE_COLOR = ['#2e6b4a', '#3e8e5f', '#7dbb99', '#c8e0d2']

const pieTotal = computed(() => pie.value.reduce((s, p) => s + Number(p.value || 0), 0))
function piePercent(value: number): number {
  if (!pieTotal.value) return 0
  return Math.round((Number(value || 0) / pieTotal.value) * 100)
}

const trendOption = computed<EChartsOption>(() => ({
  tooltip: {
    trigger: 'axis',
    renderMode: 'richText',
    confine: true,
  },
  // 图例已上移到面板头部（HTML 小圆点），图内不再重复画一份
  legend: { show: false },
  grid: { left: 4, right: 4, top: 34, bottom: 0, containLabel: true },
  xAxis: {
    type: 'category',
    data: trend.value.dates,
    axisLine: { lineStyle: { color: CHART_INK.axis } },
    axisTick: { show: false },
    axisLabel: { fontSize: 11, color: CHART_INK.label, margin: 10 },
  },
  yAxis: [
    {
      type: 'value',
      name: '销售额（元）',
      nameGap: 14,
      nameTextStyle: { fontSize: 11, color: CHART_INK.label, align: 'left' },
      splitLine: { lineStyle: { color: CHART_INK.split } },
      axisLabel: {
        fontSize: 11,
        color: CHART_INK.label,
        formatter: (v: number) => v.toLocaleString('en-US'),
      },
    },
    {
      type: 'value',
      name: '订单量（单）',
      nameGap: 14,
      nameTextStyle: { fontSize: 11, color: CHART_INK.label, align: 'right' },
      splitLine: { show: false },
      axisLabel: { fontSize: 11, color: CHART_INK.label },
    },
  ],
  series: [
    {
      name: '销售额（元）',
      type: 'line',
      smooth: true,
      symbol: 'circle',
      symbolSize: 5,
      yAxisIndex: 0,
      data: trend.value.amounts,
      itemStyle: { color: CHART_PALETTE[0] },
      lineStyle: { color: CHART_PALETTE[0], width: 2 },
    },
    {
      name: '订单量（单）',
      type: 'bar',
      yAxisIndex: 1,
      barWidth: 16,
      data: trend.value.orders,
      itemStyle: { color: alpha(CHART_PALETTE[0], 0.16), borderRadius: [3, 3, 0, 0] },
    },
  ],
}))

const pieOption = computed<EChartsOption>(() => ({
  color: PIE_COLOR,
  tooltip: { trigger: 'item', confine: true, formatter: '{b}: ¥{c} ({d}%)' },
  // 环形图的图例用面板里的 HTML 列表（名称左、占比右对齐），图内不再画
  legend: { show: false },
  // 环心显示今日销售额（金额与 KPI 卡同一口径）
  title: {
    text: formatAmountCompact(kpi.value?.todayAmountFen ?? 0),
    subtext: '今日销售额',
    left: '34%',
    top: '44%',
    textAlign: 'center',
    textVerticalAlign: 'middle',
    itemGap: 6,
    textStyle: {
      fontFamily: "'Noto Serif SC', serif",
      fontSize: 20,
      fontWeight: 600,
      color: '#09090b',
    },
    subtextStyle: { fontSize: 12, color: CHART_INK.label },
  },
  series: [
    {
      type: 'pie',
      radius: ['64%', '88%'],
      center: ['34%', '50%'],
      avoidLabelOverlap: true,
      label: { show: false },
      labelLine: { show: false },
      itemStyle: { borderColor: '#ffffff', borderWidth: 2 },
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
  <div v-loading="loading" class="page dash">
    <!-- 顶部引导条（A31：浅蓝底，一句话导流到数据统计） -->
    <div class="guide">
      <span class="guide-txt">看经营分析去数据统计</span>
      <el-button link type="primary" class="guide-go" @click="go('/stats')">
        前往数据统计 ›
      </el-button>
    </div>

    <!-- 资金对账告警：超管必读，发现即为异常，不等人工打开台账 -->
    <div
      v-if="fundAlerts?.visible && !fundAlerts.ok"
      class="fund-alert"
      :class="fundAlerts.criticalCount > 0 ? 'is-critical' : 'is-warning'"
      @click="go('/finance')"
    >
      <div class="fa-head">
        <el-icon class="fa-ic"><WarningFilled /></el-icon>
        <span class="fa-title">资金核对异常 {{ fundAlerts.issueCount }} 笔</span>
        <span class="fa-sub">
          · 严重 {{ fundAlerts.criticalCount }} / 高风险 {{ fundAlerts.highCount }}
          · 核对时间 {{ fundAlerts.checkedAtText }}
        </span>
        <span class="fa-layers">
          <span class="layer" :class="{ bad: fundAlerts.layers.payment.count > 0 }">
            支付与订单 {{ fundAlerts.layers.payment.count > 0 ? '✗' : '✓' }}
          </span>
          <span class="layer" :class="{ bad: fundAlerts.layers.refund.count > 0 }">
            退款与结算 {{ fundAlerts.layers.refund.count > 0 ? '✗' : '✓' }}
          </span>
          <span class="layer" :class="{ bad: fundAlerts.layers.ledger.count > 0 }">
            总账复核 {{ fundAlerts.layers.ledger.count > 0 ? '✗' : '✓' }}
          </span>
        </span>
        <span class="fa-go">查看资金台账 ›</span>
      </div>

      <div class="fa-body">
        <span v-if="fundAlerts.balance.outflowExceedsInflow" class="fa-flow">资金流出 &gt; 流入</span>
        <span
          v-for="(item, idx) in fundAlerts.issues.slice(0, 3)"
          :key="item.code + item.orderNo + idx"
          class="fa-issue"
        >
          {{ idx + 1 }}. {{ item.orderNo ? item.orderNo + ' ' : '' }}{{ item.message }}
        </span>
      </div>
    </div>

    <div v-if="showOrder || showStats" class="kpi-grid dash-kpi">
      <template v-if="showOrder">
        <KpiCard
          label="今日订单"
          :value="kpi?.todayOrder ?? 0"
          unit="单"
          icon="Document"
          icon-bg="#2e6b4a"
          :delta="kpi?.todayOrderDelta ?? 0"
          delta-text="较昨日"
          class="kpi-pill"
        />
        <KpiCard
          label="今日销售额"
          :value="formatAmountCompact(kpi?.todayAmountFen ?? 0)"
          icon="Money"
          icon-bg="#b45309"
          :delta="kpi?.todayAmountDelta ?? 0"
          delta-text="较昨日"
          class="kpi-pill kpi-money"
        />
        <KpiCard
          label="待发货订单"
          :value="kpi?.pendingAccept ?? 0"
          unit="单"
          icon="Van"
          icon-bg="#dc2626"
          :delta-text="
            kpi && (kpi.pendingAcceptOverdue ?? 0) > 0
              ? `超时 ${kpi.pendingAcceptOverdue} 笔（>24h）`
              : '需尽快接单'
          "
          :delta-danger="!!kpi && (kpi.pendingAcceptOverdue ?? 0) > 0"
          class="kpi-pill"
          :class="{ 'is-danger': !!kpi && (kpi.pendingAcceptOverdue ?? 0) > 0 }"
        />
      </template>
      <KpiCard
        v-if="showStats"
        label="助残增收累计"
        :value="formatAmountCompact(kpi?.charityIncomeTotalFen ?? 0)"
        icon="UserFilled"
        icon-bg="#2e6b4a"
        :delta-text="`帮扶农户 ${kpi?.farmerCount ?? 0} 位`"
        hint="仅统计已入库的农户收益账单，不含演示历史基线；上线后从 0 开始累计"
        class="kpi-pill kpi-money"
      />
    </div>

    <div v-if="showStats" class="two-col">
      <PanelCard title="销售趋势" subtitle="· 近 14 日">
        <template #extra>
          <span class="lg"><i class="dot dot-amt" />销售额（元）</span>
          <span class="lg"><i class="dot dot-ord" />订单量（单）</span>
          <el-button link type="primary" class="lg-go" @click="go('/stats')">前往统计 ›</el-button>
        </template>
        <ChartBox :option="trendOption" height="252px" :empty="!trend.dates.length" />
      </PanelCard>

      <PanelCard title="品类销售占比">
        <template #extra>
          <el-button link type="primary" class="lg-go" @click="go('/stats')">前往统计 ›</el-button>
        </template>
        <div class="pie-wrap">
          <div class="pie-chart">
            <ChartBox :option="pieOption" height="184px" :empty="!pie.length" />
          </div>
          <ul class="pie-legend">
            <li v-for="(p, i) in pie" :key="p.name">
              <span class="pin" :style="{ background: PIE_COLOR[i % PIE_COLOR.length] }" />
              <span class="nm">{{ p.name }}</span>
              <span class="pc">{{ piePercent(p.value) }}%</span>
            </li>
          </ul>
        </div>
      </PanelCard>
    </div>

    <div class="two-col-2">
      <PanelCard title="待办事项">
        <template #extra>
          <span class="panel-count">{{ todos.length }} 项待处理</span>
        </template>
        <el-empty v-if="!todos.length" description="暂无待办" :image-size="70">
          <el-button v-if="canReviewFarmer" type="primary" plain @click="go('/farmer')">去农户管理</el-button>
        </el-empty>
        <div v-else class="todo-list">
          <div v-for="(t, i) in todos" :key="i" class="todo-item">
            <span
              class="ic"
              :style="{
                color: TODO_TONE[t.type] || '#2e6b4a',
                background: tint(TODO_TONE[t.type] || '#2e6b4a', 0.12),
              }"
            >
              <el-icon><component :is="todoIcon(t.type)" /></el-icon>
            </span>
            <div class="txt">
              <div class="tt">{{ t.title }}</div>
              <div class="ds">{{ t.desc }}</div>
            </div>
            <el-button class="todo-go" @click="go(t.targetPage)">去处理</el-button>
          </div>
        </div>
      </PanelCard>

      <PanelCard v-if="showOrder" title="最新订单">
        <template #extra>
          <el-button link type="primary" class="lg-go" @click="go('/order')">查看全部 ›</el-button>
        </template>
        <div class="table-scroll">
          <table class="mini-table">
            <thead>
              <tr>
                <th>订单号</th>
                <th>买家</th>
                <th>商品</th>
                <th class="ta-r">金额</th>
                <th>状态</th>
                <th>下单时间</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!latest.length">
                <td colspan="6" class="empty">暂无数据</td>
              </tr>
              <tr v-for="o in latest" :key="o.orderNo">
                <td class="oid">{{ o.orderNo }}</td>
                <td>{{ o.buyerName }}</td>
                <td class="ellipsis">{{ o.goodsText }}</td>
                <td class="ta-r"><span class="price"><i>¥</i>{{ fen2yuan(o.payAmountFen) }}</span></td>
                <td><StatusBadge :tone="statusMeta(o.status).tone" :text="statusMeta(o.status).text" /></td>
                <td class="time">{{ formatShortTime(o.createTime) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </PanelCard>
    </div>
  </div>
</template>

<style scoped lang="scss">
/* ------------------------------ 顶部引导条 ------------------------------ */
.guide {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 16px;
  border-radius: var(--radius-md);
  background: var(--blue-100);
  font-size: 13px;
  color: var(--blue);

  .guide-txt {
    font-weight: 500;
  }

  .guide-go {
    margin-left: auto;
    flex: none;
    font-size: 13px;
    color: var(--ink-2);
  }
}

/* ------------------------------ 资金对账告警条 ------------------------------ */
.fund-alert {
  padding: 10px 16px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--amber-100);
  background: var(--amber-100);
  cursor: pointer;

  &.is-critical {
    background: var(--red-100);
    border-color: var(--red-100);
  }
}

.fa-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 13px;
}

.fa-ic {
  flex: none;
  font-size: 15px;
  color: var(--amber-600);
}

.is-critical .fa-ic {
  color: var(--red);
}

.fa-title {
  flex: none;
  font-weight: 600;
  color: var(--amber-700);
}

.is-critical .fa-title {
  color: var(--red);
}

.fa-sub {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
  color: var(--amber-700);

  .is-critical & {
    color: var(--red);
  }
}

.fa-layers {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.layer {
  padding: 1px 8px;
  border-radius: var(--radius-sm);
  background: var(--green-100);
  color: var(--green-700);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;

  &.bad {
    background: var(--red-100);
    color: var(--red);
  }
}

.is-critical .layer {
  background: var(--paper);
}

.fa-go {
  margin-left: auto;
  flex: none;
  font-size: 12px;
  color: var(--ink-2);
}

.fa-body {
  display: flex;
  align-items: baseline;
  gap: 14px;
  margin-top: 8px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink-2);
}

.fa-flow {
  flex: none;
  font-weight: 600;
  color: var(--red);
}

.fa-issue {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* ------------------------------ KPI 卡 ------------------------------ */
.dash-kpi {
  align-items: stretch;
}

/* 设计稿：图标块靠左、纵向跨越「标签 + 数值」，标签与数值在右侧，说明胶囊在下方 */
:deep(.kpi) {
  padding: 16px;
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) auto;
  column-gap: 12px;
  align-items: center;
}

/* .lb 只是行内的包裹层，拆开后图标/文字/问号才能各自落到网格 */
:deep(.kpi .lb) {
  display: contents;
}

:deep(.kpi .ic) {
  grid-area: 1 / 1 / 3 / 2;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-md);
  font-size: 17px;
  margin: 0;
  align-self: start;
}

:deep(.kpi .lb-text) {
  grid-area: 1 / 2 / 2 / 3;
  font-size: 13px;
  line-height: 1.5;
  align-self: end;
}

:deep(.kpi .hint) {
  grid-area: 1 / 3 / 2 / 4;
  justify-self: end;
  align-self: end;
  margin-left: 0;
}

:deep(.kpi .num) {
  grid-area: 2 / 2 / 3 / 4;
  margin-top: 2px;
  font-size: 28px;
  align-self: start;
}

:deep(.kpi .delta) {
  grid-area: 3 / 2 / 4 / 4;
  justify-self: start;
  display: inline-block;
  margin-top: 12px;
  padding: 3px 10px;
  border-radius: var(--radius-sm);
  background: var(--green-100);
  color: var(--green-700);
  font-size: 12px;
}

/* 金额卡：serif + amber（与 .price 同一体系），单位仍是灰字 */
:deep(.kpi-money .num) {
  color: var(--amber-600);
}

:deep(.kpi .delta .pre),
:deep(.kpi .delta .up) {
  color: var(--green-700);
}

:deep(.kpi .delta .down) {
  color: var(--red);
}

:deep(.kpi.is-danger .delta) {
  background: var(--red-100);
}

:deep(.kpi.is-danger .delta .pre),
:deep(.kpi.is-danger .delta .down) {
  color: var(--red);
}

/* ------------------------------ 面板头部 ------------------------------ */
.panel-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--ink-2);
}

.lg {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--ink-2);
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
}

.dot-amt {
  background: var(--green-700);
}

.dot-ord {
  background: var(--green-300);
}

.lg-go {
  margin-left: 12px;
  font-size: 12px;
}

/* ------------------------------ 品类占比：环形 + 右侧图例 ------------------------------ */
.pie-wrap {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.pie-chart {
  flex: 0 0 56%;
  min-width: 0;
}

.pie-legend {
  flex: 1;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 12px;

  li {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--ink);
  }

  .pin {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex: none;
  }

  .nm {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .pc {
    margin-left: auto;
    flex: none;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
  }
}

/* ------------------------------ 待办事项 ------------------------------ */
.todo-list {
  display: flex;
  flex-direction: column;
}

.todo-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid var(--line);

  &:first-child {
    border-top: 0;
    padding-top: 2px;
  }
}

.todo-item .ic {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 28px;
  font-size: 15px;
}

.todo-item .txt {
  flex: 1;
  min-width: 0;
}

.todo-item .tt {
  font-size: 13px;
  font-weight: 500;
  color: var(--ink);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.todo-item .ds {
  margin-top: 2px;
  font-size: 12px;
  color: var(--ink-2);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.todo-go {
  flex: none;
  background: var(--paper);
  border-color: var(--green-700);
  color: var(--green-700);

  &:hover {
    background: var(--green-100);
    border-color: var(--green-700);
    color: var(--green-700);
  }
}

/* ------------------------------ 最新订单表 ------------------------------ */
.table-scroll {
  overflow-x: auto;
}

.mini-table {
  width: 100%;
  border-collapse: collapse;

  th {
    background: hsl(var(--muted) / 0.55);
    color: var(--ink-2);
    font-size: 12px;
    font-weight: 500;
    text-align: left;
    padding: 8px 10px;
    white-space: nowrap;
  }

  td {
    font-size: 13px;
    padding: 10px;
    border-bottom: 1px solid var(--line);
    white-space: nowrap;
  }

  tbody tr:last-child td {
    border-bottom: 0;
  }

  .ta-r {
    text-align: right;
  }

  .oid {
    color: var(--ink-2);
    font-size: 12px;
  }

  .time {
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
  }

  .ellipsis {
    max-width: 200px;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .empty {
    text-align: center;
    color: var(--ink-3);
    padding: 24px 0;
  }
}

/* 小屏：图表与表格两块上下堆叠，避免横向挤压 */
@media (max-width: 1180px) {
  .two-col,
  .two-col-2 {
    grid-template-columns: 1fr;
  }
}
</style>
