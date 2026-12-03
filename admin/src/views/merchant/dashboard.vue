<script setup lang="ts">
/**
 * 商家经营工作台（A25）
 *
 * 定位：商家每天打开后台只看这一页就能决定「今天该干什么」——
 * 有没有新单、要不要发货、什么货快没了、这两天卖得怎么样。
 * 不做花哨图表，KPI 和待办优先，趋势图放第二屏。
 *
 * 视觉对齐：店铺抬头 / 待办方块 / 两栏面板 / 最近订单表全部按
 * 设计稿「面板卡 + 1px 描边 + 圆角 8px + 无投影」语言落地。
 */
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { EChartsOption } from 'echarts'
import { CHART_INK, CHART_PALETTE } from '@/utils/chartTheme'
import { merchantApi, type MerchantOverview } from '@/api/merchant'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
import { useUserStore } from '@/store/user'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'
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

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  loadError.value = ''
  try {
    const res = await merchantApi.overview()
    if (!loadGuard.isLatest(my)) return
    data.value = res
  } catch (e) {
    // 未绑定店铺 / 店铺被停用时，页面要给出明确原因，而不是一片 0
    if (loadGuard.isLatest(my)) loadError.value = (e as Error)?.message || '经营数据加载失败'
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

onMounted(() => runLoad(load))

/** 订单状态 → 徽标色：待付款红色、待接单橙色区分（StatusBadge 仅 g/o/r/b/n 五档，无深橙，用红档拉开） */
function statusTone(status: number): 'o' | 'b' | 'g' | 'r' | 'n' {
  if (status === 0) return 'r'
  if (status === 1) return 'o'
  if (status === 2) return 'b'
  if (status === 3) return 'g'
  if (status === 5) return 'r'
  return 'n'
}

/** 最近订单行操作：按状态给出最该做的一步（一单一店，直接进履约页处理本店订单） */
function orderAction(status: number): { text: string; danger?: boolean } {
  if (status === 1) return { text: '去发货' }
  if (status === 5) return { text: '处理', danger: true }
  return { text: '查看' }
}

function goOrder(status: number): void {
  if (status === 1) router.push('/fulfill?status=1')
  else if (status === 5) router.push('/fulfill?status=5')
  else router.push('/fulfill')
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
      itemStyle: { color: CHART_PALETTE[0], borderRadius: [4, 4, 0, 0] },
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
  { key: 'ship', label: '待发货', value: kpi.value?.pendingShip ?? 0, foot: '订单已付款，等待打包寄出', to: '/fulfill?status=1' },
  { key: 'receive', label: '待收货', value: kpi.value?.pendingReceive ?? 0, foot: '等待买家确认收货', to: '/fulfill?status=2' },
  { key: 'after', label: '售后待处理', value: kpi.value?.afterSale ?? 0, foot: '买家申请退款，待处理', to: '/fulfill?status=5', danger: true },
  { key: 'stock', label: '库存预警', value: kpi.value?.lowStockCount ?? 0, foot: '在售商品库存 ≤ 5 件', to: '/goods' },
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
    />
    <el-alert
      v-else-if="loadError"
      type="warning"
      :closable="false"
      show-icon
      title="经营数据暂时取不到"
      :description="loadError"
    />

    <!-- 店铺抬头：商家第一眼要确认「我操作的是哪家店」 -->
    <PanelCard v-if="shop" body-class="shop-hd-bd">
      <div class="shop-head">
        <div class="sh-main">
          <div class="sh-name">
            {{ shop.name }}
            <StatusBadge :tone="shop.status === 1 ? 'g' : 'n'" :text="shop.statusText" />
          </div>
          <div class="sh-meta">
            <span>类型：{{ shop.kindText }}店铺</span>
            <span v-if="shop.businessHours">营业时间：{{ shop.businessHours }}</span>
            <span v-if="shop.address">地址：{{ shop.address }}</span>
          </div>
        </div>
        <div class="sh-extra">
          <el-button @click="router.push('/merchant/shop')">店铺设置</el-button>
          <el-button type="primary" @click="router.push('/goods/edit')">上新商品</el-button>
        </div>
      </div>
    </PanelCard>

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
        icon-bg="#B45309"
        :delta-text="(kpi?.pendingShip ?? 0) > 0 ? '需当天处理，超时将影响履约' : '没有积压'"
        :delta-danger="(kpi?.pendingShip ?? 0) > 0"
      />
      <KpiCard
        label="在售商品"
        :value="kpi?.onSaleCount ?? 0"
        unit="件"
        icon="Goods"
        icon-bg="#2563EB"
        :delta-text="`下架 ${kpi?.offSaleCount ?? 0} / 共 ${kpi?.goodsTotal ?? 0} 件`"
      />
    </div>

    <!-- 待办方块：数字为 0 的置灰不可点 -->
    <div class="todo-grid">
      <button
        v-for="t in todos"
        :key="t.key"
        class="todo-card"
        :class="{ zero: !t.value }"
        :disabled="!t.value"
        @click="router.push(t.to)"
      >
        <div class="tc-label">{{ t.label }}</div>
        <div class="tc-value" :class="{ danger: t.danger && t.value }">{{ t.value }}<span class="unit">{{ t.key === 'stock' ? '项' : '单' }}</span></div>
        <div class="tc-foot">{{ t.foot }}</div>
      </button>
    </div>

    <div class="two-col">
      <PanelCard title="近 7 日经营" subtitle="柱 = 销售额（元）· 线 = 订单数">
        <ChartBox :option="trendOption" height="240px" :loading="loading" />
      </PanelCard>

      <PanelCard title="库存预警" subtitle="≤ 5 件 · ≤ 2 件标红">
        <div v-if="!(data?.lowStock.length ?? 0)" class="empty">库存都很充足，不用补货</div>
        <ul v-else class="stock-list">
          <li v-for="g in data?.lowStock" :key="g.goodsId" class="stock-row">
            <img v-if="g.image" class="stock-img" :src="g.image" alt="" />
            <span class="stock-name">{{ g.name }}</span>
            <span class="stock-qty" :class="{ danger: g.stock <= 2 }">{{ g.stock }} 件</span>
            <StatusBadge :tone="g.stock <= 2 ? 'r' : 'o'" :text="g.stock <= 2 ? '补货' : '关注'" />
          </li>
        </ul>
      </PanelCard>
    </div>

    <PanelCard title="最近订单" subtitle="最近 6 笔" body-class="no-pad">
      <template #extra>
        <el-button link type="primary" @click="router.push('/fulfill')">查看全部 ›</el-button>
      </template>
      <el-table :data="data?.recentOrders ?? []" empty-text="还没有订单" style="width: 100%">
        <el-table-column label="订单号" min-width="170" prop="orderNo" />
        <el-table-column label="商品" min-width="200" prop="goodsText" show-overflow-tooltip />
        <el-table-column label="实付" min-width="110">
          <template #default="{ row }">
            <span class="price"><i class="cny">¥</i>{{ fen2yuan(row.payAmountFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="110">
          <template #default="{ row }">
            <StatusBadge :tone="statusTone(row.status)" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="下单时间" min-width="160" prop="createTime" />
        <el-table-column label="操作" min-width="100" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" :class="{ 'act-danger': orderAction(row.status).danger }" @click="goOrder(row.status)">
              {{ orderAction(row.status).text }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
/* 店铺抬头：白底面板 + 1px 描边，与设计稿一致（不再用渐变横幅） */
.shop-hd-bd {
  padding: 16px 20px;
}

.shop-head {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

.sh-main {
  flex: 1;
  min-width: 0;
}

.sh-name {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--fs-xl);
  font-weight: 600;
  color: var(--ink);
}

.sh-meta {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  margin-top: 8px;
  font-size: var(--fs-sm);
  color: var(--ink-2);
}

.sh-extra {
  margin-left: auto;
  display: flex;
  gap: 8px;
}

/* 待办方块 */
.todo-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
}

.todo-card {
  display: block;
  width: 100%;
  text-align: left;
  padding: 16px 18px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: hsl(var(--card));
  cursor: pointer;
  transition: border-color 0.15s ease;

  &:hover:not(:disabled) {
    border-color: var(--green-500);
  }

  &.zero {
    opacity: 0.55;
    cursor: not-allowed;
  }
}

.tc-label {
  font-size: var(--fs-sm);
  color: var(--ink-2);
}

.tc-value {
  margin-top: 8px;
  font-family: var(--font-serif);
  font-size: var(--fs-num);
  font-weight: 600;
  line-height: 1.1;
  color: var(--ink);

  .unit {
    margin-left: 4px;
    font-family: var(--font-sans);
    font-size: var(--fs-xs);
    font-weight: 400;
    color: var(--ink-3);
  }

  &.danger {
    color: var(--red);
  }
}

.tc-foot {
  margin-top: 8px;
  font-size: var(--fs-xs);
  color: var(--ink-3);
}

/* 库存预警列表 */
.stock-list {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 240px;
  overflow-y: auto;
}

.stock-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--line);

  &:last-child {
    border-bottom: 0;
  }
}

.stock-img {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-md);
  object-fit: cover;
  flex: 0 0 36px;
  background: hsl(var(--muted));
}

.stock-name {
  flex: 1;
  min-width: 0;
  font-size: var(--fs-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stock-qty {
  font-family: var(--font-serif);
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--amber-700);
  white-space: nowrap;

  &.danger {
    color: var(--red);
  }
}

.act-danger {
  color: var(--red);
}

.empty {
  padding: 28px 0;
  text-align: center;
  font-size: var(--fs-sm);
  color: var(--ink-3);
}

@media (max-width: 1100px) {
  .kpi-grid,
  .todo-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
