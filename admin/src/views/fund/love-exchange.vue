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
import { fen2yuan, formatAmountCompact } from '@/utils/money'
import { safeUrl } from '@/utils/safe'
import ImageUploader from '@/components/ImageUploader.vue'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import CopyText from '@/components/CopyText.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const userStore = useUserStore()

const loading = ref(false)
const list = ref<LoveExchangeItem[]>([])
const statusFilter = ref('0')
const keyword = ref('')

const statusTabs = [
  { key: '0', name: '待打款' },
  { key: '1', name: '已打款' },
  { key: '2', name: '已拒绝' },
  { key: 'all', name: '全部' },
]

const loading2 = computed(() => loading.value)

/** 顶部统计：待打款单数 / 金额（当前页累计，够运营估工作量用） */
const pendingCount = computed(() => list.value.filter((x) => x.status === 0).length)
const pendingFen = computed(() => list.value.filter((x) => x.status === 0).reduce((s, x) => s + x.amountFen, 0))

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
      pageNum: 1,
      pageSize: 20,
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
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
  payDialog.channelNo = ''
  payDialog.voucherUrl = ''
  payDialog.verified = false
  payDialog.visible = true
  payDialog.loadingDetail = true
  try {
    payDialog.detail = await loveApi.exchangeDetail(row.exchangeNo)
  } finally {
    payDialog.loadingDetail = false
  }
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
  } finally {
    payeeDialog.saving = false
  }
}

/* ---------------- 拒绝（原因必填，会原样给 C 端看） ---------------- */

const REJECT_REASONS = ['收款账户信息有误', '疑似异常账号', '兑换金额超出当日限额']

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

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <!-- 顶部统计 -->
    <div class="kpi-row">
      <div class="kpi kpi-warn">
        <div class="kpi-v">{{ pendingCount }}</div>
        <div class="kpi-k">待打款单数（当前页）</div>
      </div>
      <div class="kpi kpi-warn">
        <div class="kpi-v">{{ formatAmountCompact(pendingFen) }}</div>
        <div class="kpi-k">待打款金额（当前页）</div>
      </div>
      <div class="kpi-note">
        打款 = 平台真实现金流出，只有超级管理员能操作；处理过的单不可重放（后端 40077 拦截）。
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="load" />
        <div class="spacer" />
        <el-input
          v-model="keyword"
          placeholder="兑换单号 / 用户 ID / 收款户名"
          clearable
          style="width: 220px"
          @keyup.enter="load"
          @clear="load"
        />
        <el-button type="primary" @click="load">查询</el-button>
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
        <el-table-column label="兑现金额" min-width="110">
          <template #default="{ row }"><span class="price strong"><i>¥</i>{{ row.amountText }}</span></template>
        </el-table-column>
        <el-table-column label="扣减爱心值" min-width="110">
          <template #default="{ row }"><span class="love-num">{{ row.loveAmount }}</span></template>
        </el-table-column>
        <el-table-column label="汇率复核" min-width="80">
          <template #default="{ row }">
            <span v-if="rateCheck(row)" class="text-dim">{{ row.loveRate }}</span>
            <el-tooltip v-else content="爱心值 ≠ 金额 × 汇率，请人工核查" placement="top">
              <span class="warn-text">{{ row.loveRate }} ?</span>
            </el-tooltip>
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
    </PanelCard>

    <!-- 打款弹窗 -->
    <el-dialog v-model="payDialog.visible" title="确认打款" width="480px" :close-on-click-modal="false">
      <div class="pay-brief">
        <div class="pay-line"><span>用户</span><b>#{{ payDialog.row?.userId }}</b></div>
        <div class="pay-line"><span>兑现金额</span><b class="price">¥{{ payDialog.row?.amountText }}</b></div>
        <div class="pay-line"><span>兑换单号</span><b class="code">{{ payDialog.row?.exchangeNo }}</b></div>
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
.kpi-row {
  display: flex;
  align-items: stretch;
  gap: 12px;
  margin-bottom: 12px;
}

.kpi {
  min-width: 160px;
  padding: 14px 18px;
  background: var(--surface, #fff);
  border: 1px solid var(--line);
  border-radius: var(--radius, 10px);

  .kpi-v {
    font-size: 22px;
    font-weight: 600;

    i {
      font-size: 13px;
      font-style: normal;
      margin-right: 2px;
    }
  }

  .kpi-k {
    margin-top: 2px;
    font-size: 12px;
    color: var(--ink-3);
  }
}

.kpi-warn .kpi-v {
  color: var(--amber, #c96a20);
}

.kpi-note {
  flex: 1;
  display: flex;
  align-items: center;
  padding: 10px 16px;
  background: #f2f5f3;
  border: 1px dashed #9dbcae;
  border-radius: 10px;
  font-size: 12px;
  color: var(--green-700, #2e6b4a);
}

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
  font-family: 'DIN Alternate', 'SF Mono', monospace;
  font-weight: 600;
}

.love-num {
  font-family: 'DIN Alternate', 'SF Mono', monospace;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.strong {
  font-weight: 600;
}

.warn-text {
  color: var(--amber, #c96a20);
  font-weight: 600;
}

.text-dim {
  color: var(--ink-3);
}

.pay-brief {
  margin-bottom: 14px;
  padding: 12px 14px;
  background: #fdf6ec;
  border: 1px solid #f0d9be;
  border-radius: 8px;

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
  background: var(--surface, #fff);
  border: 1px solid var(--line, #e5e7eb);
  border-radius: 8px;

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
    color: var(--red, #d64541);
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
</style>
