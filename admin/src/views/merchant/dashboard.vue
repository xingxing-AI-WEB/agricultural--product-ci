<script setup lang="ts">
/**
 * 商家经营工作台
 *
 * 定位：商家每天打开后台只看这一页就能决定「今天该干什么」——
 * 有没有新单、要不要发货、什么货快没了、这两天卖得怎么样。
 * 不做花哨图表，KPI 和待办优先，趋势图放第二屏。
 */
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { EChartsOption } from 'echarts'
import { CHART_INK, CHART_PALETTE } from '@/utils/chartTheme'
import { merchantApi, type MerchantOverview } from '@/api/merchant'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
import { useUserStore } from '@/store/user'
import KpiCard from '@/components/KpiCard.vue'
import PanelCard from '@/components/PanelCard.vue'
import ChartBox from '@/components/ChartBox.vue'
import StatusBadge from '@/components/StatusBadge.vue'

const router = useRouter()
const user = useUserStore()

const loading = ref(false)
const data = ref<MerchantOverview | null>(null)
const loadError = ref('')

const kpi = computed(() => data.value?.kpi)
const shop = computed(() => data.value?.shop)
const unbound = computed(() => user.merchantUnbound)

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    data.value = await merchantApi.overview()
  } catch (e) {
  // 未绑定店铺 / 店铺被停用时，页面要给出明确原因，而不是一片 0
    loadError.value = (e as Error)?.message || '经营数据加载失败'
  } finally {
    loading.value = false
  }
}

onMounted(load)

/** 订单状态 → 徽标色：待付款红色、待接单橙色区分（StatusBadge 仅 g/o/r/b/n 五档，无深橙，用红档拉开） */
function statusTone(status: number): 'o' | 'b' | 'g' | 'r' | 'n' {
  if (status === 0) return 'r'
  if (status === 1) return 'o'
  if (status === 2) return 'b'
  if (status === 3) return 'g'
  if (status === 5) return 'r'
  return 'n'
}

const trendOption = computed<EChartsOption>(() => ({
  tooltip: { trigger: 'axis', renderMode: 'richText', confine: true },
  legend: { right: 0, top: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11 } },
  grid: { left: 8, right: 8, top: 34, bottom: 4, containLabel: true },
  xAxis: {
    type: 'category',
    data: data.value?.trend.dates ?? [],
    axisLine: { lineStyle: { color: CHART_INK.axis } },
    axisTick: { show: false },
    axisLabel: { fontSize: 11, color: CHART_INK.label },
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
      barMaxWidth: 22,
      itemStyle: { color: CHART_PALETTE[1], borderRadius: [4, 4, 0, 0] },
      data: (data.value?.trend.amounts ?? []).map((v) => Number((v / 100).toFixed(2))),
    },
    {
      name: '订单数',
      type: 'line',
      yAxisIndex: 1,
      smooth: true,
      symbolSize: 6,
      lineStyle: { width: 2, color: CHART_PALETTE[2] },
      itemStyle: { color: CHART_PALETTE[2] },
      data: data.value?.trend.orders ?? [],
    },
  ],
}))

/* 待办：数字为 0 的项也保留，商家需要知道「今天是真没有」而不是漏看了 */
const todos = computed(() => [
  { key: 'ship', label: '待发货', value: kpi.value?.pendingShip ?? 0, tone: 'o', to: '/fulfill?status=1' },
  { key: 'receive', label: '待收货', value: kpi.value?.pendingReceive ?? 0, tone: 'b', to: '/fulfill?status=2' },
  { key: 'after', label: '售后待处理', value: kpi.value?.afterSale ?? 0, tone: 'r', to: '/fulfill?status=5' },
  { key: 'stock', label: '库存预警', value: kpi.value?.lowStockCount ?? 0, tone: 'o', to: '/goods' },
])
</script>

<template>
  <div v-loading="loading" class="page">
    <el-alert
      v-if="unbound"
      type="error"
      :closable="false"
      show-icon
      title="账号还没绑定店铺"
      description="请联系平台运营完成店铺绑定，绑定后这里会显示本店经营数据。"
      style="margin-bottom: 16px"
    />
    <el-alert
      v-else-if="loadError"
      type="warning"
      :closable="false"
      show-icon
      title="经营数据暂时取不到"
      :description="loadError"
      style="margin-bottom: 16px"
    />

    <!-- 店铺抬头：商家第一眼要确认「我操作的是哪家店」 -->
    <section v-if="shop" class="shop-hd">
      <div class="hd-main">
        <div class="hd-title">
          {{ shop.name }}
          <StatusBadge :tone="shop.status === 1 ? 'g' : 'n'" :text="shop.statusText" />
        </div>
        <div class="hd-meta">
          <span>{{ shop.kindText }}</span>
          <span v-if="shop.shopTypeText">· {{ shop.shopTypeText }}</span>
          <span v-if="shop.businessHours">· 营业 {{ shop.businessHours }}</span>
          <span v-if="shop.address">· {{ shop.address }}</span>
        </div>
      </div>
      <div class="hd-act">
        <el-button @click="router.push('/merchant/shop')">店铺设置</el-button>
        <el-button type="primary" @click="router.push('/goods/edit')">上新商品</el-button>
      </div>
    </section>

    <!-- 四个核心 KPI -->
    <div class="kpi-grid">
      <KpiCard
        label="今日订单"
        :value="kpi?.todayOrderCount ?? 0"
        unit="单"
        icon="Tickets"
        icon-bg="#2E6B4A"
        :delta-text="`已付款 ${kpi?.todayPaidCount ?? 0} 单`"
      />
      <KpiCard
        label="今日销售额"
        :value="formatAmountCompact(kpi?.todayAmountFen ?? 0)"
        icon="Money"
        icon-bg="#3E8E5F"
        :delta-text="`近 30 天 ${formatAmountCompact(kpi?.last30AmountFen ?? 0)}`"
      />
      <KpiCard
        label="待发货"
        :value="kpi?.pendingShip ?? 0"
        unit="单"
        icon="Van"
        icon-bg="#b45309"
        :delta-text="(kpi?.pendingShip ?? 0) > 0 ? '需当天处理' : '没有积压'"
        :delta-danger="(kpi?.pendingShip ?? 0) > 0"
      />
      <KpiCard
        label="在售商品"
        :value="kpi?.onSaleCount ?? 0"
        unit="件"
        icon="Goods"
        icon-bg="#2563eb"
        :delta-text="`下架 ${kpi?.offSaleCount ?? 0} 件 · 共 ${kpi?.goodsTotal ?? 0} 件`"
      />
    </div>

    <!-- 待办条 -->
    <div class="todo-row">
      <button v-for="t in todos" :key="t.key" class="todo" :class="[t.tone, { zero: !t.value }]" @click="router.push(t.to)">
        <span class="todo-n">{{ t.value }}</span>
        <span class="todo-l">{{ t.label }}</span>
      </button>
    </div>

    <div class="two-col">
      <PanelCard title="近 7 日经营" subtitle="销售额按已付款订单统计">
        <ChartBox :option="trendOption" height="240px" :loading="loading" />
      </PanelCard>

      <PanelCard title="库存预警" :subtitle="`库存 ≤ 5 件的在售商品（${kpi?.lowStockCount ?? 0} 件）`">
        <div v-if="!(data?.lowStock.length ?? 0)" class="empty">库存都很充足，不用补货</div>
        <ul v-else class="stock-list">
          <li v-for="g in data?.lowStock" :key="g.goodsId" class="stock-item">
            <img v-if="g.image" class="stock-img" :src="g.image" alt="" />
            <span class="stock-nm">{{ g.name }}</span>
            <span class="stock-n" :class="{ danger: g.stock <= 2 }">剩 {{ g.stock }}</span>
          </li>
        </ul>
      </PanelCard>
    </div>

    <PanelCard title="最近订单" body-class="no-pad">
      <template #extra>
        <el-button link type="primary" @click="router.push('/fulfill')">去发货</el-button>
      </template>
      <el-table :data="data?.recentOrders ?? []" empty-text="还没有订单" style="width: 100%">
        <el-table-column label="订单号" min-width="170" prop="orderNo" />
        <el-table-column label="商品" min-width="200" prop="goodsText" show-overflow-tooltip />
        <el-table-column label="实付" min-width="110">
          <template #default="{ row }">
            <span class="price"><i>¥</i>{{ fen2yuan(row.payAmountFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="110">
          <template #default="{ row }">
            <StatusBadge :tone="statusTone(row.status)" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="下单时间" min-width="160" prop="createTime" />
      </el-table>
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.shop-hd {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 18px 20px;
  margin-bottom: 16px;
  border-radius: var(--radius);
  background: linear-gradient(120deg, #1d4f36 0%, #2e6b4a 60%, #3e8e5f 100%);
  color: #fff;
}

.hd-main {
  flex: 1;
  min-width: 0;
}

.hd-title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-family: var(--font-serif, serif);
  font-size: 20px;
  font-weight: 600;
}

.hd-meta {
  margin-top: 8px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.78);
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
}

.hd-act {
  display: flex;
  gap: 8px;
  flex: 0 0 auto;
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

/* 待办条：商家一天里点得最多的就是这四个方块 */
.todo-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 12px 0;
}

.todo {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 12px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--paper);
  cursor: pointer;
  text-align: left;
  transition: transform 0.15s ease, box-shadow 0.15s ease;

  &:hover {
    transform: translateY(-1px);
    box-shadow: var(--shadow);
  }

  &.zero {
    cursor: default;
    opacity: 0.55;
  }
}

.todo-n {
  font-family: var(--font-serif, serif);
  font-size: 22px;
  font-weight: 700;
}

.todo-l {
  font-size: 12px;
  color: var(--ink-2);
}

.todo.o .todo-n { color: #d97a2e; }
.todo.b .todo-n { color: #3b6ea5; }
.todo.r .todo-n { color: #d64541; }

.two-col {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
  gap: 12px;
  margin-bottom: 12px;
}

.stock-list {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 240px;
  overflow-y: auto;
}

.stock-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--line);

  &:last-child {
    border-bottom: 0;
  }
}

.stock-img {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  object-fit: cover;
  flex: 0 0 auto;
}

.stock-nm {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stock-n {
  font-size: 12px;
  color: var(--ink-2);

  &.danger {
    color: #d64541;
    font-weight: 600;
  }
}

.empty {
  padding: 28px 0;
  text-align: center;
  font-size: 13px;
  color: var(--ink-3);
}

@media (max-width: 1100px) {
  .kpi-grid,
  .todo-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .two-col {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
