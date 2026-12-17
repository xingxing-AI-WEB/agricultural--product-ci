<script setup lang="ts">
/**
 * 到账记录（商家视角，只读 · 对应设计稿「到账记录」）
 *
 * 打款由平台操作：店铺按 settlementEngine 一单一行记账（status 0 待打款），
 * 农户按结算周期打款。商家在这里关心三件事：待打款多少、已结多少、每笔扣了什么费。
 * 数据来源后端已归一成同一行结构，前端不用区分身份。
 *
 * 视觉对齐：页头标题行 + 筛选栏 + 汇总 KPI + 表格 + 分页，
 * 金额走 .price，状态走 StatusBadge。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { merchantApi, type MerchantSettlement, type MerchantSettlementPage } from '@/api/merchant'
import { BIZ } from '@/config/constants'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'
import KpiCard from '@/components/KpiCard.vue'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import Pager from '@/components/Pager.vue'

const loading = ref(false)
const loadError = ref('')
const data = ref<MerchantSettlementPage | null>(null)
/** 后端返回的全量台账（分页拉齐后再做前端筛选/分页，避免「筛选只作用在当前页」） */
const allRows = ref<MerchantSettlement[]>([])
const pageNum = ref(1)

const query = reactive({ status: 'all', keyword: '' })

const summary = computed(() => data.value?.summary ?? { pendingCount: 0, pendingFen: 0, paidCount: 0, paidFen: 0 })

const filtered = computed(() => {
  const kw = query.keyword.trim().toLowerCase()
  return allRows.value.filter((r) => {
    if (query.status === 'pending' && r.paid) return false
    if (query.status === 'paid' && !r.paid) return false
    if (!kw) return true
    return `${r.settlementNo} ${r.orderNo || ''} ${r.remark || ''}`.toLowerCase().includes(kw)
  })
})

const total = computed(() => filtered.value.length)
const pageRows = computed(() => filtered.value.slice((pageNum.value - 1) * BIZ.PAGE_SIZE, pageNum.value * BIZ.PAGE_SIZE))
const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  loadError.value = ''
  try {
    /*
     * 逐页拉齐台账：本接口自带 pageSize 上限 100（admin/merchant.js:389 min(100,…)），
     * 与全局 rules.paginate 的 50 不同，所以这里显式用 100 而不是 BIZ.MAX_PAGE_SIZE。
     * 任一页失败都保留旧数据并给出原因，不让商家看到「筛选后空空如也」。
     */
    const MERCHANT_SETTLE_PAGE_SIZE = 100
    const rows: MerchantSettlement[] = []
    let current = 1
    let first: MerchantSettlementPage | null = null
    for (;;) {
      const res = await merchantApi.settlements(
        { pageNum: current, pageSize: MERCHANT_SETTLE_PAGE_SIZE },
        true,
      )
      if (!loadGuard.isLatest(my)) return
      if (!first) first = res
      rows.push(...res.list)
      // 防御：服务端返回空页时立刻停，避免 hasMore 异常导致死循环
      if (!res.list.length || !res.hasMore || current >= 100) break
      current += 1
    }
    data.value = first
    allRows.value = rows
    if (pageNum.value > Math.max(1, Math.ceil(rows.length / BIZ.PAGE_SIZE))) pageNum.value = 1
  } catch (e) {
    if (loadGuard.isLatest(my)) loadError.value = (e as Error)?.message || '结算数据加载失败'
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function search(): void {
  pageNum.value = 1
}

function resetQuery(): void {
  query.status = 'all'
  query.keyword = ''
  pageNum.value = 1
}

function statusTone(row: MerchantSettlement): 'g' | 'o' | 'n' | 'r' {
  if (row.statusText === '已回冲') return 'r'
  return row.paid ? 'g' : 'o'
}

onMounted(() => runLoad(load, 'load'))
</script>

<template>
  <div v-loading="loading" class="page">
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">到账记录</div>
        <div class="ph-sub">每笔货款按「一单一店」记账，打款由平台统一处理</div>
      </div>
    </div>

    <el-alert
      v-if="loadError"
      type="warning"
      :closable="false"
      show-icon
      title="结算数据暂时取不到"
      :description="loadError"
    />

    <template v-if="!loadError">
      <PanelCard class="filter-panel">
        <div class="filter-bar">
          <el-select v-model="query.status" class="w-status" @change="search">
            <el-option label="全部状态" value="all" />
            <el-option label="待打款" value="pending" />
            <el-option label="已到账" value="paid" />
          </el-select>
          <el-input
            v-model="query.keyword"
            class="w-search"
            placeholder="结算编号 / 订单号 / 备注"
            clearable
            @keyup.enter="search"
            @clear="search"
          >
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <el-button type="primary" @click="search">查询</el-button>
          <el-button @click="resetQuery">重置</el-button>
        </div>
      </PanelCard>

      <div class="kpi-grid">
        <KpiCard
          label="待收货款"
          :value="formatAmountCompact(summary.pendingFen)"
          icon="Wallet"
          icon-bg="#B45309"
          :delta-text="`${summary.pendingCount} 笔待打款`"
          delta-danger
        />
        <KpiCard
          label="累计已到账"
          :value="formatAmountCompact(summary.paidFen)"
          icon="Money"
          icon-bg="#2E6B4A"
          :delta-text="`${summary.paidCount} 笔已到账`"
        />
      </div>

      <PanelCard body-class="no-pad">
        <el-table :data="pageRows" empty-text="还没有结算记录，卖出商品并过结算周期后这里会出账" style="width: 100%">
          <el-table-column label="结算编号" min-width="160" prop="settlementNo" />
          <el-table-column label="订单号" min-width="160" prop="orderNo" />
          <el-table-column label="结算时间" min-width="130" prop="periodText" />
          <el-table-column label="订单数" width="80" prop="orderCount" />
          <el-table-column label="卖货金额" min-width="120">
            <template #default="{ row }">
              <span class="price"><i class="cny">¥</i>{{ fen2yuan(row.gmvFen) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="平台服务费" min-width="120">
            <template #default="{ row }">
              <span v-if="row.feeFen > 0" class="price"><i class="cny">¥</i>-{{ fen2yuan(row.feeFen) }}</span>
              <span v-else class="text-muted">¥0.00</span>
            </template>
          </el-table-column>
          <el-table-column label="本单到账" min-width="120">
            <template #default="{ row }">
              <span class="price"><i class="cny">¥</i>{{ fen2yuan(row.amountFen) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="状态" min-width="110">
            <template #default="{ row }">
              <StatusBadge :tone="statusTone(row)" :text="row.statusText" />
            </template>
          </el-table-column>
          <el-table-column label="备注" min-width="160" prop="remark" show-overflow-tooltip />
        </el-table>
        <Pager
          v-model:page-num="pageNum"
          :total="total"
          :page-size="BIZ.PAGE_SIZE"
          unit="张结算单"
        />
      </PanelCard>
    </template>
  </div>
</template>

<style scoped lang="scss">
.filter-panel {
  :deep(.panel-bd) {
    padding: 12px 16px;
  }
}

.w-status {
  width: 150px;
}

.w-search {
  width: 260px;
}

/* KPI 只放两张，不强行凑满四列 */
.kpi-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

@media (max-width: 900px) {
  .kpi-grid {
    grid-template-columns: 1fr;
  }
}
</style>
