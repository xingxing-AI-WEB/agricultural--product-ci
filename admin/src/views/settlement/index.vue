<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { settlementApi, type DebtItem, type SettlementItem } from '@/api/settlement'
import { BIZ, DEBT_STATUS, PERM, SETTLEMENT_STATUS } from '@/config/constants'
import { fen2yuan, formatWan } from '@/utils/money'
import { formatDate, formatDateTime } from '@/utils/date'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import ExportButton from '@/components/ExportButton.vue'
import ImageUploader from '@/components/ImageUploader.vue'
import Pager from '@/components/Pager.vue'

const tab = ref('settlement')
const statusFilter = ref('all')
const loading = ref(false)

const list = ref<SettlementItem[]>([])
const debts = ref<DebtItem[]>([])
const settlePageNum = ref(1)
const settleTotal = ref(0)
const debtPageNum = ref(1)
const debtTotal = ref(0)

const detailVisible = ref(false)
const detail = ref<
  (SettlementItem & { items: { orderNo: string; date: string; incomeFen: number }[]; debts: DebtItem[] }) | null
>(null)
const detailLoading = ref(false)
const detailError = ref(false)
const detailSettlementNo = ref('')

async function loadDetail(settlementNo: string): Promise<void> {
  detailLoading.value = true
  detailError.value = false
  try {
    detail.value = await settlementApi.detail(settlementNo)
  } catch {
    // 请求层已弹错提示，这里兜住状态让弹窗显示「加载失败，点此重试」而不是永远停在加载中
    detailError.value = true
  } finally {
    detailLoading.value = false
  }
}

function openDetail(row: SettlementItem): void {
  detailVisible.value = true
  detail.value = null
  detailSettlementNo.value = row.settlementNo
  loadDetail(row.settlementNo)
}

const confirmVisible = ref(false)
const confirmSaving = ref(false)
const generating = ref(false)
const confirmForm = reactive({ settlementNo: '', status: 3, voucherUrl: '', remark: '' })

const tabs = [
  { key: 'settlement', name: '结算单' },
  { key: 'debt', name: '欠款挂账' },
]

const statusTabs = [
  { key: 'all', name: '全部' },
  { key: '0', name: '待确认' },
  { key: '1', name: '已确认' },
  { key: '2', name: '已打款' },
  { key: '3', name: '已结算' },
]

/**
 * 状态文案（问题6）：
 *
 * 查不到映射的历史状态**不再显示「未知 / 下线」这类让人误解的词** ——
 * 「下线」是商品/内容维度的词，出现在结算/欠款维度只会误导运营以为这笔账被取消了。
 * 统一显示「历史迁移」+ 悬停说明；服务端下发 `legacy: true` 时优先用它标记。
 */
function statusMeta(status: number, legacy?: boolean) {
  const hit = SETTLEMENT_STATUS[status]
  if (hit && !legacy) return hit
  return { text: '历史迁移', tone: 'n' as const }
}

function debtMeta(status: number, legacy?: boolean) {
  const hit = DEBT_STATUS[status]
  if (hit && !legacy) return hit
  return { text: '历史迁移', tone: 'n' as const }
}

/** 历史迁移数据的悬停说明 */
const LEGACY_TIP = '老系统迁移数据，仅供参考，不参与当前结算口径'

async function loadSettlements(): Promise<void> {
  loading.value = true
  try {
    const res = await settlementApi.list({
      status: statusFilter.value,
      pageNum: settlePageNum.value,
      pageSize: BIZ.PAGE_SIZE,
    })
    list.value = res.list
    settleTotal.value = res.total
  } finally {
    loading.value = false
  }
}

async function loadDebts(): Promise<void> {
  loading.value = true
  try {
    const res = await settlementApi.debtList({ pageNum: debtPageNum.value, pageSize: BIZ.PAGE_SIZE })
    debts.value = res.list
    debtTotal.value = res.total
  } catch {
    debts.value = []
  } finally {
    loading.value = false
  }
}

function load(): void {
  if (tab.value === 'settlement') loadSettlements()
  else loadDebts()
}

function openConfirm(row: SettlementItem): void {
  confirmForm.settlementNo = row.settlementNo
  confirmForm.status = 3
  confirmForm.voucherUrl = row.voucherUrl
  confirmForm.remark = ''
  confirmVisible.value = true
}

async function submitConfirm(): Promise<void> {
  confirmSaving.value = true
  try {
    await settlementApi.confirm({ ...confirmForm })
    ElMessage.success('已标记为已结算')
    confirmVisible.value = false
    load()
  } finally {
    confirmSaving.value = false
  }
}

async function generate(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '将按 T+1 生成结算单，并在生成时批量抵扣农户欠款（不在退款发生时即时扣减）。确认继续？',
      '生成结算单',
      { type: 'warning', confirmButtonText: '确认生成' },
    )
  } catch {
    return
  }
  generating.value = true
  try {
    const res = await settlementApi.generate()
    ElMessage.success(`已生成结算单，本次抵扣欠款 ¥${fen2yuan(res.deductedFen)}`)
    load()
  } finally {
    generating.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="page">
    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="tab" :options="tabs" @update:model-value="load" />
        <template v-if="tab === 'settlement'">
          <div class="spacer" />
          <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="loadSettlements" />
          <ExportButton v-perm="PERM.SETTLEMENT_EXPORT" label="导出结算单" :handler="settlementApi.exportList" />
          <el-button v-perm="PERM.SETTLEMENT_CONFIRM" type="primary" :loading="generating" @click="generate">生成结算单</el-button>
        </template>
      </div>

      <!-- 结算单 -->
      <template v-if="tab === 'settlement'">
        <el-table v-loading="loading" :data="list" empty-text="暂无结算数据" style="width: 100%">
          <el-table-column label="结算单号" min-width="170" prop="settlementNo" />
          <el-table-column label="农户" min-width="160" prop="farmerName" show-overflow-tooltip />
          <el-table-column label="结算周期" min-width="200">
            <template #default="{ row }">{{ formatDate(row.periodStart) }} ~ {{ formatDate(row.periodEnd) }}</template>
          </el-table-column>
          <el-table-column label="订单数" min-width="90" prop="orderCount" />
          <el-table-column label="应结" min-width="110">
            <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.incomeFen) }}</span></template>
          </el-table-column>
          <el-table-column label="抵扣欠款" min-width="110">
            <template #default="{ row }">
              <span :class="row.deductDebtFen ? 'down' : 'text-dim'">
                {{ row.deductDebtFen ? `-¥${fen2yuan(row.deductDebtFen)}` : '—' }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="实结" min-width="110">
            <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.actualFen) }}</span></template>
          </el-table-column>
          <el-table-column label="状态" min-width="100">
            <template #default="{ row }">
              <el-tooltip v-if="row.legacy || !SETTLEMENT_STATUS[row.status]" :content="LEGACY_TIP" placement="top">
                <StatusBadge :tone="statusMeta(row.status, row.legacy).tone" :text="statusMeta(row.status, row.legacy).text" />
              </el-tooltip>
              <StatusBadge v-else :tone="statusMeta(row.status).tone" :text="statusMeta(row.status).text" />
            </template>
          </el-table-column>
          <el-table-column label="操作" min-width="160" fixed="right">
            <template #default="{ row }">
              <el-button link type="primary" @click="openDetail(row)">明细</el-button>
              <el-button
                v-if="row.status < 3"
                v-perm="PERM.SETTLEMENT_CONFIRM"
                link
                type="success"
                @click="openConfirm(row)"
              >
                标记已结算
              </el-button>
            </template>
          </el-table-column>
        </el-table>

        <Pager
          v-model:page-num="settlePageNum"
          :total="settleTotal"
          :page-size="BIZ.PAGE_SIZE"
          unit="张结算单"
          @update:page-num="loadSettlements"
        />
      </template>

      <!-- 欠款挂账 -->
      <template v-else>
        <el-table v-loading="loading" :data="debts" empty-text="暂无欠款挂账" style="width: 100%">
          <el-table-column label="农户" min-width="160" prop="farmerName" show-overflow-tooltip />
          <el-table-column label="来源订单" min-width="160" prop="orderNo" />
          <el-table-column label="退款单号" min-width="150" prop="refundNo" />
          <el-table-column label="欠款金额" min-width="120">
            <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.amountFen) }}</span></template>
          </el-table-column>
          <el-table-column label="状态" min-width="110">
            <template #default="{ row }">
              <el-tooltip v-if="row.legacy || !DEBT_STATUS[row.status]" :content="LEGACY_TIP" placement="top">
                <StatusBadge :tone="debtMeta(row.status, row.legacy).tone" :text="debtMeta(row.status, row.legacy).text" />
              </el-tooltip>
              <StatusBadge v-else :tone="debtMeta(row.status).tone" :text="debtMeta(row.status).text" />
            </template>
          </el-table-column>
          <el-table-column label="抵扣结算单" min-width="170">
            <template #default="{ row }">{{ row.deductSettlementNo || '—' }}</template>
          </el-table-column>
          <el-table-column label="生成时间" min-width="150">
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
        <div class="debt-tip">
          欠款抵扣仅在结算单生成时批量计算，不在退款发生时即时扣减（防并发重复扣减）。
        </div>
      </template>
    </PanelCard>

    <!-- 结算明细 -->
    <el-dialog v-model="detailVisible" title="结算单明细" width="640px">
      <template v-if="detail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="结算单号">{{ detail.settlementNo }}</el-descriptions-item>
          <el-descriptions-item label="农户">{{ detail.farmerName }}</el-descriptions-item>
          <el-descriptions-item label="应结金额">
            <span class="price"><i>¥</i>{{ fen2yuan(detail.incomeFen) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="抵扣欠款">
            <span class="down">-¥{{ fen2yuan(detail.deductDebtFen) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="实结金额">
            <span class="price"><i>¥</i>{{ fen2yuan(detail.actualFen) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="状态">
            <StatusBadge :tone="statusMeta(detail.status).tone" :text="statusMeta(detail.status).text" />
          </el-descriptions-item>
        </el-descriptions>

        <div class="sec-title">订单明细</div>
        <el-table :data="detail.items" size="small" border empty-text="暂无明细">
          <el-table-column label="订单号" min-width="160" prop="orderNo" />
          <el-table-column label="日期" width="110" prop="date" />
          <el-table-column label="农户收益" width="120">
            <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.incomeFen) }}</span></template>
          </el-table-column>
        </el-table>

        <template v-if="detail.debts.length">
          <div class="sec-title">抵扣欠款</div>
          <el-table :data="detail.debts" size="small" border>
            <el-table-column label="退款单号" min-width="150" prop="refundNo" />
            <el-table-column label="金额" width="120">
              <template #default="{ row }"><span class="down">-¥{{ fen2yuan(row.amountFen) }}</span></template>
            </el-table-column>
          </el-table>
        </template>
      </template>
      <!-- 两态兜底：请求中 loading；失败可点重试（不再永远停在「加载中」） -->
      <div v-else v-loading="detailLoading" class="detail-state">
        <el-empty v-if="detailError" description="加载失败，点此重试">
          <el-button type="primary" size="small" @click="loadDetail(detailSettlementNo)">重试</el-button>
        </el-empty>
      </div>
    </el-dialog>

    <!-- 标记已结算 -->
    <el-dialog v-model="confirmVisible" title="标记已结算" width="480px">
      <el-form label-width="100px">
        <el-form-item label="结算单号">{{ confirmForm.settlementNo }}</el-form-item>
        <el-form-item label="打款凭证">
          <ImageUploader v-model="confirmForm.voucherUrl" :width="180" :height="110" hint="上传人工打款回执" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="confirmForm.remark" type="textarea" :rows="2" placeholder="如：已按协议月结打款" />
        </el-form-item>
      </el-form>
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="二清合规前置"
        description="资金先进平台商户号再人工转出的合法性需法务在 M2 前确认（主文档 Q17），未闭环前不建议上线结算功能。"
      />
      <template #footer>
        <el-button @click="confirmVisible = false">取消</el-button>
        <el-button type="primary" :loading="confirmSaving" @click="submitConfirm">确认</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.detail-state {
  min-height: 120px;
}

.debt-tip {
  padding: 12px 16px;
  font-size: 12px;
  color: var(--ink-2);
  border-top: 1px solid var(--line);
}

.sec-title {
  margin: 16px 0 10px;
  font-weight: 500;
}

.text-dim {
  color: var(--ink-3);
}
</style>
