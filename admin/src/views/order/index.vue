<script setup lang="ts">
/**
 * 订单管理（设计稿 A35）
 *
 * 页面结构：页头（标题 + 导出）→ 筛选（状态胶囊 + 关键词 + 时间范围 + 查询/重置）→ 订单表 → 分页；
 * 售后审核走共享弹窗 AfterSaleDialog（设计稿 A38 弹窗态）。
 *
 * 业务红线（不可弱化）：
 *   - 催付次数上限 BIZ.URGE_MAX_TIMES，服务端校验，前端只做防重复点击；
 *   - 售后审核必须走 orderApi.handleAfterSale（状态机 + 审计日志在服务端）；
 *   - 关键词统一检索口（订单号 / 买家昵称 / 手机后四位 / 用户 ID）保持不变；
 *   - URL 深链 ?status=&keyword= 保持不变。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { orderApi, type OrderListItem } from '@/api/order'
import { BIZ, ORDER_STATUS, ORDER_TABS, PERM } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import { formatDateTime, formatShortTime } from '@/utils/date'
import { downloadCsv, timestampSuffix } from '@/utils/download'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import Pager from '@/components/Pager.vue'
import CopyText from '@/components/CopyText.vue'
import AfterSaleDialog from '@/components/AfterSaleDialog.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const route = useRoute()
const router = useRouter()
const user = useUserStore()

/** 时间范围：键值与服务端 adminRules.withinRange 一一对应（all/today/7d/30d/month） */
const TIME_OPTIONS = [
  { key: 'all', name: '全部时间' },
  { key: 'today', name: '今日' },
  { key: '7d', name: '近 7 天' },
  { key: '30d', name: '近 30 天' },
  { key: 'month', name: '本月' },
]

function initialStatusKey(): string {
  const raw = String(route.query.status ?? 'all')
  const matched = ORDER_TABS.find((tab) => tab.key === raw || String(tab.status) === raw)
  return matched?.key ?? 'all'
}

const query = reactive({
  status: initialStatusKey(),
  timeRange: 'all',
  /**
   * 统一检索关键词：订单号 / 买家昵称 / 手机号后四位 / 用户 ID
   *
   * 只留订单号一个输入框时，客服拿到「张三没收到货」这类线索是查不了的 ——
   * 手上根本没有单号，只能先跑去别的模块翻。服务端 order/list 已支持该口径。
   */
  keyword: String(route.query.keyword ?? ''),
  pageNum: 1,
  pageSize: BIZ.PAGE_SIZE,
})

const list = ref<OrderListItem[]>([])
const total = ref(0)
const loading = ref(false)
/** 催付防重复：同一单请求进行中禁点 */
const urgingOrderNo = ref('')

/* ---------------- 状态胶囊计数（设计稿 A35 胶囊带数量徽标） ---------------- */
const tabCounts = reactive<Record<string, number>>({})
let countsSeq = 0

/**
 * 计数口径：与当前时间范围 / 关键词一致，只按状态切分。
 * 服务端暂无状态计数接口，用 pageSize=1 的轻量分页取 total（真实数据，不伪造）。
 */
async function loadCounts(): Promise<void> {
  const my = ++countsSeq
  await Promise.all(
    ORDER_TABS.map(async (tab) => {
      try {
        const res = await orderApi.list({ ...query, status: tab.status ?? '', pageNum: 1, pageSize: 1 })
        if (my === countsSeq) tabCounts[tab.key] = res.total
      } catch {
        /* 计数失败不阻塞列表 */
      }
    }),
  )
}

const tabs = computed(() =>
  ORDER_TABS.map((t) => ({
    key: t.key,
    name: t.name,
    count: tabCounts[t.key],
    danger: t.key === 'aftersale',
  })),
)

function statusMeta(status: number) {
  return ORDER_STATUS[status] ?? { text: '未知', tone: 'n' as const }
}

/** 待接单超时：支付后 24 小时未接单（社区履约口径） */
function isOverdue(row: OrderListItem): boolean {
  if (row.status !== 1 || !row.payTime) return false
  return Date.now() - new Date(row.payTime).getTime() > BIZ.ACCEPT_TIMEOUT_MS
}

/** 商品单元格缩略占位：列表接口暂无商品图，按商品名首字占位（不伪造图片） */
function goodsThumbChar(row: OrderListItem): string {
  return (row.goodsText || '').trim().charAt(0) || '货'
}

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const selected = ORDER_TABS.find((tab) => tab.key === query.status)
    const res = await orderApi.list({
      ...query,
      status: selected?.status ?? '',
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function onStatusChange(value: string | number): void {
  query.status = String(value || 'all')
  search()
}

function search(): void {
  query.pageNum = 1
  load()
  loadCounts()
}

/** 重置：清空关键词与时间范围，状态回到「全部」（设计稿工具栏重置按钮） */
function resetQuery(): void {
  query.keyword = ''
  query.timeRange = 'all'
  query.status = 'all'
  search()
}

function goFulfill(): void {
  router.push('/fulfill')
}

async function urge(row: OrderListItem): Promise<void> {
  if (urgingOrderNo.value) return
  urgingOrderNo.value = row.orderNo
  try {
    const res = await orderApi.urge(row.orderNo)
    ElMessage.success(`已催付（${res.urgeCount}/${res.max} 次，微信订阅消息 + 站内红点）`)
    load()
    loadCounts()
  } catch {
    /* ignore */
  } finally {
    urgingOrderNo.value = ''
  }
}

/* ---------------- 售后审核（设计稿 A38 弹窗态，共享组件） ---------------- */
const afterRef = ref<InstanceType<typeof AfterSaleDialog>>()

function openAfterSale(row: OrderListItem): void {
  afterRef.value?.open(row.orderNo)
}

function onAfterSaleSuccess(): void {
  load()
  loadCounts()
}

/* ---------------- 导出（服务端暂无导出接口：前端分页拉取生成 CSV） ---------------- */
const exporting = ref(false)
/** 前端导出上限：超出给出提示，避免一次拉爆接口 */
const EXPORT_MAX_ROWS = 1000

async function exportOrders(): Promise<void> {
  if (exporting.value) return
  exporting.value = true
  try {
    const selected = ORDER_TABS.find((tab) => tab.key === query.status)
    const rows: (string | number)[][] = []
    let expected = 0
    for (let pageNum = 1; pageNum <= Math.ceil(EXPORT_MAX_ROWS / BIZ.MAX_PAGE_SIZE); pageNum++) {
      const res = await orderApi.list({
        ...query,
        status: selected?.status ?? '',
        pageNum,
        // QA 严重项：服务端 paginate 上限 50，此前按 100 翻页会静默少导一半
        pageSize: BIZ.MAX_PAGE_SIZE,
      })
      expected = res.total
      res.list.forEach((r) =>
        rows.push([
          r.orderNo,
          r.buyerName,
          r.userId,
          r.goodsText,
          fen2yuan(r.payAmountFen),
          statusMeta(r.status).text,
          r.payTime ? formatDateTime(r.payTime) : '',
          formatDateTime(r.createTime),
          r.urgeCount,
        ]),
      )
      if (rows.length >= Math.min(expected, EXPORT_MAX_ROWS)) break
    }
    if (expected > rows.length) {
      ElMessage.warning(`共 ${expected} 条，仅导出前 ${rows.length} 条，请增加筛选条件缩小范围`)
    }
    downloadCsv(
      `订单列表_${timestampSuffix()}.csv`,
      ['订单号', '买家', '用户 ID', '商品', '实付（元）', '状态', '支付时间', '下单时间', '催付次数'],
      rows,
    )
    ElMessage.success(`已导出 ${rows.length} 条订单`)
  } catch {
    /* request 层已提示 */
  } finally {
    exporting.value = false
  }
}

onMounted(() => {
  runLoad(load)
  runLoad(loadCounts)
})
</script>

<template>
  <div class="page">
    <!-- 页头：标题 + 导出（设计稿 A35 page-head） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">订单管理</div>
        <div class="ph-sub">订单台账 · 查单、催付、售后审核、跳履约 / 详情</div>
      </div>
      <div class="ph-actions">
        <el-button :loading="exporting" @click="exportOrders">
          <el-icon class="btn-ic"><Download /></el-icon>导出
        </el-button>
      </div>
    </div>

    <!-- 筛选：状态胶囊 + 关键词 + 时间范围 + 查询/重置 -->
    <PanelCard class="filter-panel">
      <div class="filter-bar">
        <FilterTabs
          :model-value="query.status"
          :options="tabs"
          @update:model-value="onStatusChange"
        />
        <div class="spacer" />
        <el-input
          v-model="query.keyword"
          placeholder="订单号 / 买家昵称 / 手机后四位 / 用户 ID"
          clearable
          class="w-search"
          @keyup.enter="search"
          @clear="search"
        />
        <el-select v-model="query.timeRange" class="w-time" @change="search">
          <el-option v-for="r in TIME_OPTIONS" :key="r.key" :label="r.name" :value="r.key" />
        </el-select>
        <el-button type="primary" @click="search">查询</el-button>
        <el-button @click="resetQuery">重置</el-button>
      </div>
    </PanelCard>

    <!-- 订单表格 -->
    <PanelCard body-class="no-pad">
      <el-table v-loading="loading" :data="list" empty-text="暂无订单" style="width: 100%">
        <el-table-column label="订单号" min-width="170">
          <template #default="{ row }">
            <span class="oid">{{ row.orderNo }}</span>
            <StatusBadge v-if="isOverdue(row)" tone="r" text="超 24h" class="ml6" />
          </template>
        </el-table-column>
        <el-table-column label="买家" min-width="150">
          <template #default="{ row }">
            <div class="cell-strong">{{ row.buyerName }}</div>
            <div v-if="row.userId" class="cell-weak">
              <CopyText :value="row.userId" label="用户 ID">用户 ID {{ row.userId }}</CopyText>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="商品" min-width="240">
          <template #default="{ row }">
            <div class="goods-cell">
              <span class="thumb">{{ goodsThumbChar(row) }}</span>
              <span class="goods-text ellipsis">{{ row.goodsText }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="金额" min-width="110">
          <template #default="{ row }">
            <span class="price"><i class="cny">¥</i>{{ fen2yuan(row.payAmountFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="110">
          <template #default="{ row }">
            <StatusBadge :tone="statusMeta(row.status).tone" :text="statusMeta(row.status).text" />
          </template>
        </el-table-column>
        <el-table-column label="下单时间" min-width="130">
          <template #default="{ row }">
            <span class="text-muted">{{ formatShortTime(row.createTime) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="200" fixed="right">
          <template #default="{ row }">
            <!-- 操作按状态分流：待发货→去发货/查看履约，待付款→催付，售后→处理售后 -->
            <el-button v-if="row.status === 1" link type="primary" @click="goFulfill">
              {{ user.isMerchant ? '去发货' : '查看履约' }}
            </el-button>
            <el-button
              v-if="row.status === 0"
              v-perm="PERM.ORDER_URGE"
              link
              type="warning"
              :loading="urgingOrderNo === row.orderNo"
              @click="urge(row)"
            >
              催付{{ `（${row.urgeCount}/${BIZ.URGE_MAX_TIMES}）` }}
            </el-button>
            <el-button
              v-if="row.status === 5"
              v-perm="PERM.ORDER_AFTERSALE"
              link
              type="danger"
              @click="openAfterSale(row)"
            >
              处理售后
            </el-button>
            <el-button link @click="router.push(`/order/detail/${row.orderNo}`)">查看</el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="query.pageNum"
        :total="total"
        :page-size="query.pageSize"
        unit="条"
        @update:page-num="load"
      />
    </PanelCard>

    <!-- 售后审核弹窗（设计稿 A38） -->
    <AfterSaleDialog ref="afterRef" @success="onAfterSaleSuccess" />
  </div>
</template>

<style scoped lang="scss">
.btn-ic {
  margin-right: 4px;
}

/* ---------------- 筛选栏 ---------------- */
.filter-panel {
  :deep(.panel-bd) {
    padding: 12px 16px;
  }
}

.w-search {
  width: 280px;
}

.w-time {
  width: 130px;
}

/* ---------------- 表格单元 ---------------- */
.oid {
  font-family: Menlo, Consolas, monospace;
  font-size: var(--fs-xs);
  color: hsl(var(--foreground));
}

.ml6 {
  margin-left: 6px;
}

.cell-strong {
  font-size: var(--fs-sm);
  font-weight: 500;
  color: hsl(var(--foreground));
}

.cell-weak {
  margin-top: 2px;
  font-size: var(--fs-xs);
  color: hsl(var(--muted-foreground));
}

.goods-cell {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.thumb {
  width: 40px;
  height: 40px;
  flex: 0 0 40px;
  border-radius: var(--radius-md);
  background: hsl(var(--muted));
  color: hsl(var(--muted-foreground));
  font-size: var(--fs-md);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.goods-text {
  min-width: 0;
  font-size: var(--fs-sm);
}
</style>
