<script setup lang="ts">
/**
 * v0.4 D6/D7 · 资金台账（platform_ledger）
 *
 * 与后端 server/src/routes/admin/finance.js 一一对应：
 *   - 台账列表（biz_type / 期间 / 店铺 / 订单号 / 方向筛选）
 *   - 借贷平衡校验（INV-5：Σ(direction × amount) = 末条 balance）
 *   - 业务类型汇总（按 biz_type 聚合入账 / 出账金额）
 *   - CSV 导出（按当前筛选条件全量）
 *   - 人工冲正（仅 SUPER_ADMIN，写入反向分录，强审计）
 *
 * 设计要点：
 *   - platform_ledger 是只增表，列表按 id 倒序展示（最新分录在前）
 *   - 每条分录含 direction（1 入账 / -1 出账）与 balance_fen（累计余额）
 *   - 人工冲正不修改原分录，而是写入一条 reverse_of 指向原分录的反向分录
 *   - 冲正操作仅授予 SUPER_ADMIN，二次角色校验在后端
 */
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { financeApi, type LedgerItem, type LedgerSummary, type LedgerTrendPoint } from '@/api/finance'
import { fundAuditApi, type FundAuditSummary } from '@/api/fundAudit'
import {
  PERM,
  LEDGER_BIZ_TYPE_OPTIONS,
  LEDGER_DIRECTION,
} from '@/config/constants'
import { useUserStore } from '@/store/user'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
import { errBrief } from '@/utils/safe'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

/* ---------------- 列表 ---------------- */
const loading = ref(false)
const list = ref<LedgerItem[]>([])
const summary = ref<LedgerSummary | null>(null)
const balanceTrendData = ref<LedgerTrendPoint[]>([])
const audit = ref<FundAuditSummary | null>(null)
const pageNum = ref(1)
const total = ref(0)

const userStore = useUserStore()
const bizTypeFilter = ref('all')
const directionFilter = ref('all')
const dateRange = ref<[string, string] | []>([])
const orderNoInput = ref('')
const shopIdInput = ref('')

const bizTypeTabs = [
  { key: 'all', name: '全部类型' },
  ...LEDGER_BIZ_TYPE_OPTIONS.map((t) => ({ key: t.key, name: t.name })),
]

const directionTabs = [
  { key: 'all', name: '全部方向' },
  { key: '1', name: '钱增加' },
  { key: '-1', name: '钱减少' },
]

function directionMeta(direction: number) {
  return LEDGER_DIRECTION[direction] ?? { text: '未知', tone: 'n' as const }
}

const loadGuard = createLoadGuard()

async function loadList(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const params: Record<string, unknown> = {
      bizType: bizTypeFilter.value === 'all' ? '' : bizTypeFilter.value,
      direction: directionFilter.value === 'all' ? '' : directionFilter.value,
      orderNo: orderNoInput.value.trim(),
      shopId: shopIdInput.value.trim(),
      pageNum: pageNum.value,
      pageSize: 50,
    }
    if (dateRange.value && dateRange.value.length === 2) {
      params.startDate = dateRange.value[0]
      params.endDate = dateRange.value[1]
    }
    const [res, auditRes] = await Promise.all([
      financeApi.list(params),
      fundAuditApi.summary().catch(() => null),
    ])
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
    summary.value = res.summary
    balanceTrendData.value = res.balanceTrend || []
    audit.value = auditRes
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function resetFilters(): void {
  bizTypeFilter.value = 'all'
  directionFilter.value = 'all'
  dateRange.value = []
  orderNoInput.value = ''
  shopIdInput.value = ''
  pageNum.value = 1
  loadList()
}

/** 顶部 KPI 点击：切到对应业务类型筛选 */
function quickFilterBizType(bizType: string): void {
  bizTypeFilter.value = bizType
  pageNum.value = 1
  loadList()
}

onMounted(() => runLoad(loadList))

/* ---------------- CSV 导出 ---------------- */
const exporting = ref(false)

async function onExport(): Promise<void> {
  exporting.value = true
  try {
    const params: Record<string, unknown> = {
      bizType: bizTypeFilter.value === 'all' ? '' : bizTypeFilter.value,
      direction: directionFilter.value === 'all' ? '' : directionFilter.value,
      orderNo: orderNoInput.value.trim(),
      shopId: shopIdInput.value.trim(),
    }
    if (dateRange.value && dateRange.value.length === 2) {
      params.startDate = dateRange.value[0]
      params.endDate = dateRange.value[1]
    }
    const res = await financeApi.export(params)
    // Blob 下载
    const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = res.filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    ElMessage.success(`已导出 ${res.count} 条记录`)
  } catch (e: unknown) {
    // 服务端原文（如「缺少 11 月账单」）已由 request 层弹出；
    // 这里再弹一句「导出失败，请重试」会把它盖掉，运营就永远看不到真实原因
    console.warn('export failed:', errBrief(e))
  } finally {
    exporting.value = false
  }
}

/* ---------------- 对账单导出（支付流水） ---------------- */
const statementExporting = ref(false)

/**
 * 对账单以支付流水为主表，固定输出：
 * 系统订单号 / 微信交易号 / 支付金额 / 支付状态（可附带商户单号、时间）。
 * 时间范围沿用页面上的日期筛选，便于和微信账单按日核对。
 */
async function onExportStatement(): Promise<void> {
  statementExporting.value = true
  try {
    const params: Record<string, unknown> = {}
    if (dateRange.value && dateRange.value.length === 2) {
      params.startDate = dateRange.value[0]
      params.endDate = dateRange.value[1]
    }
    const res = await fundAuditApi.paymentStatement(params)
    const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = res.filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    ElMessage.success(`已导出 ${res.count} 笔支付流水对账单`)
  } catch (e: unknown) {
    console.warn('statement export failed:', errBrief(e))
  } finally {
    statementExporting.value = false
  }
}

/* ---------------- 手动复跑每日对账（超管） ---------------- */
const auditRunning = ref(false)
async function onRunAudit(): Promise<void> {
  auditRunning.value = true
  try {
    const r = await fundAuditApi.run()
    ElMessage.success(
      `对账已复跑：异常 ${r.issueCount} 笔（严重 ${r.criticalCount} / 高 ${r.highCount}），已写审计日志`,
    )
    await loadList()
  } catch (e: unknown) {
    console.warn('audit run failed:', errBrief(e))
  } finally {
    auditRunning.value = false
  }
}

/* ---------------- 人工冲正 ---------------- */
const adjusting = ref(false)

async function onAdjust(row: LedgerItem): Promise<void> {
  if (row.bizType === 'adjust') {
    ElMessage.warning('冲正分录不可再次冲正')
    return
  }
  try {
    const { value } = await ElMessageBox.prompt(
      `人工冲正：将写入一条反向分录，冲销分录 #${row.id}（${row.bizTypeText} ¥${fen2yuan(row.amountFen)}）。\n` +
      `原分录不会被修改，冲正后借贷自动平衡。\n请填写冲正原因（≥ 4 个字，将记入审计日志）：`,
      '人工冲正（仅超级管理员）',
      {
        confirmButtonText: '确认冲正',
        cancelButtonText: '取消',
        inputType: 'textarea',
        inputPlaceholder: '示例：客服核查发现分销佣金多计提，需冲回',
        inputValidator: (v: string) => (v && v.trim().length >= 4) || '冲正原因至少 4 个字',
      },
    )
    adjusting.value = true
    try {
      await financeApi.adjust({ originalId: row.id, reason: value.trim() })
      ElMessage.success('已冲正，借贷自动平衡')
      loadList()
    } finally {
      adjusting.value = false
    }
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') console.warn('adjust failed:', errBrief(e))
  }
}

/* ---------------- 余额走势（简化版） ---------------- */
const balanceTrend = computed(() => {
  if (!balanceTrendData.value.length) return []
  return balanceTrendData.value.map((r) => ({
      id: r.id,
      balance: r.balanceFen,
      bizType: r.bizTypeText,
      time: r.createTime.slice(5, 16),
    }))
})
</script>

<template>
  <div class="page">
    <!-- 资金对账异常横幅：严重=红，高风险=黄；数据每次实时计算 -->
    <div
      v-if="audit && !audit.ok"
      class="audit-banner"
      :class="audit.criticalCount > 0 ? 'is-critical' : 'is-warning'"
    >
      <div class="audit-head">
        <div class="audit-title">
          <el-icon><WarningFilled /></el-icon>
          对账异常：{{ audit.issueCount }} 笔
          <span class="audit-sub">
            严重 {{ audit.criticalCount }} / 高风险 {{ audit.highCount }} ·
            检查于 {{ audit.checkedAtText }}
          </span>
        </div>
        <div class="audit-actions">
          <el-button
            v-perm="PERM.LEDGER_EXPORT"
            size="small"
            :loading="statementExporting"
            @click="onExportStatement"
          >
            导出对账单
          </el-button>
          <el-button
            v-if="userStore.isSuperAdmin"
            v-perm="PERM.LEDGER_ADJUST"
            size="small"
            type="danger"
            plain
            :loading="auditRunning"
            @click="onRunAudit"
          >
            立即复跑对账
          </el-button>
        </div>
      </div>
      <div class="audit-layers">
        <span
          v-for="layer in [audit.layers.payment, audit.layers.refund, audit.layers.ledger]"
          :key="layer.key"
          class="audit-chip"
          :class="{ bad: layer.count > 0 }"
        >
          {{ layer.name }}：{{ layer.count }}
        </span>
      </div>
      <ul class="audit-list">
        <li v-for="(item, idx) in audit.issues.slice(0, 5)" :key="item.code + item.orderNo + idx">
          <span class="audit-sev">{{ item.severity === 'critical' ? '严重' : '高风险' }}</span>
          <span class="mono">{{ item.orderNo || '全局' }}</span>
          {{ item.message }}
        </li>
      </ul>
      <div class="audit-more">
        完整异常已写入「系统管理 → 审计日志」（模块：资金对账，告警=是）；
        超级管理员同时会收到站内信。
      </div>
    </div>

    <!-- 资金流出 > 流入：没有其他异常时也要单独提示 -->
    <el-alert
      v-else-if="audit && audit.balance.outflowExceedsInflow"
      type="error"
      :closable="false"
      show-icon
      title="资金流出大于资金流入，请立即核对退款与结算打款"
      :description="`累计流入 ¥${formatAmountCompact(audit.balance.totalInFen)} / 累计流出 ¥${formatAmountCompact(audit.balance.totalOutFen)}`"
      class="audit-alert"
    />

    <!-- KPI -->
    <div class="kpi-row">
      <div class="kpi kpi-total">
        <div class="kpi-v"><span class="cur">{{ formatAmountCompact(summary?.withdrawableFen ?? 0) }}</span></div>
        <div class="kpi-k" title="累计收款 − 累计退款 − 累计结算打款 − 爱心值换零钱/提现等其他出账 + 账目更正；平台服务费为平台留存收入，不扣减">
          平台可提现余额（实时）
        </div>
      </div>
      <div class="kpi kpi-green">
        <div class="kpi-v"><span class="cur">{{ formatAmountCompact(summary?.orderInFen ?? 0) }}</span></div>
        <div class="kpi-k">累计收款</div>
      </div>
      <div class="kpi kpi-orange">
        <div class="kpi-v"><span class="cur">{{ formatAmountCompact(summary?.totalOutFen ?? 0) }}</span></div>
        <div class="kpi-k" title="台账里所有方向为「钱减少」的分录合计，含退款、商家结算、平台服务费计提等；平台服务费是平台留存收入，不减少可提现余额">
          累计支出（台账出账）
        </div>
      </div>
      <div class="kpi kpi-gray">
        <div class="kpi-v">{{ summary?.totalCount ?? 0 }}</div>
        <div class="kpi-k">流水笔数</div>
      </div>
      <div class="kpi" :class="summary?.balanced ? 'kpi-green' : 'kpi-red'">
        <div class="kpi-v">
          <StatusBadge :tone="summary?.balanced ? 'g' : 'r'" :text="summary?.balanced ? '平衡' : '不平'" />
        </div>
        <div class="kpi-k">账目核对</div>
      </div>
    </div>

    <!-- 借贷平衡提示 -->
    <div v-if="summary" class="balance-check" :class="{ ok: summary.balanced, warn: !summary.balanced }">
      {{ summary.balanceCheckText }}
    </div>
    <div v-if="summary" class="balance-formula" :class="{ warn: summary.withdrawableFen < 0 }">
      平台可提现余额实时口径：{{ summary.formulaText }}
      <span class="text-dim">
        ；台账里的「平台服务费」是平台留存收入（记账时冲减的是商家结算池），不是现金流出，因此不从可提现余额中扣除。
        下方流水的「变更后余额」是商家结算池余额（用于校验分录链），与上方可提现余额不是同一个口径。
      </span>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="bizTypeFilter" :options="bizTypeTabs" @update:model-value="loadList" />
        <FilterTabs v-model="directionFilter" :options="directionTabs" @update:model-value="loadList" />
        <div class="spacer" />
        <el-date-picker
          v-model="dateRange"
          type="daterange"
          range-separator="至"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          value-format="YYYY-MM-DD"
          style="width: 260px"
          @change="loadList"
        />
        <el-input
          v-model="orderNoInput"
          placeholder="订单号"
          clearable
          style="width: 160px"
          @keyup.enter="loadList"
          @clear="loadList"
        />
      </div>

      <div class="toolbar second">
        <el-select
          v-model="shopIdInput"
          placeholder="全部店铺"
          clearable
          filterable
          style="width: 220px"
          @change="loadList"
          @clear="loadList"
        >
          <el-option
            v-for="shop in summary?.shopOptions ?? []"
            :key="shop.shopId"
            :label="`${shop.shopName}（#${shop.shopId}）`"
            :value="String(shop.shopId)"
          />
        </el-select>
        <el-button type="primary" @click="loadList">查询</el-button>
        <el-button @click="resetFilters">重置</el-button>
        <el-button v-perm="PERM.LEDGER_EXPORT" :loading="exporting" @click="onExport">导出表格（Excel）</el-button>
        <el-button
          v-perm="PERM.LEDGER_EXPORT"
          type="success"
          plain
          :loading="statementExporting"
          @click="onExportStatement"
        >
          对账单导出
        </el-button>
        <span class="tip">
          只增表（只 INSERT）；人工冲正写入反向分录，不修改原分录；冲正仅限超级管理员
          <template v-if="summary?.excludedCount">
            ；已隐藏历史代理流水 {{ summary.excludedCount }} 笔
          </template>
        </span>
      </div>

      <el-table v-loading="loading" :data="list" empty-text="暂无台账记录" style="width: 100%">
        <el-table-column label="ID" width="70" prop="id" />
        <el-table-column label="发生了什么" min-width="140">
          <template #default="{ row }">
            <el-button link type="primary" @click="quickFilterBizType(row.bizType)">{{ row.bizTypeText }}</el-button>
          </template>
        </el-table-column>
        <el-table-column label="订单号" min-width="170" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.orderNo" class="code">{{ row.orderNo }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="店铺" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.shopName">{{ row.shopName }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="结算池变化" min-width="100">
          <template #default="{ row }">
            <StatusBadge :tone="directionMeta(row.direction).tone" :text="row.directionText" />
          </template>
        </el-table-column>
        <el-table-column label="金额" min-width="110">
          <template #default="{ row }">
            <!-- 问题8 同类坑：direction 可能是字符串，=== 1 恒 false 会把入账显示成出账 -->
            <span class="price" :class="Number(row.direction) === 1 ? 'in' : 'out'">
              {{ Number(row.direction) === 1 ? '+' : '-' }}<i>¥</i>{{ fen2yuan(row.amountFen) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="变更后余额" min-width="120">
          <template #default="{ row }">
            <span class="balance"><i>¥</i>{{ fen2yuan(row.balanceFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="更正的原记录" min-width="110">
          <template #default="{ row }">
            <span v-if="row.reverseOf" class="link-warn">#{{ row.reverseOf }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="备注" min-width="240" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="remark">{{ row.remark || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="时间" min-width="160" prop="createTime" />
        <el-table-column label="操作" min-width="100" fixed="right">
          <template #default="{ row }">
            <el-tooltip
              v-if="userStore.isSuperAdmin && row.bizType !== 'adjust' && !row.reverseOf && !row.adjustedBy"
              content="仅在订单金额错误、退款异常时使用。操作将生成反向流水，原记录保留，不可逆，请谨慎操作！"
              placement="top"
            >
              <el-button
                v-perm="PERM.LEDGER_ADJUST"
                link
                type="danger"
                :loading="adjusting"
                @click="onAdjust(row)"
              >
                冲正（撤销原流水）
              </el-button>
            </el-tooltip>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="50"
        @update:page-num="loadList"
      />

      <div class="table-foot">
        <span>当前筛选 {{ summary?.filteredCount ?? 0 }} 条，共 {{ summary?.totalCount ?? 0 }} 条</span>
        <span class="text-dim">
          筛选区间净额：<span class="price">{{ formatAmountCompact(summary?.filteredNetFen ?? 0) }}</span>
          （入 {{ formatAmountCompact(summary?.filteredInFen ?? 0) }} / 出 {{ formatAmountCompact(summary?.filteredOutFen ?? 0) }}）
        </span>
      </div>
    </PanelCard>

    <!-- 业务类型汇总 -->
    <PanelCard title="业务类型汇总" body-class="no-pad" style="margin-top: 12px">
      <el-table :data="summary?.bizBreakdown ?? []" empty-text="暂无汇总数据" style="width: 100%">
        <el-table-column label="业务类型" min-width="160">
          <template #default="{ row }">
            <el-button link type="primary" @click="quickFilterBizType(row.bizType)">{{ row.bizTypeText }}</el-button>
          </template>
        </el-table-column>
        <el-table-column label="分录数" min-width="100" prop="count" />
        <el-table-column label="入账金额" min-width="140">
          <template #default="{ row }">
            <span v-if="row.inFen > 0" class="price in">{{ formatAmountCompact(row.inFen) }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="出账金额" min-width="140">
          <template #default="{ row }">
            <span v-if="row.outFen > 0" class="price out">{{ formatAmountCompact(row.outFen) }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="净额" min-width="140">
          <template #default="{ row }">
            <span class="price" :class="row.inFen - row.outFen >= 0 ? 'in' : 'out'">
              {{ row.inFen - row.outFen >= 0 ? '+' : '' }}{{ formatAmountCompact(row.inFen - row.outFen) }}
            </span>
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <!-- 余额走势 -->
    <PanelCard v-if="balanceTrend.length" title="余额走势（最近 20 条分录）" style="margin-top: 12px">
      <div class="trend">
        <div class="trend-row">
          <div class="trend-label">余额</div>
          <div class="trend-bars">
            <div v-for="point in balanceTrend" :key="point.id" class="bar-wrap">
              <div class="bar-value">{{ formatAmountCompact(point.balance) }}</div>
              <div class="bar" :style="{ height: Math.max(4, (point.balance / Math.max(...balanceTrend.map((p) => p.balance), 1)) * 80) + 'px' }" />
              <div class="bar-label">{{ point.time }}</div>
            </div>
          </div>
        </div>
      </div>
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.kpi-row {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 12px;
  margin-bottom: 12px;
}

.kpi {
  padding: 16px 18px;
  background: var(--surface, #fff);
  border: 1px solid var(--line);
  border-radius: var(--radius, 10px);

  .kpi-v {
    font-size: 20px;
    font-weight: 600;
    line-height: 1.2;
  }

  .kpi-k {
    margin-top: 4px;
    font-size: 12px;
    color: var(--ink-3);
  }
}

.kpi-total .kpi-v { color: var(--green-800, #17452e); }
.kpi-green .kpi-v { color: var(--green-600, #3d8f5f); }
.kpi-orange .kpi-v { color: var(--amber, #c96a20); }
.kpi-gray .kpi-v { color: var(--ink-2); }
.kpi-red .kpi-v { color: var(--red, #d64541); }

.cur i {
  font-size: 14px;
  font-style: normal;
  margin-right: 1px;
  opacity: 0.7;
}

.balance-check {
  margin-bottom: 12px;
  padding: 10px 16px;
  border-radius: var(--radius, 10px);
  font-size: 13px;
  font-weight: 500;

  &.ok {
    background: rgba(61, 143, 95, 0.08);
    color: var(--green-700, #2e6b4a);
    border: 1px solid rgba(61, 143, 95, 0.2);
  }

  &.warn {
    background: rgba(214, 69, 65, 0.08);
    color: var(--red, #d64541);
    border: 1px solid rgba(214, 69, 65, 0.2);
  }
}

.balance-formula {
  margin: -4px 0 12px;
  padding: 0 16px;
  font-size: 12px;
  color: var(--ink-3);

  &.warn {
    color: var(--red, #d64541);
    font-weight: 600;
  }
}

.audit-banner {
  margin-bottom: 12px;
  padding: 14px 16px;
  border-radius: var(--radius, 10px);
  border: 1px solid rgba(214, 69, 65, 0.35);
  background: rgba(214, 69, 65, 0.07);

  &.is-warning {
    border-color: rgba(217, 142, 43, 0.4);
    background: rgba(217, 142, 43, 0.08);
  }

  .audit-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .audit-title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 15px;
    font-weight: 700;
    color: var(--red, #d64541);
  }

  &.is-warning .audit-title {
    color: #b26a12;
  }

  .audit-sub {
    font-size: 12px;
    font-weight: 400;
    color: var(--ink-2);
  }

  .audit-actions {
    display: flex;
    gap: 8px;
  }

  .audit-layers {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 10px;
  }

  .audit-chip {
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 12px;
    background: rgba(61, 143, 95, 0.1);
    color: var(--ink-2);

    &.bad {
      background: rgba(214, 69, 65, 0.12);
      color: var(--red, #d64541);
      font-weight: 600;
    }
  }

  .audit-list {
    margin: 10px 0 0;
    padding-left: 18px;
    font-size: 12px;
    line-height: 1.8;
    color: var(--ink-1);

    .audit-sev {
      display: inline-block;
      margin-right: 6px;
      color: var(--red, #d64541);
      font-weight: 700;
    }

    .mono {
      margin-right: 6px;
      font-family: Menlo, Consolas, monospace;
    }
  }

  .audit-more {
    margin-top: 8px;
    font-size: 12px;
    color: var(--ink-3);
  }
}

.audit-alert {
  margin-bottom: 12px;
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);

  &.second {
    padding-top: 8px;
    border-bottom: none;
  }

  .spacer {
    flex: 1;
  }

  .tip {
    font-size: 12px;
    color: var(--ink-3);
    margin-left: auto;
  }
}

.table-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  font-size: 12px;
  color: var(--ink-2);
  border-top: 1px solid var(--line);
}

.text-dim {
  color: var(--ink-3);
}

.ml {
  margin-left: 4px;
}

.dim {
  color: var(--ink-3);
}

.code {
  font-family: 'DIN Alternate', 'SF Mono', monospace;
  font-weight: 600;
  letter-spacing: 0.3px;
}

.price {
  color: var(--green-700, #2e6b4a);
  font-weight: 600;

  i {
    font-size: 12px;
    font-style: normal;
    margin-right: 1px;
    opacity: 0.7;
  }

  &.in {
    color: var(--green-600, #3d8f5f);
  }

  &.out {
    color: var(--amber, #c96a20);
  }
}

.balance {
  color: var(--ink-1, #1f2a24);
  font-weight: 600;

  i {
    font-size: 12px;
    font-style: normal;
    margin-right: 1px;
    opacity: 0.7;
  }
}

.link-warn {
  color: var(--amber, #c96a20);
  font-weight: 600;
  cursor: pointer;
}

.remark {
  font-size: 12px;
  color: var(--ink-2);
}

/* 余额走势 */
.trend {
  padding: 8px 0;
}

.trend-bars {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  overflow-x: auto;
  padding: 8px 0 16px;
}

.bar-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 60px;
}

.bar {
  width: 24px;
  min-height: 4px;
  background: linear-gradient(180deg, var(--green-600, #3d8f5f), var(--green-800, #17452e));
  border-radius: 4px 4px 0 0;
  transition: height 0.3s ease;
}

.bar-value {
  font-size: 11px;
  color: var(--ink-2);
  margin-bottom: 4px;
  white-space: nowrap;
}

.bar-label {
  font-size: 11px;
  color: var(--ink-3);
  margin-top: 4px;
  white-space: nowrap;
}
</style>
