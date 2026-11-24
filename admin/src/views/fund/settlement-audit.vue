<script setup lang="ts">
/**
 * O-07 结算对账（改动文档 3.6）：分账快照 + 商家结算台账，全部只读。
 *
 * 快照是「排障主入口」：详情把命中链渲染成可视化路径（L1 全局 → L2 品类 → L3 单品），
 * 每层标注贡献字段，运营看不懂金额时一眼定位是哪层配置导致的。
 * 商家台账 status 恒为 0（pending，只记账不打款），不做「标记已结算」按钮；
 * settlementNo 以 MSR 开头 = 冲正行（金额为负），要区分标记。
 */
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { settlementAuditApi, type MerchantSettlementItem, type SnapshotItem } from '@/api/settlementAudit'
import { PERM, SETTLE_LEVEL, SNAPSHOT_STATUS } from '@/config/constants'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const tab = ref('snapshots')
const tabs = [
  { key: 'snapshots', name: '分账快照' },
  { key: 'merchant', name: '商家结算台账' },
]

const loading = ref(false)
const snapStatus = ref('all')
const snapList = ref<SnapshotItem[]>([])
const msList = ref<MerchantSettlementItem[]>([])
const msKeyword = ref('')
const totalActualFen = ref(0)
const snapPageNum = ref(1)
const snapTotal = ref(0)
const msPageNum = ref(1)
const msTotal = ref(0)

const snapTabs = [
  { key: 'all', name: '全部' },
  { key: '0', name: '未配置挂起' },
  { key: '1', name: '已配置' },
  { key: '2', name: '已分账' },
  { key: '3', name: '已回冲' },
]

function statusMeta(status: number) {
  return SNAPSHOT_STATUS[status] ?? { text: '未知', tone: 'n' as const }
}

/** 商家结算台账状态：0 待结算（pending 只记账不打款）/ 1 已打款 / 其他未知 */
function msStatusText(status: number): string {
  if (status === 0) return '待结算'
  if (status === 1) return '已打款'
  return '未知'
}

/** 挂起/差额行整行标黄：差额是资金风险，必须比普通挂起更醒目 */
function holdRowClass({ row }: { row: SnapshotItem }): string {
  if (
    (row.status !== 3 && row.ownershipMismatch) ||
    row.balanceDiffFen !== 0 ||
    row.amountMismatchFen !== 0
  ) {
    return 'hold-row risk-row'
  }
  return row.status === 0 ? 'hold-row' : ''
}

/** 当前页需要人工核查的行（三科目差额 / 行合计差额 / 非挂起态却带 holdReason） */
const riskRows = computed(() =>
  snapList.value.filter(
    (r) =>
      (r.status !== 3 && r.ownershipMismatch) ||
      r.balanceDiffFen !== 0 ||
      r.amountMismatchFen !== 0 ||
      !!(r.holdReason && r.status !== 0),
  ),
)

/* 两个 tab 共用一个守卫：`load()` 只会有一条活跃请求，
 * 切 tab 时旧请求作废、新请求接管 loading，避免旧结果关掉新请求的遮罩 */
const loadGuard = createLoadGuard()

async function loadSnapshots(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await settlementAuditApi.snapshots({
      status: snapStatus.value,
      pageNum: snapPageNum.value,
      pageSize: 20,
    })
    if (!loadGuard.isLatest(my)) return
    snapList.value = res.list
    snapTotal.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

async function loadMerchant(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await settlementAuditApi.merchantSettlements({
      keyword: msKeyword.value.trim(),
      pageNum: msPageNum.value,
      pageSize: 20,
    })
    if (!loadGuard.isLatest(my)) return
    msList.value = res.list
    msTotal.value = res.total
    totalActualFen.value = res.totalActualFen ?? 0
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function load(): Promise<void> {
  // 聚合器必须返回 Promise，否则子加载的异常会变成未捕获的 rejection
  return tab.value === 'snapshots' ? loadSnapshots() : loadMerchant()
}

/* ---------------- 快照详情（排障主入口） ---------------- */

const detail = ref<SnapshotItem | null>(null)
const detailVisible = ref(false)

async function openDetail(row: SnapshotItem): Promise<void> {
  try {
    detail.value = await settlementAuditApi.snapshotDetail(row.orderNo)
    detailVisible.value = true
  } catch {
    // 40067 = 历史老订单没有快照，属正常状态，给空态文案而不是报错
    ElMessage.info('该订单暂无结算快照（历史老订单正常现象）')
  }
}

async function onRecalcSnapshot(row: SnapshotItem): Promise<void> {
  const result = await ElMessageBox.prompt(
    `仅补齐订单 ${row.orderNo} 的挂起快照，不修改已收金额。请填写补算原因：`,
    '重算结算快照',
    {
      confirmButtonText: '确认重算',
      cancelButtonText: '取消',
      inputValidator: (value) => String(value || '').trim().length >= 4 || '请填写至少 4 个字的补算原因',
    },
  )
  await settlementAuditApi.recalcSnapshot(row.orderNo, String(result.value).trim())
  ElMessage.success('结算快照已重算并写入操作日志')
  await loadSnapshots()
  if (detail.value?.orderNo === row.orderNo) detail.value = await settlementAuditApi.snapshotDetail(row.orderNo)
}

const detailStatus = computed(() => (detail.value ? statusMeta(detail.value.status) : null))

function chainText(node: { level: number; scopeId: string }): string {
  return `${SETTLE_LEVEL[node.level] ?? 'L' + node.level}${node.level === 1 ? '' : ' · ' + node.scopeId}`
}

function money(fen: number | null): string {
  return fen === null ? '未配置' : `¥${fen2yuan(fen)}`
}

function noReferrerOwnerText(value: string | null): string {
  return (value ? ({ platform: '归平台', supplier: '归供货方', charity: '归公益池' } as Record<string, string>)[value] : '')
    || '未配置（挂起）'
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="tab" :options="tabs" @update:model-value="load" />
        <div class="spacer" />
        <template v-if="tab === 'snapshots'">
          <FilterTabs v-model="snapStatus" :options="snapTabs" @update:model-value="loadSnapshots" />
        </template>
        <template v-else>
          <el-input
            v-model="msKeyword"
            placeholder="结算单号 / 备注"
            clearable
            style="width: 180px"
            @keyup.enter="loadMerchant"
            @clear="loadMerchant"
          />
          <el-button type="primary" @click="loadMerchant">查询</el-button>
        </template>
      </div>

      <!-- 分账快照 -->
      <el-alert
        v-if="tab === 'snapshots' && riskRows.length"
        class="risk-alert"
        type="error"
        :closable="false"
        show-icon
        :title="`【高优告警】发现 ${riskRows.length} 笔结算风险快照（金额差额或商品归属异常），已整行标红，请立即人工核查`"
        description="正常口径：实付（不含运费） = 供货方 + 平台 + 爱心推广员净额；新订单不再产生自购折扣，历史异常快照已禁止自动分账。"
      />
      <el-table
        v-if="tab === 'snapshots'"
        v-loading="loading"
        :data="snapList"
        empty-text="暂无快照"
        style="width: 100%"
        :row-class-name="holdRowClass"
      >
        <el-table-column label="订单号" min-width="160" prop="orderNo" />
        <el-table-column label="实付（不含运费）" min-width="120">
          <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.amountFen) }}</span></template>
        </el-table-column>
        <el-table-column label="供货方" min-width="100">
          <template #default="{ row }">{{ money(row.supplierFen) }}</template>
        </el-table-column>
        <el-table-column label="平台" min-width="90">
          <template #default="{ row }">{{ money(row.platformFen) }}</template>
        </el-table-column>
        <el-table-column label="爱心推广员净额" min-width="150">
          <template #default="{ row }">{{ money(row.promoterFen) }}</template>
        </el-table-column>
        <el-table-column label="佣金池" min-width="90">
          <template #default="{ row }">{{ money(row.poolFen) }}</template>
        </el-table-column>
        <el-table-column label="历史自购抵扣" min-width="110">
          <template #default="{ row }">
            <span v-if="row.subsidyFen > 0" class="warn-text">¥{{ fen2yuan(row.subsidyFen) }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="爱心值抵扣" min-width="100">
          <template #default="{ row }">
            <span v-if="row.loveSubsidyFen > 0" class="warn-text">¥{{ fen2yuan(row.loveSubsidyFen) }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="三科目差额" min-width="100">
          <template #default="{ row }">
            <span v-if="row.balanceDiffFen !== 0" class="danger-text">对账异常</span>
            <span v-else class="text-dim">0</span>
          </template>
        </el-table-column>
        <el-table-column label="尾差调整" min-width="90">
          <template #default="{ row }">
            <span v-if="row.roundingFen" class="warn-text">{{ row.roundingFen }} 分</span>
            <span v-else class="text-dim">0</span>
          </template>
        </el-table-column>
        <el-table-column label="行合计差额" min-width="100">
          <template #default="{ row }">
            <span v-if="row.amountMismatchFen !== 0" class="danger-text">对账异常</span>
            <span v-else class="text-dim">0</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="100">
          <template #default="{ row }">
            <StatusBadge :tone="statusMeta(row.status).tone" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="80" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openDetail(row)">详情</el-button>
            <el-button
              v-if="row.status === 0"
              v-perm="PERM.FUND_SETTLEMENT_EDIT"
              link
              type="warning"
              @click="onRecalcSnapshot(row)"
            >重算</el-button>
          </template>
        </el-table-column>
      </el-table>
      <Pager
        v-if="tab === 'snapshots'"
        v-model:page-num="snapPageNum"
        :total="snapTotal"
        :page-size="20"
        unit="笔快照"
        @update:page-num="loadSnapshots"
      />

      <!-- 商家结算台账 -->
      <template v-else>
        <div class="ms-total">
          当前筛选供货方应收合计：<b class="price">{{ formatAmountCompact(totalActualFen) }}</b>
          <span class="text-dim">（pending 只记账不打款，打款流程未上线）</span>
        </div>
        <el-table v-loading="loading" :data="msList" empty-text="暂无结算行" style="width: 100%">
          <el-table-column label="结算单号" min-width="170">
            <template #default="{ row }">
              <span class="code">{{ row.settlementNo }}</span>
              <el-tag v-if="row.settlementNo.startsWith('MSR')" size="small" type="info" effect="plain" class="ml">回冲</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="店铺" min-width="150" prop="shopName" show-overflow-tooltip />
          <el-table-column label="订单数" min-width="80" prop="orderCount" />
          <el-table-column label="销售额" min-width="100">
            <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.gmvFen) }}</span></template>
          </el-table-column>
          <el-table-column label="平台费" min-width="90">
            <template #default="{ row }">¥{{ fen2yuan(row.platformFeeFen) }}</template>
          </el-table-column>
          <el-table-column label="分销费" min-width="90">
            <template #default="{ row }">¥{{ fen2yuan(row.distFeeFen) }}</template>
          </el-table-column>
          <el-table-column label="公益池" min-width="90">
            <template #default="{ row }">¥{{ fen2yuan(row.charityFeeFen) }}</template>
          </el-table-column>
          <el-table-column label="应收" min-width="110">
            <template #default="{ row }">
              <span class="price" :class="{ 'warn-text': row.actualFen < 0 }"><i>¥</i>{{ row.actualText }}</span>
            </template>
          </el-table-column>
          <el-table-column label="状态" min-width="90">
            <template #default="{ row }">
              <el-tag size="small" effect="light" type="info">{{ msStatusText(row.status) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="时间" min-width="150" prop="createTime" />
        </el-table>
        <Pager
          v-model:page-num="msPageNum"
          :total="msTotal"
          :page-size="20"
          unit="行结算"
          @update:page-num="loadMerchant"
        />
      </template>
    </PanelCard>

    <!-- 快照详情：排障主入口 -->
    <el-dialog v-model="detailVisible" :title="`结算快照 · ${detail?.orderNo ?? ''}`" width="760px" top="6vh">
      <template v-if="detail">
        <div class="detail-status">
          <StatusBadge :tone="detailStatus?.tone ?? 'n'" :text="detailStatus?.text ?? ''" />
          <span v-if="detail.holdReason" class="hold-reason">挂起原因：{{ detail.holdReason }}</span>
          <span v-if="detail.recalcAt" class="text-dim">补算于 {{ detail.recalcAt }}</span>
        </div>

        <div class="chain-flow">
          <template v-for="(node, i) in detail.chain" :key="i">
            <div class="chain-node">
              <b>{{ chainText(node) }}</b>
              <span class="chain-fields">{{ node.fields.length ? node.fields.join(' / ') : '（无字段贡献）' }}</span>
            </div>
            <span v-if="i < detail.chain.length - 1" class="chain-arrow">→</span>
          </template>
          <div v-if="!detail.chain.length" class="text-dim">无命中链（未配置挂起）</div>
        </div>

        <el-alert
          v-if="detail.ownershipMismatch"
          class="mt"
          type="error"
          :closable="false"
          show-icon
          title="历史自购抵扣与商品归属不符"
          description="这是旧口径遗留快照；买家并非该商品的经营主体，系统已禁止自动分账，请人工核验资金处置。"
        />

        <el-descriptions :column="3" border size="small" class="mt">
          <el-descriptions-item label="实付（不含运费）">{{ money(detail.amountFen) }}</el-descriptions-item>
          <el-descriptions-item label="运费">¥{{ fen2yuan(detail.freightFen) }}</el-descriptions-item>
          <el-descriptions-item label="三科目差额">
            <span :class="detail.balanceDiffFen !== 0 ? 'danger-text' : ''">{{ detail.balanceDiffFen }} 分</span>
          </el-descriptions-item>
          <el-descriptions-item label="行合计差额">
            <span :class="detail.amountMismatchFen !== 0 ? 'warn-text' : ''">{{ detail.amountMismatchFen }} 分</span>
          </el-descriptions-item>
          <el-descriptions-item label="取整尾差">{{ detail.roundingFen }} 分</el-descriptions-item>
          <el-descriptions-item label="供货方">{{ money(detail.supplierFen) }}</el-descriptions-item>
          <el-descriptions-item label="平台">{{ money(detail.platformFen) }}</el-descriptions-item>
          <el-descriptions-item label="爱心推广员净额">{{ money(detail.promoterFen) }}</el-descriptions-item>
          <el-descriptions-item label="佣金池">{{ money(detail.poolFen) }}</el-descriptions-item>
          <el-descriptions-item label="无推荐人归属">{{ noReferrerOwnerText(detail.noReferrerOwner) }}</el-descriptions-item>
          <el-descriptions-item label="历史自购抵扣">{{ detail.subsidyFen ? `¥${fen2yuan(detail.subsidyFen)}` : '—' }}</el-descriptions-item>
          <el-descriptions-item label="爱心值抵扣">{{ detail.loveSubsidyFen ? `¥${fen2yuan(detail.loveSubsidyFen)}` : '—' }}</el-descriptions-item>
          <el-descriptions-item label="定格汇率">{{ detail.loveRate ?? '—' }}</el-descriptions-item>
        </el-descriptions>

        <div class="trace-title">行级明细（三科目按行原价拆分；爱心推广员为扣抵扣后净额）</div>
        <el-table :data="detail.lines" size="small" border>
          <el-table-column label="商品" min-width="160" prop="goodsName" show-overflow-tooltip />
          <el-table-column label="规格" min-width="90" prop="skuId" />
          <el-table-column label="行原价" min-width="90">
            <template #default="{ row }">¥{{ fen2yuan(row.listFen) }}</template>
          </el-table-column>
          <el-table-column label="历史自购抵扣" min-width="110">
            <template #default="{ row }">{{ row.deductFen ? `¥${fen2yuan(row.deductFen)}` : '—' }}</template>
          </el-table-column>
          <el-table-column label="爱心值抵扣" min-width="100">
            <template #default="{ row }">{{ row.loveDeductFen ? `¥${fen2yuan(row.loveDeductFen)}` : '—' }}</template>
          </el-table-column>
          <el-table-column label="供货方" min-width="80">
            <template #default="{ row }">{{ row.supplierFen === null ? '—' : `¥${fen2yuan(row.supplierFen)}` }}</template>
          </el-table-column>
          <el-table-column label="平台" min-width="70">
            <template #default="{ row }">{{ row.platformFen === null ? '—' : `¥${fen2yuan(row.platformFen)}` }}</template>
          </el-table-column>
          <el-table-column label="爱心推广员" min-width="120">
            <template #default="{ row }">{{ row.promoterFen === null ? '—' : `¥${fen2yuan(row.promoterFen)}` }}</template>
          </el-table-column>
          <el-table-column label="尾差承担" width="90">
            <template #default="{ row }">
              {{ row.roundingOwner === 0 ? '供货方' : row.roundingOwner === 1 ? '平台' : row.roundingOwner === 2 ? '推广员' : '—' }}
            </template>
          </el-table-column>
          <el-table-column label="命中层" min-width="110">
            <template #default="{ row }">
              <span v-if="row.sourceLevel">{{ chainText(row) }}</span>
              <span v-else class="text-dim">—</span>
            </template>
          </el-table-column>
        </el-table>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);

  .spacer {
    flex: 1;
  }
}

:deep(.hold-row) {
  background: #fdf6ec;
}

.ms-total {
  padding: 10px 16px;
  font-size: 13px;
  border-bottom: 1px solid var(--line);

  b {
    font-size: 16px;
  }
}

.code {
  font-family: 'DIN Alternate', 'SF Mono', monospace;
  font-weight: 600;
}

.ml {
  margin-left: 6px;
}

.mt {
  margin-top: 12px;
}

.detail-status {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;

  .hold-reason {
    color: var(--amber, #c96a20);
    font-size: 13px;
  }
}

.chain-flow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 12px;
  background: var(--green-50, #e8f1ec);
  border-radius: 8px;

  .chain-node {
    display: flex;
    flex-direction: column;
    font-size: 12px;
    padding: 6px 10px;
    background: #fff;
    border: 1px solid var(--line);
    border-radius: 6px;

    .chain-fields {
      color: var(--ink-3);
      font-size: 11px;
      max-width: 220px;
    }
  }

  .chain-arrow {
    color: var(--ink-3);
  }
}

.trace-title {
  margin: 14px 0 8px;
  font-size: 13px;
  font-weight: 600;
}

.warn-text {
  color: var(--amber, #c96a20);
  font-weight: 600;
}

.danger-text {
  color: var(--red, #d64541);
  font-weight: 600;
}

.risk-alert {
  margin: 12px 16px;
}

:deep(.risk-row) {
  background: #fdecec;
}

.text-dim {
  color: var(--ink-3);
}
</style>
