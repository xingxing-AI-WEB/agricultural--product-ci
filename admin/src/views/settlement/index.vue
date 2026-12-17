<script setup lang="ts">
/**
 * 结算管理
 *
 * merchantSettlements 是唯一新主账；旧农户 settlements 只读。
 * 状态严格按“确认应付 → 登记打款 → 结清”推进，打款必须留凭证。
 */
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  settlementApi,
  type DebtItem,
  type LegacySettlementItem,
  type SettlementItem,
  type SettlementSummary,
} from '@/api/settlement'
import { BIZ, DEBT_STATUS, PERM } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import { formatDate, formatDateTime } from '@/utils/date'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import ExportButton from '@/components/ExportButton.vue'
import Pager from '@/components/Pager.vue'
import SettlementList from '@/components/settlement/SettlementList.vue'
import SettlementDetailDialog from '@/components/settlement/SettlementDetailDialog.vue'
import SettlementActionDialog from '@/components/settlement/SettlementActionDialog.vue'
import { clearLoadError, runLoad, setLoadError } from '@/utils/pageLoad'

type LegacyDetail = LegacySettlementItem & {
  items: { orderNo: string; date: string; incomeFen: number }[]
}

const tab = ref('settlement')
const statusFilter = ref('all')
const loading = ref(false)

const list = ref<SettlementItem[]>([])
const summary = ref<SettlementSummary | null>(null)
const legacyList = ref<LegacySettlementItem[]>([])
const debts = ref<DebtItem[]>([])
/** 欠款列表单独标记失败原因：避免接口挂了却显示「暂无欠款挂账」 */
const debtError = ref('')

const settlePageNum = ref(1)
const settleTotal = ref(0)
const debtPageNum = ref(1)
const debtTotal = ref(0)
const legacyPageNum = ref(1)
const legacyTotal = ref(0)

const detailSettlementNo = ref('')
const detailVisible = ref(false)
const legacyDetailVisible = ref(false)
const legacyDetail = ref<LegacyDetail | null>(null)

const actionVisible = ref(false)
const reconciling = ref(false)
const actionRow = ref<SettlementItem | null>(null)

const tabs = [
  { key: 'settlement', name: '商家结算' },
  { key: 'debt', name: '欠款挂账' },
  { key: 'legacy', name: '历史农户结算' },
]

const statusTabs = [
  { key: 'all', name: '全部' },
  { key: '0', name: '待确认' },
  { key: '1', name: '已确认' },
  { key: '2', name: '已打款' },
  { key: '3', name: '已结清' },
  { key: '4', name: '已回冲' },
]

/**
 * 欠款状态文案（问题6，取自 d-wip）：
 *
 * 查不到映射的历史状态不再显示「未知 / 下线」这类会误导运营的词 ——
 * 「下线」是商品/内容维度的词，出现在结算/欠款维度会让人以为这笔账被取消了。
 * 统一回落「历史迁移」，并在状态上给悬停说明。
 */
function debtMeta(status: number) {
  const hit = DEBT_STATUS[status]
  if (hit) return hit
  return { text: '历史迁移', tone: 'n' as const }
}

/** 历史迁移数据的悬停说明 */
const LEGACY_TIP = '老系统迁移数据，仅供参考，不参与当前结算口径'

async function loadMain(): Promise<void> {
  loading.value = true
  try {
    const res = await settlementApi.list({
      status: statusFilter.value,
      pageNum: settlePageNum.value,
      pageSize: BIZ.PAGE_SIZE,
    })
    list.value = res.list
    settleTotal.value = res.total
    summary.value = res.summary
  } finally {
    loading.value = false
  }
}

async function loadDebts(): Promise<void> {
  loading.value = true
  debtError.value = ''
  try {
    const res = await settlementApi.debtList({ pageNum: debtPageNum.value, pageSize: BIZ.PAGE_SIZE })
    debts.value = res.list
    debtTotal.value = res.total
  } catch (e) {
    // 失败时保留「失败」语义：清空列表同时在表格空态和页面横幅上说明原因，
    // 不能让它看起来像“本来就没有欠款”。
    debts.value = []
    debtTotal.value = 0
    debtError.value = (e as Error)?.message || '欠款数据加载失败'
    setLoadError(e, 'loadCurrent')
  } finally {
    loading.value = false
  }
}

async function loadLegacy(): Promise<void> {
  loading.value = true
  try {
    const res = await settlementApi.legacyList({
      status: statusFilter.value,
      pageNum: legacyPageNum.value,
      pageSize: BIZ.PAGE_SIZE,
    })
    legacyList.value = res.list
    legacyTotal.value = res.total
  } finally {
    loading.value = false
  }
}

function loadCurrent(): Promise<void> {
  // 切 tab / 翻页会直接调用 loadCurrent，先清掉上一次的错误，重试成功后才不会残留横幅
  clearLoadError('loadCurrent')
  if (tab.value === 'debt') return loadDebts()
  if (tab.value === 'legacy') return loadLegacy()
  return loadMain()
}

function exportCurrent() {
  // QA 阻塞项：此前导出不带任何筛选，运营按「已打款」筛选后导出的仍是全量。
  // 后端 exportPayload 已支持 status/shopId/keyword，这里把当前筛选带上
  //（页面只有状态筛选；keyword/shopId 前端暂未提供，传 undefined 由 axios 丢弃）
  const params: Record<string, unknown> = {
    status: statusFilter.value === 'all' ? undefined : statusFilter.value,
  }
  return tab.value === 'legacy' ? settlementApi.legacyExport(params) : settlementApi.exportList(params)
}

async function reconcilePayments(): Promise<void> {
  reconciling.value = true
  try {
    const result = await settlementApi.reconcilePayments()
    if (result.balanced) {
      ElMessage.success(`对账通过：支付 ${result.paymentCount} 笔、退款 ${result.refundCount} 笔、结算 ${result.merchantSettlementCount} 笔`)
      return
    }
    const lines = result.issues.slice(0, 8).map(
      (x) => `[${x.severity}] ${x.orderNo || '全局'}：${x.message}`,
    )
    await ElMessageBox.alert(
      `发现 ${result.issueCount} 项差异（阻断 ${result.criticalCount} / 高危 ${result.highCount}）\n${lines.join('\n')}`,
      '支付对账异常',
      { type: 'error', confirmButtonText: '知道了' },
    )
  } finally {
    reconciling.value = false
  }
}

function openAction(row: SettlementItem): void {
  if (!row.nextStatus) return
  actionRow.value = row
  actionVisible.value = true
}

function openDetail(row: SettlementItem): void {
  detailSettlementNo.value = row.settlementNo
  detailVisible.value = true
}

async function openLegacyDetail(row: LegacySettlementItem): Promise<void> {
  legacyDetailVisible.value = true
  legacyDetail.value = null
  try {
    legacyDetail.value = await settlementApi.legacyDetail(row.settlementNo)
  } catch {
    legacyDetail.value = null
  }
}

function onStatusChange(): void {
  settlePageNum.value = 1
  legacyPageNum.value = 1
  loadCurrent()
}

onMounted(() => runLoad(loadCurrent))
</script>

<template>
  <div class="page">
    <!-- 页面标题独立成行（设计稿 A10） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">结算管理</div>
        <div class="ph-sub">商家结算单「确认应付 → 登记打款 → 结清」逐步留痕；欠款在确认应付时抵扣，一笔欠款只抵扣一次</div>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="tab" :options="tabs" @update:model-value="loadCurrent" />
        <template v-if="tab !== 'debt'">
          <div class="spacer" />
          <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="onStatusChange" />
          <el-button v-perm="PERM.SETTLEMENT_VIEW" :loading="reconciling" @click="reconcilePayments">
            支付对账
          </el-button>
          <ExportButton v-perm="PERM.SETTLEMENT_EXPORT" label="导出" :handler="exportCurrent" />
        </template>
      </div>

      <template v-if="tab === 'settlement'">
        <SettlementList
          v-model:page-num="settlePageNum"
          :list="list"
          :summary="summary"
          :loading="loading"
          :total="settleTotal"
          @detail="openDetail"
          @action="openAction"
          @update:page-num="loadMain"
        />
      </template>

      <template v-else-if="tab === 'legacy'">
        <el-alert
          type="info"
          :closable="false"
          show-icon
          title="历史农户结算只读"
          description="旧 settlements 仅保留查询和导出，不再参与确认、打款或欠款抵扣。新账请看「商家结算」。"
        />
        <el-table v-loading="loading" :data="legacyList" empty-text="暂无历史结算单" style="width: 100%">
          <el-table-column label="结算单号" min-width="170" prop="settlementNo" />
          <el-table-column label="农户" min-width="150" prop="farmerName" show-overflow-tooltip />
          <el-table-column label="结算周期" min-width="200">
            <template #default="{ row }">{{ formatDate(row.periodStart) }} ~ {{ formatDate(row.periodEnd) }}</template>
          </el-table-column>
          <el-table-column label="订单数" width="85" prop="orderCount" />
          <el-table-column label="应结" min-width="105">
            <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.incomeFen) }}</span></template>
          </el-table-column>
          <el-table-column label="实结" min-width="105">
            <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.actualFen) }}</span></template>
          </el-table-column>
          <el-table-column label="状态" width="100">
            <!-- QA 修复：状态文案改读服务端 statusText（与导出 CSV 同源），不再前端硬编码第四套 -->
            <template #default="{ row }">{{ row.statusText || '—' }}</template>
          </el-table-column>
          <el-table-column label="操作" width="90" fixed="right">
            <template #default="{ row }">
              <el-button link type="primary" @click="openLegacyDetail(row)">明细</el-button>
            </template>
          </el-table-column>
        </el-table>
        <Pager
          v-model:page-num="legacyPageNum"
          :total="legacyTotal"
          :page-size="BIZ.PAGE_SIZE"
          unit="张历史单"
          @update:page-num="loadLegacy"
        />
      </template>

      <template v-else>
        <el-table
          v-loading="loading"
          :data="debts"
          :empty-text="debtError ? `欠款数据加载失败：${debtError}` : '暂无欠款挂账'"
          style="width: 100%"
        >
          <el-table-column label="农户" min-width="150" prop="farmerName" show-overflow-tooltip />
          <el-table-column label="来源订单" min-width="165" prop="orderNo" />
          <el-table-column label="退款单号" min-width="165" prop="refundNo" />
          <el-table-column label="欠款金额" min-width="115">
            <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.amountFen) }}</span></template>
          </el-table-column>
          <el-table-column label="状态" width="105">
            <template #default="{ row }">
              <!-- 问题6（d-wip）：查不到映射的状态统一按「历史迁移」显示，并给悬停说明 -->
              <el-tooltip :disabled="!!DEBT_STATUS[row.status]" :content="LEGACY_TIP" placement="top">
                <StatusBadge :tone="debtMeta(row.status).tone" :text="debtMeta(row.status).text" />
              </el-tooltip>
            </template>
          </el-table-column>
          <el-table-column label="抵扣结算单" min-width="180">
            <template #default="{ row }">{{ row.deductSettlementNo || '—' }}</template>
          </el-table-column>
          <el-table-column label="生成时间" min-width="155">
            <template #default="{ row }">{{ formatDateTime(row.createTime) }}</template>
          </el-table-column>
        </el-table>
        <Pager
          v-model:page-num="debtPageNum"
          :total="debtTotal"
          :page-size="BIZ.PAGE_SIZE"
          unit="笔欠款"
          @update:page-num="loadDebts"
        />
        <div class="foot-tip">欠款在商家结算单“确认应付”时抵扣；一笔欠款只抵扣一次。</div>
      </template>
    </PanelCard>

    <SettlementDetailDialog v-model="detailVisible" :settlement-no="detailSettlementNo" />

    <el-dialog v-model="legacyDetailVisible" title="历史农户结算明细（只读）" width="620px">
      <template v-if="legacyDetail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="结算单号">{{ legacyDetail.settlementNo }}</el-descriptions-item>
          <el-descriptions-item label="农户">{{ legacyDetail.farmerName }}</el-descriptions-item>
          <el-descriptions-item label="应结"><span class="price"><i class="cny">¥</i>{{ fen2yuan(legacyDetail.incomeFen) }}</span></el-descriptions-item>
          <el-descriptions-item label="实结"><span class="price"><i class="cny">¥</i>{{ fen2yuan(legacyDetail.actualFen) }}</span></el-descriptions-item>
        </el-descriptions>
        <div class="sec-title">订单明细</div>
        <el-table :data="legacyDetail.items" size="small" border empty-text="暂无明细">
          <el-table-column label="订单号" min-width="160" prop="orderNo" />
          <el-table-column label="日期" width="110" prop="date" />
          <el-table-column label="农户收益" width="120">
            <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.incomeFen) }}</span></template>
          </el-table-column>
        </el-table>
      </template>
    </el-dialog>

    <SettlementActionDialog v-model="actionVisible" :row="actionRow" @success="loadCurrent" />
  </div>
</template>

<style scoped lang="scss">
.foot-tip {
  padding: 12px 16px;
  font-size: 12px;
  color: var(--ink-2);
  border-top: 1px solid var(--line);
}

.sec-title {
  margin: 16px 0 10px;
  font-weight: 500;
}

</style>
