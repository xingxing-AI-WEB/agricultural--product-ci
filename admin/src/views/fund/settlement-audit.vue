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

/**
 * 命中链节点金额：把行级明细按命中层聚合，渲染成各节点金额 desc-list。
 * 数值全部来自快照行（detail.lines）求和，不新造数据。
 */
function nodeAmounts(level: number): {
  count: number
  supplierFen: number
  platformFen: number
  promoterFen: number
} {
  const lines = (detail.value?.lines ?? []).filter((l) => Number(l.sourceLevel) === Number(level))
  return {
    count: lines.length,
    supplierFen: lines.reduce((s, l) => s + (Number(l.supplierFen) || 0), 0),
    platformFen: lines.reduce((s, l) => s + (Number(l.platformFen) || 0), 0),
    promoterFen: lines.reduce((s, l) => s + (Number(l.promoterFen) || 0), 0),
  }
}

function noReferrerOwnerText(value: string | null): string {
  return (value ? ({ platform: '归平台', supplier: '归供货方', charity: '归公益池' } as Record<string, string>)[value] : '')
    || '未配置（挂起）'
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <!-- 页面标题独立成行（设计稿 A12） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">结算对账</div>
        <div class="ph-sub">每笔订单的分账快照：实付 = 供货方 + 平台 + 爱心推广员净额；差额 / 归属异常整行标红，人工核查后处理</div>
      </div>
    </div>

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
        <el-table-column label="实付（不含运费）" min-width="120" align="right">
          <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.amountFen) }}</span></template>
        </el-table-column>
        <el-table-column label="供货方" min-width="100" align="right">
          <template #default="{ row }">
            <span class="price" :class="{ none: row.supplierFen === null }">{{ money(row.supplierFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="平台" min-width="90" align="right">
          <template #default="{ row }">
            <span class="price" :class="{ none: row.platformFen === null }">{{ money(row.platformFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="爱心推广员净额" min-width="150" align="right">
          <template #default="{ row }">
            <span class="price" :class="{ none: row.promoterFen === null }">{{ money(row.promoterFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="佣金池" min-width="90" align="right">
          <template #default="{ row }">
            <span class="price" :class="{ none: row.poolFen === null }">{{ money(row.poolFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="历史自购抵扣" min-width="110" align="right">
          <template #default="{ row }">
            <span v-if="row.subsidyFen > 0" class="price warn-text"><i class="cny">¥</i>{{ fen2yuan(row.subsidyFen) }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="爱心值抵扣" min-width="100" align="right">
          <template #default="{ row }">
            <span v-if="row.loveSubsidyFen > 0" class="price warn-text"><i class="cny">¥</i>{{ fen2yuan(row.loveSubsidyFen) }}</span>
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
          <el-table-column label="销售额" min-width="100" align="right">
            <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.gmvFen) }}</span></template>
          </el-table-column>
          <el-table-column label="平台费" min-width="90" align="right">
            <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.platformFeeFen) }}</span></template>
          </el-table-column>
          <el-table-column label="分销费" min-width="90" align="right">
            <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.distFeeFen) }}</span></template>
          </el-table-column>
          <el-table-column label="公益池" min-width="90" align="right">
            <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.charityFeeFen) }}</span></template>
          </el-table-column>
          <el-table-column label="应收" min-width="110" align="right">
            <template #default="{ row }">
              <span class="price" :class="{ neg: row.actualFen < 0 }"><i class="cny">{{ row.actualFen < 0 ? '-¥' : '¥' }}</i>{{ fen2yuan(Math.abs(row.actualFen)) }}</span>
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

        <!-- 命中链：L1 → L2 → L3 纵向步骤（设计稿 A12），每步附该层命中行的金额合计 -->
        <div class="chain-steps">
          <div v-for="(node, i) in detail.chain" :key="i" class="chain-step">
            <div class="step-rail">
              <span class="step-dot">{{ i + 1 }}</span>
              <span v-if="i < detail.chain.length - 1" class="step-line" />
            </div>
            <div class="step-body">
              <div class="step-title">
                <b>{{ chainText(node) }}</b>
                <span class="chain-fields">{{ node.fields.length ? node.fields.join(' / ') : '（无字段贡献）' }}</span>
              </div>
              <dl class="step-amt">
                <dt>命中行</dt>
                <dd>{{ nodeAmounts(node.level).count }} 行</dd>
                <dt>供货方</dt>
                <dd><span class="price"><i class="cny">¥</i>{{ fen2yuan(nodeAmounts(node.level).supplierFen) }}</span></dd>
                <dt>平台</dt>
                <dd><span class="price"><i class="cny">¥</i>{{ fen2yuan(nodeAmounts(node.level).platformFen) }}</span></dd>
                <dt>爱心推广员</dt>
                <dd><span class="price"><i class="cny">¥</i>{{ fen2yuan(nodeAmounts(node.level).promoterFen) }}</span></dd>
              </dl>
            </div>
          </div>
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
          <el-descriptions-item label="实付（不含运费）"><span class="price"><i class="cny">¥</i>{{ fen2yuan(detail.amountFen) }}</span></el-descriptions-item>
          <el-descriptions-item label="运费"><span class="price"><i class="cny">¥</i>{{ fen2yuan(detail.freightFen) }}</span></el-descriptions-item>
          <el-descriptions-item label="三科目差额">
            <span :class="detail.balanceDiffFen !== 0 ? 'danger-text' : ''">{{ detail.balanceDiffFen }} 分</span>
          </el-descriptions-item>
          <el-descriptions-item label="行合计差额">
            <span :class="detail.amountMismatchFen !== 0 ? 'warn-text' : ''">{{ detail.amountMismatchFen }} 分</span>
          </el-descriptions-item>
          <el-descriptions-item label="取整尾差">{{ detail.roundingFen }} 分</el-descriptions-item>
          <el-descriptions-item label="供货方">
            <span class="price" :class="{ none: detail.supplierFen === null }">{{ money(detail.supplierFen) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="平台">
            <span class="price" :class="{ none: detail.platformFen === null }">{{ money(detail.platformFen) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="爱心推广员净额">
            <span class="price" :class="{ none: detail.promoterFen === null }">{{ money(detail.promoterFen) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="佣金池">
            <span class="price" :class="{ none: detail.poolFen === null }">{{ money(detail.poolFen) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="无推荐人归属">{{ noReferrerOwnerText(detail.noReferrerOwner) }}</el-descriptions-item>
          <el-descriptions-item label="历史自购抵扣">
            <span v-if="detail.subsidyFen" class="price warn-text"><i class="cny">¥</i>{{ fen2yuan(detail.subsidyFen) }}</span>
            <span v-else>—</span>
          </el-descriptions-item>
          <el-descriptions-item label="爱心值抵扣">
            <span v-if="detail.loveSubsidyFen" class="price warn-text"><i class="cny">¥</i>{{ fen2yuan(detail.loveSubsidyFen) }}</span>
            <span v-else>—</span>
          </el-descriptions-item>
          <el-descriptions-item label="定格汇率">{{ detail.loveRate ?? '—' }}</el-descriptions-item>
        </el-descriptions>

        <div class="trace-title">行级明细（三科目按行原价拆分；爱心推广员为扣抵扣后净额）</div>
        <el-table :data="detail.lines" size="small" border>
          <el-table-column label="商品" min-width="160" prop="goodsName" show-overflow-tooltip />
          <el-table-column label="规格" min-width="90" prop="skuId" />
          <el-table-column label="行原价" min-width="90" align="right">
            <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.listFen) }}</span></template>
          </el-table-column>
          <el-table-column label="历史自购抵扣" min-width="110" align="right">
            <template #default="{ row }">
              <span v-if="row.deductFen" class="price warn-text"><i class="cny">¥</i>{{ fen2yuan(row.deductFen) }}</span>
              <span v-else class="text-dim">—</span>
            </template>
          </el-table-column>
          <el-table-column label="爱心值抵扣" min-width="100" align="right">
            <template #default="{ row }">
              <span v-if="row.loveDeductFen" class="price warn-text"><i class="cny">¥</i>{{ fen2yuan(row.loveDeductFen) }}</span>
              <span v-else class="text-dim">—</span>
            </template>
          </el-table-column>
          <el-table-column label="供货方" min-width="80" align="right">
            <template #default="{ row }">
              <span v-if="row.supplierFen !== null" class="price"><i class="cny">¥</i>{{ fen2yuan(row.supplierFen) }}</span>
              <span v-else class="text-dim">—</span>
            </template>
          </el-table-column>
          <el-table-column label="平台" min-width="70" align="right">
            <template #default="{ row }">
              <span v-if="row.platformFen !== null" class="price"><i class="cny">¥</i>{{ fen2yuan(row.platformFen) }}</span>
              <span v-else class="text-dim">—</span>
            </template>
          </el-table-column>
          <el-table-column label="爱心推广员" min-width="120" align="right">
            <template #default="{ row }">
              <span v-if="row.promoterFen !== null" class="price"><i class="cny">¥</i>{{ fen2yuan(row.promoterFen) }}</span>
              <span v-else class="text-dim">—</span>
            </template>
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
  background: var(--amber-100);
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
    color: var(--amber-600);
    font-size: 13px;
  }
}

/* 命中链纵向步骤（设计稿 A12）：左轨圆点 + 竖线，右侧节点说明与金额 desc-list */
.chain-steps {
  padding: 12px 14px;
  background: var(--green-100);
  border-radius: 8px;
}

.chain-step {
  display: flex;
  gap: 12px;

  &:last-child .step-body {
    padding-bottom: 0;
  }
}

.step-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex: none;
}

.step-dot {
  width: 22px;
  height: 22px;
  flex: none;
  border-radius: 50%;
  background: var(--green-700);
  color: var(--paper);
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 2px;
}

.step-line {
  flex: 1;
  width: 2px;
  min-height: 18px;
  margin: 4px 0;
  background: var(--green-300);
}

.step-body {
  min-width: 0;
  flex: 1;
  padding-bottom: 14px;
}

.step-title {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13px;

  b {
    font-weight: 600;
    color: var(--green-800);
  }

  .chain-fields {
    color: var(--ink-3);
    font-size: 11px;
    max-width: 420px;
  }
}

/* 各节点金额 desc-list */
.step-amt {
  display: grid;
  grid-template-columns: auto 1fr auto 1fr auto 1fr auto 1fr;
  gap: 4px 8px;
  margin: 6px 0 0;
  font-size: 12px;

  dt {
    color: var(--ink-3);
    align-self: baseline;
  }

  dd {
    margin: 0;
    align-self: baseline;
  }
}

.trace-title {
  margin: 14px 0 8px;
  font-size: 13px;
  font-weight: 600;
}

.warn-text {
  color: var(--amber-600);
  font-weight: 600;
}

.danger-text {
  color: var(--red);
  font-weight: 600;
}

.risk-alert {
  margin: 12px 16px;
}

:deep(.risk-row) {
  background: var(--red-100);
}

/* 金额：serif + amber 走全局 .price；未配置灰字、负向红字两个变体 */
.price.none {
  color: var(--ink-3);
  font-family: var(--font-sans);
  font-weight: 400;
}

.price.neg {
  color: var(--red);
}

.text-dim {
  color: var(--ink-3);
}
</style>
