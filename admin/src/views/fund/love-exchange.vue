<script setup lang="ts">
/**
 * O-09 爱心值兑换单（改动文档第 8 节）：待打款处理（打款 / 拒绝）。
 *
 * 关键口径：
 * - 这是平台真的往外付现金的动作，权限 fund:love:exchange 与 view 分离（只给超管）；
 * - 兑现金额直接用后端 amountText，不要 fen2yuan(amountFen) 再算一遍；
 * - loveAmount 是「爱心值个数」不是「分」，不要过 fen2yuan（差 100 倍）；
 * - 只有 status=0 可处理，40077 = 已处理过 → 刷新列表，不是重试；
 * - 拒绝 remark 会原样展示给 C 端用户，必须写用户能看懂的原因；
 * - 拒绝后爱心值按单内汇率快照原额退回（后端已做，前端只提示）。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { loveApi, type LoveExchangeItem } from '@/api/love'
import { PERM } from '@/config/constants'
import { useUserStore } from '@/store/user'
import { formatAmountCompact } from '@/utils/money'
import { downloadCsv, timestampSuffix } from '@/utils/download'
import { safeUrl } from '@/utils/safe'
import ImageUploader from '@/components/ImageUploader.vue'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'
import CopyText from '@/components/CopyText.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const userStore = useUserStore()

const loading = ref(false)
const list = ref<LoveExchangeItem[]>([])
const statusFilter = ref('0')
const keyword = ref('')
/* 分页：此前固定 pageNum:1 / pageSize:20，第 21 单起永远看不到也打不了款（QA 阻塞项） */
const pageNum = ref(1)
const pageSize = ref(20)
const totalCount = ref(0)

const statusTabs = computed(() => [
  { key: '0', name: '待打款', count: statusCounts.value['0'] },
  { key: '1', name: '已打款', count: statusCounts.value['1'] },
  { key: '2', name: '已拒绝', count: statusCounts.value['2'] },
  { key: 'all', name: '全部', count: statusCounts.value.all },
])

const loading2 = computed(() => loading.value)

/*
 * 顶部统计（A14）：待打款单数/金额取服务端全量待打款页。
 * 服务端 rules.paginate 的 MAX_PAGE_SIZE=50 会把 pageSize:200 静默截成 50 ——
 * 待打款金额在 >50 单时严重偏低（QA 阻塞项）。这里改为 50 一次拉满，
 * 并在拉满后明确停止（不再假装有 200 条）；「本月已打款」后端无汇总接口，显示「—」不伪造。
 */
const pendingAll = ref({ count: 0, fen: 0, total: 0 })
const statusCounts = ref<Record<string, number>>({ '0': 0, '1': 0, '2': 0, all: 0 })
const summaryLoading = ref(false)
/** 待打款单数超过一页（50）时，金额只统计到最后一页，页面明示截断 */
const pendingTruncated = ref(false)

async function loadSummary(): Promise<void> {
  summaryLoading.value = true
  try {
    const [pending, c0, c1, c2, all] = await Promise.all([
      loveApi.exchanges({ status: '0', pageNum: 1, pageSize: 50 }),
      loveApi.exchanges({ status: '0', pageNum: 1, pageSize: 1 }),
      loveApi.exchanges({ status: '1', pageNum: 1, pageSize: 1 }),
      loveApi.exchanges({ status: '2', pageNum: 1, pageSize: 1 }),
      loveApi.exchanges({ status: 'all', pageNum: 1, pageSize: 1 }),
    ])
    pendingAll.value = {
      count: pending.total,
      fen: pending.list.reduce((s, x) => s + Number(x.amountFen || 0), 0),
      total: pending.total,
    }
    // 拉满一页且还有下一页 → 金额只统计了前 50 单，必须明示而不是假装全量
    pendingTruncated.value = pending.hasMore === true
    statusCounts.value = { '0': c0.total, '1': c1.total, '2': c2.total, all: all.total }
  } finally {
    summaryLoading.value = false
  }
}

/** 导出当前页兑换单（纯前端 CSV，不经过后端） */
function exportRows(): void {
  if (!list.value.length) {
    ElMessage.warning('当前列表没有可导出的兑换单')
    return
  }
  downloadCsv(
    `爱心值兑换单_${timestampSuffix()}.csv`,
    ['兑换单号', '用户 ID', '收款账户', '兑换金额（元）', '扣减爱心值（个）', '汇率', '状态', '提交时间', '处理人'],
    list.value.map((x) => [
      x.exchangeNo, x.userId, x.payeeMissing ? '未补录' : `${x.payeeName || ''} ${x.payeeAccount || ''}`,
      x.amountText, x.loveAmount, x.loveRate, x.statusText, x.createTime, x.auditAdminName || '',
    ]),
  )
  ElMessage.success(`已导出 ${list.value.length} 条兑换单`)
}

function statusTone(status: number): 'o' | 'g' | 'n' {
  if (status === 0) return 'o'
  if (status === 1) return 'g'
  return 'n'
}

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await loveApi.exchanges({
      status: statusFilter.value,
      keyword: keyword.value.trim(),
      pageNum: pageNum.value,
      pageSize: pageSize.value,
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    totalCount.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

/* ---------------- 打款（二次确认，不可撤销） ---------------- */

const payDialog = reactive({
  visible: false,
  row: null as LoveExchangeItem | null,
  /** 打款详情：完整收款账号只在这个接口里下发，列表里是脱敏的 */
  detail: null as LoveExchangeItem | null,
  /** QA 修复：详情加载失败的原因（空 = 正常） */
  detailError: '',
  loadingDetail: false,
  channelNo: '',
  voucherUrl: '',
  /** 运营勾选「已核对户名与账号一致」后才允许提交 —— 打错人比打不动更糟 */
  verified: false,
  saving: false,
})

async function onPay(row: LoveExchangeItem): Promise<void> {
  payDialog.row = row
  payDialog.detail = null
  payDialog.detailError = ''
  payDialog.channelNo = ''
  payDialog.voucherUrl = ''
  payDialog.verified = false
  payDialog.visible = true
  payDialog.loadingDetail = true
  try {
    payDialog.detail = await loveApi.exchangeDetail(row.exchangeNo)
  } catch (e) {
    // QA 严重项：此前无 catch，失败时弹窗永远停在「收款账户加载中…」（错误提示被
    // 全局 unhandledrejection 吞掉）。现在给出失败态 + 重试入口。
    payDialog.detailError = (e as Error)?.message || '收款账户加载失败'
  } finally {
    payDialog.loadingDetail = false
  }
}

/** 打款详情失败后的重试（弹窗保持打开，只补拉详情） */
function retryPayDetail(): void {
  const row = payDialog.row
  if (!row) return
  payDialog.detailError = ''
  payDialog.loadingDetail = true
  loveApi
    .exchangeDetail(row.exchangeNo)
    .then(function (d) {
      payDialog.detail = d
    })
    .catch(function (e) {
      payDialog.detailError = (e as Error)?.message || '收款账户加载失败'
    })
    .finally(function () {
      payDialog.loadingDetail = false
    })
}

async function onPaySubmit(): Promise<void> {
  const row = payDialog.row
  const detail = payDialog.detail
  if (!row) return
  if (!detail || detail.payeeMissing) {
    ElMessage.warning('该单没有收款账户，无法打款；请先补录收款账户')
    return
  }
  if (!payDialog.voucherUrl) {
    ElMessage.warning('确认打款前必须上传打款凭证')
    return
  }
  if (!payDialog.verified) {
    ElMessage.warning('请先核对收款户名与账号，并勾选确认')
    return
  }
  try {
    await ElMessageBox.confirm(
      `确认已向「${detail.payeeName}」（${detail.payeeTypeText} 尾号 ${detail.payeeAccountTail}）` +
        `转账 ¥${row.amountText}？\n\n此操作不可撤销，爱心值将随即扣账。`,
      '确认打款',
      { confirmButtonText: '确认打款', cancelButtonText: '再核一下', type: 'warning' },
    )
  } catch {
    return
  }
  payDialog.saving = true
  try {
    // 40077（已处理）由 request 层弹错误消息；无论成败都刷新，保持与状态机一致
    await loveApi.handleExchange({
      exchangeNo: row.exchangeNo,
      action: 'paid',
      channelNo: payDialog.channelNo.trim(),
      voucherUrl: payDialog.voucherUrl,
    })
    ElMessage.success(`兑换单 ${row.exchangeNo} 已登记打款`)
    payDialog.visible = false
    load()
    loadSummary()
  } finally {
    payDialog.saving = false
  }
}

/* ---------------- 补录收款账户（存量单） ---------------- */

const payeeDialog = reactive({
  visible: false,
  row: null as LoveExchangeItem | null,
  payeeType: 'wechat' as 'wechat' | 'bank',
  payeeName: '',
  payeeAccount: '',
  payeePhone: '',
  saving: false,
})

function onBackfill(row: LoveExchangeItem): void {
  payeeDialog.row = row
  payeeDialog.payeeType = (row.payeeType as 'wechat' | 'bank') || 'wechat'
  payeeDialog.payeeName = row.payeeName || ''
  payeeDialog.payeeAccount = row.payeeAccount || ''
  payeeDialog.payeePhone = row.payeePhone || ''
  payeeDialog.visible = true
}

async function onBackfillSubmit(): Promise<void> {
  const row = payeeDialog.row
  if (!row) return
  const account = payeeDialog.payeeAccount.replace(/\s/g, '')
  if (payeeDialog.payeeName.trim().length < 2) {
    ElMessage.warning('请填写收款人真实姓名')
    return
  }
  if (payeeDialog.payeeType === 'bank' && !/^\d{12,19}$/.test(account)) {
    ElMessage.warning('请填写 12–19 位银行卡号')
    return
  }
  if (payeeDialog.payeeType === 'wechat' && account.length < 5) {
    ElMessage.warning('请填写微信号或绑定微信的手机号')
    return
  }
  payeeDialog.saving = true
  try {
    await loveApi.backfillPayee({
      exchangeNo: row.exchangeNo,
      payeeType: payeeDialog.payeeType,
      payeeName: payeeDialog.payeeName.trim(),
      payeeAccount: account,
      payeePhone: payeeDialog.payeePhone.replace(/\s/g, '') || undefined,
    })
    ElMessage.success('收款账户已补录，可以继续打款')
    payeeDialog.visible = false
    load()
    loadSummary()
  } finally {
    payeeDialog.saving = false
  }
}

/* ---------------- 拒绝（原因必填，会原样给 C 端看） ---------------- */

// QA 严重项：此前含「兑换金额超出当日限额」——服务端没有「当日限额」这个配置
//（exchangePolicy 只有 minFen/maxFen），快捷原因会写出不存在的业务规则。改为真实口径。
const REJECT_REASONS = ['收款账户信息有误', '疑似异常账号', '单笔兑换超出上限']

const rejectDialog = reactive({ visible: false, row: null as LoveExchangeItem | null, remark: '', saving: false })
const rejectFormRef = ref<FormInstance>()
const rejectRules: FormRules = {
  remark: [
    { required: true, message: '请填写拒绝原因（用户会看到这段文字）', trigger: 'blur' },
    { max: 100, message: '原因不超过 100 字', trigger: 'blur' },
  ],
}

function onReject(row: LoveExchangeItem): void {
  rejectDialog.row = row
  rejectDialog.remark = ''
  rejectDialog.visible = true
  rejectFormRef.value?.clearValidate()
}

async function onRejectSubmit(): Promise<void> {
  const valid = await rejectFormRef.value?.validate().catch(() => false)
  if (!valid || !rejectDialog.row) return
  rejectDialog.saving = true
  try {
    await loveApi.handleExchange({
      exchangeNo: rejectDialog.row.exchangeNo,
      action: 'reject',
      remark: rejectDialog.remark.trim(),
    })
    ElMessage.success('已拒绝，爱心值将按该单汇率快照原额退回用户账户')
    rejectDialog.visible = false
    load()
    loadSummary()
  } finally {
    rejectDialog.saving = false
  }
}

/**
 * 汇率复核：与后端 loveValue.js 的 roundLove 口径对齐。
 *
 * 后端口径是「保留两位小数」：roundLove(fen × rate / 100) = Math.round(fen × rate) / 100，
 * 爱心值因此可能是 103.32 这种小数。
 * 旧实现按整数比对（Math.round((fen/100)*rate)），爱心值改成两位小数后
 * 几乎每单都会判为不一致，表格里满屏「汇率 ?」，真正的异常反而被淹掉。
 */
function rateCheck(row: LoveExchangeItem): boolean {
  const expect = Math.round(Number(row.amountFen) * Number(row.loveRate)) / 100
  return Math.abs(Number(row.loveAmount) - expect) < 0.005
}

/** 切 tab / 换关键词都从第 1 页开始，否则停在上一个筛选的第 N 页会显示空列表 */
function search(): void {
  pageNum.value = 1
  load()
}

onMounted(() => {
  runLoad(load)
  runLoad(loadSummary)
})
</script>

<template>
  <div class="page">
    <!-- 标题行（A14） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">爱心值兑换单</div>
        <div class="ph-sub">爱心值换零钱单打款处理 · 平台真实现金流出，仅超管可打款 / 拒绝</div>
      </div>
    </div>

    <!-- 打款警示条 -->
    <el-alert
      type="warning" :closable="false" show-icon
      title="打款 = 平台真实现金流出，仅超级管理员可执行；处理过的单据不可重放，操作前请先完成汇率复核与收款账户核对。"
    />

    <!-- 3 KPI：待打款单数 / 待打款金额 / 本月已打款 -->
    <div class="kpi-grid cols-3 exchange-kpi">
      <div class="kpi-item">
        <div class="kk">① 待打款单数</div>
        <div class="kv">{{ summaryLoading ? '—' : pendingAll.count }}<small>单</small></div>
        <div class="kh">含 {{ statusCounts['0'] ? '待处理单据，缺账户需先补录' : '暂无待打款单' }}</div>
      </div>
      <div class="kpi-item money">
        <div class="kk">② 待打款金额</div>
        <div class="kv">{{ summaryLoading ? '—' : formatAmountCompact(pendingAll.fen) }}</div>
        <div class="kh">
          按「扣减爱心值 × 复核汇率」核算
          <span v-if="pendingTruncated" class="trunc-note">（待打款 &gt;50 单，金额为前 50 单合计，需后端汇总接口才能取全量）</span>
        </div>
      </div>
      <div class="kpi-item money">
        <div class="kk">③ 本月已打款</div>
        <div class="kv">—</div>
        <div class="kh">需后端月度汇总接口（当前未开放，不伪造数据）</div>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="search" />
        <el-input
          v-model="keyword"
          placeholder="搜索兑换单号 / 用户 ID / 昵称"
          clearable
          class="w-search"
          @keyup.enter="search"
          @clear="search"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <div class="spacer" />
        <el-button type="primary" @click="search">查询</el-button>
        <el-button @click="exportRows">导出</el-button>
      </div>

      <el-table v-loading="loading2" :data="list" empty-text="暂无兑换单" style="width: 100%">
        <el-table-column label="兑换单号" min-width="170">
          <template #default="{ row }">
            <CopyText :value="row.exchangeNo" label="兑换单号" mono class="code">{{ row.exchangeNo }}</CopyText>
          </template>
        </el-table-column>
        <el-table-column label="用户" min-width="90">
          <template #default="{ row }">
            <CopyText :value="row.userId" label="用户 ID" class="text-dim">#{{ row.userId }}</CopyText>
          </template>
        </el-table-column>
        <!-- 收款账户：没有它这张单就打不出去，所以缺了必须显眼标出来 -->
        <el-table-column label="收款账户" min-width="190">
          <template #default="{ row }">
            <!-- 已打款/已拒绝的历史单本就没采集账户，不提示补录，也不标红 -->
            <span v-if="row.payeeMissing && row.status !== 0" class="text-dim">—（历史单未采集）</span>
            <div v-else-if="row.payeeMissing" class="payee-missing">
              <span class="warn-text">缺收款账户</span>
              <el-button
                v-if="userStore.isSuperAdmin"
                link type="warning" size="small" @click="onBackfill(row)"
              >补录</el-button>
            </div>
            <div v-else class="payee-cell">
              <span>{{ row.payeeName }}</span>
              <span class="text-dim">{{ row.payeeTypeText }} {{ row.payeeAccount }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="兑换金额" min-width="110">
          <template #default="{ row }"><span class="price strong"><i>¥</i>{{ row.amountText }}</span></template>
        </el-table-column>
        <el-table-column label="扣减爱心值" min-width="110">
          <template #default="{ row }"><span class="love-num">{{ row.loveAmount }}</span></template>
        </el-table-column>
        <el-table-column label="汇率复核" min-width="120">
          <template #default="{ row }">
            <StatusBadge :tone="rateCheck(row) ? 'g' : 'r'" :text="rateCheck(row) ? '一致' : '不一致'" />
            <div class="rate-note">{{ row.loveRate }}</div>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="90">
          <template #default="{ row }">
            <StatusBadge :tone="statusTone(row.status)" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="提交时间" min-width="150" prop="createTime" />
        <el-table-column label="处理人" min-width="100">
          <template #default="{ row }">{{ row.auditAdminName || '—' }}</template>
        </el-table-column>
        <el-table-column label="打款凭证" min-width="90">
          <template #default="{ row }">
            <el-link v-if="safeUrl(row.voucherUrl)" :href="safeUrl(row.voucherUrl)" target="_blank" rel="noopener noreferrer" type="primary">查看</el-link>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="150" fixed="right">
          <template #default="{ row }">
            <template v-if="row.status === 0">
              <el-button
                v-if="userStore.isSuperAdmin"
                v-perm="PERM.FUND_LOVE_EXCHANGE"
                link
                type="primary"
                :disabled="row.payeeMissing"
                @click="onPay(row)"
              >确认打款</el-button>
              <el-tooltip
                v-if="row.payeeMissing"
                content="该单提交时未采集收款账户（存量单），请先补录再打款"
                placement="top"
              >
                <span class="warn-text">缺账户</span>
              </el-tooltip>
              <el-button v-if="userStore.isSuperAdmin" v-perm="PERM.FUND_LOVE_EXCHANGE" link type="danger" @click="onReject(row)">拒绝</el-button>
            </template>
            <el-tooltip
              v-else
              :content="row.status === 1 ? `通道单号：${row.channelNo || '—'}` : `拒绝原因：${row.remark || '—'}`"
              placement="top"
            >
              <span class="text-dim">详情</span>
            </el-tooltip>
          </template>
        </el-table-column>
      </el-table>
      <Pager v-model:page-num="pageNum" :total="totalCount" :page-size="pageSize" unit="张兑换单" @update:page-num="load" />
    </PanelCard>

    <!-- 打款弹窗 -->
    <el-dialog v-model="payDialog.visible" title="确认打款" width="480px" :close-on-click-modal="false">
      <div class="pay-brief">
        <div class="pay-line"><span>兑换单号</span><b class="code">{{ payDialog.row?.exchangeNo }}</b></div>
        <div class="pay-line"><span>用户</span><b>#{{ payDialog.row?.userId }}</b></div>
        <div class="pay-line"><span>兑换金额</span><b class="price">¥{{ payDialog.row?.amountText }}</b></div>
        <div class="pay-line"><span>扣减爱心值</span><b>{{ payDialog.row?.loveAmount }} 个</b></div>
      </div>

      <!-- 收款账户：打款动作的核心前提，必须完整展示并强制核对 -->
      <div v-loading="payDialog.loadingDetail" class="payee-box">
        <div class="payee-box-hd">收款账户</div>
        <template v-if="payDialog.detail && !payDialog.detail.payeeMissing">
          <div class="pay-line"><span>收款方式</span><b>{{ payDialog.detail.payeeTypeText }}</b></div>
          <div class="pay-line"><span>收款人</span><b>{{ payDialog.detail.payeeName }}</b></div>
          <div class="pay-line">
            <span>收款账号</span>
            <b><CopyText :value="payDialog.detail.payeeAccount" label="收款账号" mono>{{ payDialog.detail.payeeAccount }}</CopyText></b>
          </div>
          <div v-if="payDialog.detail.payeePhone" class="pay-line">
            <span>预留手机号</span><b class="mono">{{ payDialog.detail.payeePhone }}</b>
          </div>
          <el-checkbox v-model="payDialog.verified" class="payee-verify">
            我已核对：收款户名与账号一致，且与转账信息相符
          </el-checkbox>
        </template>
        <el-alert
          v-else-if="payDialog.detail && payDialog.detail.payeeMissing"
          type="error" :closable="false" show-icon
          title="该单没有收款账户，无法打款"
          description="这是本次改造之前提交的存量单。请先点「补录收款账户」填入用户提供的信息，或改为拒绝并退回爱心值。"
        />
        <!-- QA 修复：详情失败时给失败态 + 重试，而不是永远「加载中…」 -->
        <el-alert
          v-else-if="payDialog.detailError"
          type="error" :closable="false" show-icon
          :title="payDialog.detailError"
          description="请确认网络与该账号权限（查看收款账户仅限超级管理员）后重试。"
        >
          <el-button size="small" type="primary" @click="retryPayDetail">重试</el-button>
        </el-alert>
        <div v-else class="text-dim">收款账户加载中…</div>
      </div>

      <div class="pay-field">
        <div class="pay-label">打款凭证 <i>*</i></div>
        <ImageUploader
          v-model="payDialog.voucherUrl"
          :width="180"
          :height="110"
          :max-kb="2000"
          scene="voucher"
          hint="上传银行回单或转账截图（单张 ≤2MB，支持手机原图自动压缩）"
        />
      </div>
      <el-input v-model="payDialog.channelNo" placeholder="转账流水号（选填，便于日后对账）" maxlength="64" clearable />
      <template #footer>
        <el-button @click="payDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="payDialog.saving" @click="onPaySubmit">确认打款</el-button>
      </template>
    </el-dialog>

    <!-- 补录收款账户（存量单） -->
    <el-dialog v-model="payeeDialog.visible" title="补录收款账户" width="440px" :close-on-click-modal="false">
      <el-alert
        class="mb"
        type="warning" :closable="false" show-icon
        title="仅用于改造前提交的存量单"
        description="请按用户提供的收款信息原样录入，录错会导致打款失败或打给错误的人。已打款/已拒绝的单不允许补录。"
      />
      <el-form label-width="90px">
        <el-form-item label="兑换单号">
          <span class="code">{{ payeeDialog.row?.exchangeNo }}</span>
        </el-form-item>
        <el-form-item label="收款方式" required>
          <el-radio-group v-model="payeeDialog.payeeType">
            <el-radio value="wechat">微信</el-radio>
            <el-radio value="bank">银行卡</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="收款人" required>
          <el-input v-model="payeeDialog.payeeName" maxlength="20" placeholder="真实姓名，须与账户户名一致" />
        </el-form-item>
        <el-form-item :label="payeeDialog.payeeType === 'bank' ? '银行卡号' : '微信号'" required>
          <el-input
            v-model="payeeDialog.payeeAccount"
            :maxlength="payeeDialog.payeeType === 'bank' ? 19 : 30"
            :placeholder="payeeDialog.payeeType === 'bank' ? '12–19 位银行卡号' : '微信号或绑定微信的手机号'"
          />
        </el-form-item>
        <el-form-item label="预留手机号">
          <el-input v-model="payeeDialog.payeePhone" maxlength="11" placeholder="选填" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="payeeDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="payeeDialog.saving" @click="onBackfillSubmit">保存</el-button>
      </template>
    </el-dialog>

    <!-- 拒绝弹窗 -->
    <el-dialog v-model="rejectDialog.visible" title="拒绝兑换" width="440px" :close-on-click-modal="false">
      <el-form ref="rejectFormRef" :model="rejectDialog" :rules="rejectRules" label-width="0">
        <el-form-item prop="remark">
          <el-input
            v-model="rejectDialog.remark"
            type="textarea"
            :rows="2"
            maxlength="100"
            show-word-limit
            placeholder="拒绝原因（会原样出现在用户的消息中心，请写清楚）"
          />
        </el-form-item>
      </el-form>
      <div class="reject-quick">
        <span class="text-dim">常见原因：</span>
        <el-button v-for="r in REJECT_REASONS" :key="r" size="small" plain @click="rejectDialog.remark = r">{{ r }}</el-button>
      </div>
      <div class="reject-note">拒绝后爱心值按该单提交时的汇率快照原额退回，后续汇率调整不影响退回数量。</div>
      <template #footer>
        <el-button @click="rejectDialog.visible = false">取消</el-button>
        <el-button type="danger" :loading="rejectDialog.saving" @click="onRejectSubmit">确认拒绝</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
/* A14 三列 KPI（kpi-grid 全局给 4 列，这里覆盖为 3 列并补卡片内部） */
.exchange-kpi {
  grid-template-columns: repeat(3, 1fr);

  .kpi-item {
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    padding: 14px 16px;
    min-width: 0;
  }

  .kk { font-size: var(--fs-xs); color: var(--ink-2); }
  .kv {
    margin-top: 8px;
    font-family: var(--font-serif);
    font-size: var(--fs-num);
    font-weight: var(--fw-bold);
    font-variant-numeric: tabular-nums lining-nums;
    color: var(--ink);
    line-height: 1.15;
    white-space: nowrap;

    small { font-family: var(--font-sans); font-size: var(--fs-xs); color: var(--ink-3); margin-left: 4px; font-weight: var(--fw-regular); }
  }
  .kpi-item.money .kv { color: var(--amber-600); }
  .kh { margin-top: 6px; font-size: var(--fs-xs); color: var(--ink-3); }
}

.w-search { width: 240px; }

.rate-note { margin-top: 2px; font-size: var(--fs-xs); color: var(--ink-3); }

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

.code {
  font-family: var(--font-serif);
  font-weight: var(--fw-bold);
}

.love-num {
  font-family: var(--font-serif);
  font-weight: var(--fw-bold);
  font-variant-numeric: tabular-nums lining-nums;
}

.strong {
  font-weight: 600;
}

.warn-text {
  color: var(--red);
  font-weight: var(--fw-bold);
}

.text-dim {
  color: var(--ink-3);
}

.pay-brief {
  margin-bottom: 14px;
  padding: 12px 14px;
  background: var(--amber-100);
  border: 1px solid var(--amber-500);
  border-radius: var(--radius-lg);

  .pay-line {
    display: flex;
    justify-content: space-between;
    padding: 4px 0;
    font-size: 13px;

    span {
      color: var(--ink-3);
    }
  }
}

.pay-field {
  margin: 0 0 12px;
}

/* 打款弹窗里的收款账户区：比金额更该被看见，所以单独上边框与底色 */
.payee-box {
  margin-bottom: 14px;
  padding: 12px 14px;
  min-height: 64px;
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);

  .payee-box-hd {
    margin-bottom: 6px;
    font-size: 13px;
    font-weight: 600;
    color: var(--ink-2);
  }

  .pay-line {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 4px 0;
    font-size: 13px;

    span {
      color: var(--ink-3);
      flex-shrink: 0;
    }

    b {
      font-weight: 600;
      word-break: break-all;
      text-align: right;
    }
  }
}

.payee-verify {
  margin-top: 8px;
  font-size: 13px;
}

.payee-cell {
  display: flex;
  flex-direction: column;
  line-height: 1.35;
  font-size: 13px;
}

.payee-missing {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mono {
  font-family: Menlo, Consolas, monospace;
}

.mb {
  margin-bottom: 12px;
}

.pay-label {
  margin-bottom: 8px;
  font-size: 13px;
  color: var(--ink-2);

  i {
    color: var(--red);
    font-style: normal;
  }
}

.reject-quick {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
  font-size: 12px;
}

.reject-note {
  margin-top: 10px;
  font-size: 12px;
  color: var(--ink-3);
}

/* 待打款金额截断提示（>50 单时金额为前 50 单合计） */
.trunc-note {
  color: var(--amber-600);
}
</style>
