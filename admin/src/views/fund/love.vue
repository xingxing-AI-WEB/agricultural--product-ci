<script setup lang="ts">
/**
 * O-08 爱心值台账（改动文档 3.7）：校验卡 + 账户 / 流水两 Tab。
 *
 * 单位铁律：balance / amount 是「爱心值个数（最多两位小数）」，不是「分」——
 * 展示直接用数字，绝不能过 fen2yuan()（差 100 倍）。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { loveApi, type LoveAccount, type LoveCheck, type LoveTransaction, type LoveUserBrief, type RefundReverseItem, type OverdraftAccount } from '@/api/love'
import { useUserStore } from '@/store/user'
import { LOVE_TX_TYPE, PERM } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'
import UserPicker from '@/components/UserPicker.vue'
import CopyText from '@/components/CopyText.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const tab = ref('accounts')
const tabs = [
  { key: 'accounts', name: '账户' },
  { key: 'txs', name: '流水' },
  /* 退款回滚（P1 T3.5）：退款回收流水 + 透支户追偿登记，单独成 Tab ——
     它和「账户/流水」是两本视角（谁被扣穿、欠了多少、怎么追），
     混在流水页里运营要在成百上千条流水里翻退款回收，等于没有这个能力。 */
  { key: 'refund', name: '退款回滚' },
]

const loading = ref(false)
const accounts = ref<LoveAccount[]>([])
const txs = ref<LoveTransaction[]>([])
const check = ref<LoveCheck | null>(null)
const userFilter = ref(String(useRoute().query.keyword ?? ''))
const typeFilter = ref('all')
const accPageNum = ref(1)
const accTotal = ref(0)
const txPageNum = ref(1)
const txTotal = ref(0)

/* ---------------- 退款回滚（P1 T3.5） ---------------- */

const refundLoading = ref(false)
const refunds = ref<RefundReverseItem[]>([])
const overdrafts = ref<OverdraftAccount[]>([])
const refundSummary = ref({ refundCount: 0, refundLove: 0, overdraftCount: 0 })
const refundPageNum = ref(1)
const refundTotal = ref(0)

/*
 * QA 一般项修复：筛选项此前比服务端类型少 5 种 ——
 * 视频加热（exposure）、视频加热退回（exposure_refund）、
 * 购物抵扣（order_deduct）、购物抵扣退回（order_deduct_refund）、
 * 捐赠收入（donation_income_cash / donation_income_gift）。
 * 这些流水在「全部类型」里能看到，却筛不出来，运营对账时以为数据丢了。
 * 选项与 server/src/loveValue.js 的 TX_TYPE / TX_TYPE_TEXT 对齐（13 → 18 项）。
 */
const typeTabs = [
  { key: 'all', name: '全部类型' },
  { key: 'commission', name: '卖货佣金' },
  { key: 'referral', name: '推荐奖励' },
  { key: 'first_order', name: '首单奖励' },
  { key: 'daily_stay', name: '每日暖心（仅可捐赠）' },
  { key: 'donate', name: '爱心捐赠' },
  { key: 'duration', name: '公益时长' },
  { key: 'exposure', name: '视频加热' },
  { key: 'exposure_refund', name: '视频加热退回' },
  { key: 'order_deduct', name: '购物抵扣' },
  { key: 'order_deduct_refund', name: '购物抵扣退回' },
  { key: 'donation_income_cash', name: '爱心捐赠收入' },
  { key: 'donation_income_gift', name: '公益积分收入' },
  { key: 'buy_bonus', name: '买货赠送（已停发）' },
  { key: 'exchange', name: '兑换消耗' },
  { key: 'exchange_refund', name: '兑换退回' },
  { key: 'self_deduct', name: '自购抵扣（历史）' },
  { key: 'refund_reverse', name: '退款回收' },
  { key: 'admin_grant', name: '运营发放' },
]

async function loadCheck(): Promise<void> {
  check.value = await loveApi.check()
}

/** 重跑校验：服务端 verify 每次读取都实时计算，重新拉取即为一次重跑（无写接口、不伪造数据） */
const checking = ref(false)
async function rerunCheck(): Promise<void> {
  checking.value = true
  try {
    await loadCheck()
    ElMessage.success(check.value?.balanced ? '校验完成：账实相符' : '校验完成：仍有不平账户，请核查明细')
  } finally {
    checking.value = false
  }
}

/* 账户 / 流水两个 tab 共用一个守卫：load() 同一时刻只发一条，
 * 切 tab 时旧请求作废、新请求接管 loading */
const loadGuard = createLoadGuard()

async function loadAccounts(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await loveApi.accounts({ keyword: userFilter.value.trim(), pageNum: accPageNum.value, pageSize: 20 })
    if (!loadGuard.isLatest(my)) return
    accounts.value = res.list
    accTotal.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

async function loadTxs(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await loveApi.transactions({
      userId: userFilter.value.trim(),
      type: typeFilter.value,
      pageNum: txPageNum.value,
      pageSize: 20,
    })
    if (!loadGuard.isLatest(my)) return
    txs.value = res.list
    txTotal.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function load(): Promise<void> {
  // 聚合器必须返回 Promise，否则子加载的异常会变成未捕获的 rejection
  const tasks: Promise<void>[] = [loadCheck()]
  if (tab.value === 'accounts') tasks.push(loadAccounts())
  else if (tab.value === 'txs') tasks.push(loadTxs())
  else tasks.push(loadRefund())
  return Promise.all(tasks).then(() => undefined)
}

/* 退款回滚：回收流水 + 透支户清单（fund:risk:view） */
async function loadRefund(): Promise<void> {
  refundLoading.value = true
  try {
    const res = await loveApi.refundAudit({ pageNum: refundPageNum.value, pageSize: 20 })
    refunds.value = res.refunds.list
    refundTotal.value = res.refunds.total
    overdrafts.value = res.overdrafts
    refundSummary.value = res.summary
  } finally {
    refundLoading.value = false
  }
}

function txTone(direction: number): 'g' | 'r' {
  // 问题8：收入一定是绿色 +X，支出橙红 -X；用 Number() 兜底老数据的字符串方向
  return Number(direction) === 1 ? 'g' : 'r'
}

/* ---------------- 手动发放（仅超管，测试造数 / 客服补偿） ---------------- */

const userStore = useUserStore()
const canGrant = computed(() => userStore.hasPerm(PERM.FUND_LOVE_GRANT))
const grantVisible = ref(false)
const grantSaving = ref(false)
const grantForm = reactive({
  /** 已选用户 ID；0 = 未选。选人走 UserPicker，不再裸输文本框 */
  userId: 0,
  amount: 1000,
  reason: '',
  /** 设计稿二次确认：已核对用户与数量，本次发放不可撤销（弹窗内勾选后才可提交） */
  confirmed: false,
  /** 本次发放的幂等键：打开弹窗时生成，网络重试复用，避免重复发钱 */
  requestNo: '',
})
/** 已选用户（用于提交前二次确认「是不是这个人」） */
const grantUser = ref<LoveUserBrief | null>(null)

function newRequestNo(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
}

function openGrant(): void {
  /*
   * 预填只在筛选词是纯数字时生效：
   * 运营常常先用昵称搜过列表再点发放，直接把「张三」塞进用户 ID 框，
   * 提交时 Number('张三') = NaN，只会得到一句莫名其妙的「请填写用户 ID」。
   */
  const kw = userFilter.value.trim()
  grantForm.userId = /^\d{1,12}$/.test(kw) ? Number(kw) : 0
  grantUser.value = null
  grantForm.amount = 1000
  grantForm.reason = ''
  grantForm.confirmed = false
  grantForm.requestNo = newRequestNo()
  grantVisible.value = true
}

async function submitGrant(): Promise<void> {
  const userId = Number(grantForm.userId || 0)
  const amount = Number(grantForm.amount)
  if (!userId) {
    ElMessage.warning('请选择要发放的用户')
    return
  }
  if (!Number.isInteger(amount) || amount <= 0) {
    ElMessage.warning('发放数量必须是正整数')
    return
  }
  if (!grantForm.reason.trim()) {
    ElMessage.warning('请填写发放原因')
    return
  }
  if (!grantForm.confirmed) {
    ElMessage.warning('请先勾选「已核对用户与数量，本次发放不可撤销」')
    return
  }
  /*
   * 二次确认：发放只增不减，发错人只能靠账目冲正。
   * 提示里必须带昵称 —— 只显示 ID 等于没让人确认。
   */
  const who = grantUser.value && grantUser.value.nickname
    ? `${grantUser.value.nickname}（ID ${userId}）`
    : `ID ${userId}`
  try {
    await ElMessageBox.confirm(
      `确认向「${who}」发放 ${amount} 爱心值？\n\n原因：${grantForm.reason.trim()}\n\n发放后不可撤回，如需扣减请走退款回收或账目冲正。`,
      '确认发放',
      { confirmButtonText: '确认发放', cancelButtonText: '再核一下', type: 'warning' },
    )
  } catch {
    return
  }
  grantSaving.value = true
  try {
    const res = await loveApi.grant({
      userId,
      amount,
      reason: grantForm.reason.trim(),
      requestNo: grantForm.requestNo,
    })
    ElMessage.success(
      `已向 ${res.nickname || who} 发放 ${res.amount} 爱心值，当前余额 ${res.balance}`,
    )
    grantVisible.value = false
    userFilter.value = String(userId)
    await load()
  } finally {
    grantSaving.value = false
  }
}

/* ---------------- 透支追偿登记（P1 T3.5，仅超管 fund:risk:dispose） ---------------- */

const canRecover = computed(() => userStore.hasPerm(PERM.FUND_RISK_DISPOSE))
const recoveryVisible = ref(false)
const recoverySaving = ref(false)
const recoveryForm = reactive({
  userId: 0,
  nickname: '',
  balance: 0,
  note: '',
  /** 幂等键：打开弹窗时生成，网络重试复用，避免重复登记 */
  requestId: '',
})

function openRecovery(row: OverdraftAccount): void {
  recoveryForm.userId = row.userId
  recoveryForm.nickname = row.nickname || '未设昵称'
  recoveryForm.balance = row.balance
  recoveryForm.note = ''
  recoveryForm.requestId = newRequestNo()
  recoveryVisible.value = true
}

async function submitRecovery(): Promise<void> {
  if (!recoveryForm.note.trim()) {
    ElMessage.warning('请填写追偿说明（联系方式 / 约定还款时间）')
    return
  }
  recoverySaving.value = true
  try {
    const res = await loveApi.overdraftRecovery({
      userId: recoveryForm.userId,
      note: recoveryForm.note.trim(),
      requestId: recoveryForm.requestId,
    })
    ElMessage.success(res.duplicated ? '该笔追偿已登记过，本次为幂等重试' : '追偿登记完成，已推送运营消息')
    recoveryVisible.value = false
    await loadRefund()
  } finally {
    recoverySaving.value = false
  }
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <!-- 标题行（A13）：独立页头 + 单位口径说明 -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">爱心值台账</div>
        <div class="ph-sub">爱心值账户 / 流水总台账 · 账实校验 · 运营发放（超管）与透支追偿</div>
      </div>
      <div class="ph-actions">
        <span class="unit-tag">单位：爱心值个数，不经元换算</span>
      </div>
    </div>

    <!-- 1. 顶部账实校验：5 列 KPI（账户数/流水笔数/合计余额/累计发放消耗/校验结果） -->
    <div class="verify-grid">
      <div class="verify-item">
        <div class="vk">① 账户数</div>
        <div class="vv">{{ check?.accounts ?? 0 }}<small>户</small></div>
        <div class="vh">已开通爱心值账户</div>
      </div>
      <div class="verify-item">
        <div class="vk">② 流水笔数</div>
        <div class="vv">{{ check?.transactions ?? 0 }}<small>笔</small></div>
        <div class="vh">含发放 / 消耗 / 回滚全量</div>
      </div>
      <div class="verify-item">
        <div class="vk">③ 合计余额</div>
        <div class="vv">{{ check?.totalBalance ?? 0 }}<small>个</small></div>
        <div class="vh">全部账户余额合计</div>
      </div>
      <div class="verify-item">
        <div class="vk">④ 累计发放消耗</div>
        <div class="vv">{{ (check?.totalIn ?? 0) + (check?.totalOut ?? 0) }}<small>个</small></div>
        <div class="vh">发放 + 消耗 双向累计</div>
      </div>
      <div class="verify-item">
        <div class="vk">⑤ 校验结果</div>
        <div class="vv">
          <template v-if="check">
            <span :class="check.balanced ? 'ok' : 'bad'">
              {{ check.balanced ? '相符' : `${check.mismatch.length} 不平户` }}
            </span>
          </template>
          <template v-else>—</template>
        </div>
        <div class="vh">
          <StatusBadge :tone="check?.balanced === false ? 'r' : 'g'" :text="check?.balanced === false ? '账实不平' : '账实相符'" />
        </div>
      </div>
    </div>

    <!-- 账实不平：内嵌不平账户明细表（服务端 mismatch，含差额 = 余额 − 流水净额） -->
    <PanelCard v-if="check && !check.balanced" title="不平账户明细" subtitle="校验不平 · 可逐户核查流水后重跑校验">
      <template #extra>
        <el-button size="small" :loading="checking" @click="rerunCheck">重跑校验</el-button>
      </template>
      <el-table :data="check.mismatch" size="small" class="plain-table">
        <el-table-column label="用户" min-width="120">
          <template #default="{ row }">
            <div class="user-cell"><span class="user-name">ID {{ row.userId }}</span></div>
          </template>
        </el-table-column>
        <el-table-column label="账户余额" min-width="100">
          <template #default="{ row }"><b class="love-num">{{ row.balance }}</b> 个</template>
        </el-table-column>
        <el-table-column label="流水合计" min-width="120">
          <template #default="{ row }">
            <span class="love-num">{{ Number(row.flowIn) - Number(row.flowOut) }}</span> 个
          </template>
        </el-table-column>
        <el-table-column label="差额" min-width="100">
          <template #default="{ row }">
            <span class="diff-num" :class="Number(row.balance) - (Number(row.flowIn) - Number(row.flowOut)) >= 0 ? 'pos' : 'neg'">
              {{ Number(row.balance) - (Number(row.flowIn) - Number(row.flowOut)) >= 0 ? '+' : '' }}{{ Number(row.balance) - (Number(row.flowIn) - Number(row.flowOut)) }}
            </span> 个
          </template>
        </el-table-column>
        <el-table-column label="说明" min-width="220" prop="reason" show-overflow-tooltip />
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }">
            <!-- QA 严重项：此前跳转不重置 txPageNum，从不平账户明细（第 3 页）点进来会停在第 3 页显示空列表 -->
            <el-button link type="primary" @click="userFilter = String(row.userId); tab = 'txs'; txPageNum = 1; loadTxs()">查看流水</el-button>
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="tab" :options="tabs" @update:model-value="load" />
        <FilterTabs v-if="tab === 'txs'" v-model="typeFilter" :options="typeTabs" @update:model-value="loadTxs" />
        <el-input
          v-model="userFilter"
          placeholder="搜索用户昵称 / 用户 ID"
          clearable
          class="w-search"
          @keyup.enter="load"
          @clear="load"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <div class="spacer" />
        <el-button type="primary" @click="load">查询</el-button>
        <el-button v-if="canGrant" type="primary" @click="openGrant">+ 发放爱心值</el-button>
      </div>

      <!-- 账户 -->
      <el-table v-if="tab === 'accounts'" v-loading="loading" :data="accounts" empty-text="暂无账户" style="width: 100%">
        <el-table-column label="用户" min-width="160">
          <template #default="{ row }">
            <div class="user-cell">
              <span class="user-name">{{ row.nickname || '未设昵称' }}</span>
              <CopyText :value="row.userId" label="用户 ID" class="text-dim user-id">ID {{ row.userId }}</CopyText>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="余额（个）" min-width="110">
          <template #default="{ row }"><b class="love-num">{{ row.balance }}</b></template>
        </el-table-column>
        <el-table-column label="可换零钱" min-width="110">
          <template #default="{ row }">
            <!-- 服务端只下发个数，不下发该账户汇率；此处按个数展示，不伪造折算金额 -->
            <span v-if="row.exchangeableBalance <= 0" class="gift-only">仅可捐赠</span>
            <span v-else><b class="love-num">{{ row.exchangeableBalance }}</b> <span class="text-dim">个</span></span>
          </template>
        </el-table-column>
        <el-table-column label="累计发放消耗" min-width="110">
          <template #default="{ row }">{{ Number(row.totalIn) + Number(row.totalOut) }} 个</template>
        </el-table-column>
        <el-table-column label="恒等式" min-width="140">
          <template #default="{ row }">
            <StatusBadge :tone="row.balanced ? 'g' : 'r'" :text="row.balanced ? '余额 = 可换 + 可捐' : '不平'" />
          </template>
        </el-table-column>
        <el-table-column label="开通时间" min-width="150" prop="createTime" />
        <el-table-column label="最近变动" min-width="150" prop="updateTime" />
      </el-table>
      <Pager
        v-if="tab === 'accounts'"
        v-model:page-num="accPageNum"
        :total="accTotal"
        :page-size="20"
        unit="个账户"
        @update:page-num="loadAccounts"
      />

      <!-- 流水 -->
      <el-table v-else v-loading="loading" :data="txs" empty-text="暂无流水" style="width: 100%">
        <el-table-column label="流水号" min-width="80" prop="id" />
        <el-table-column label="用户" min-width="160">
          <template #default="{ row }">
            <div class="user-cell">
              <span class="user-name">{{ row.nickname || '未设昵称' }}</span>
              <CopyText :value="row.userId" label="用户 ID" class="text-dim user-id">ID {{ row.userId }}</CopyText>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="类型" min-width="110">
          <template #default="{ row }">{{ row.typeText || LOVE_TX_TYPE[row.type] || row.type }}</template>
        </el-table-column>
        <el-table-column label="方向" min-width="70">
          <template #default="{ row }">
            <StatusBadge :tone="txTone(Number(row.direction) === 1 ? 1 : -1)" :text="row.directionText" />
          </template>
        </el-table-column>
        <el-table-column label="爱心值" min-width="100">
          <template #default="{ row }">
            <!--
              正负号只由 direction 决定（问题8）：
              「每日暖心」是收入（direction=1），必须显示 +X。
              优先用服务端下发的 sign / amountText，字段缺失时按 Number(direction) 兜底 ——
              老数据 direction 可能是字符串 '1'，用 === 1 会恒为 false 把收入显示成减号。
            -->
            <span class="love-num" :class="txTone(Number(row.direction) === 1 ? 1 : -1) === 'g' ? 'in' : 'out'">
              <!-- 符号与服务端 txView 保持同一字符（'+' / '-'），别用 U+2212 减号，否则和流水导出对不上 -->
              {{ row.sign ?? (Number(row.direction) === 1 ? '+' : '-') }}{{ row.amount }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="变动后余额" min-width="100" prop="balanceAfter" />
        <el-table-column label="换算基数" min-width="100">
          <template #default="{ row }"><span class="price"><i>¥</i>{{ row.baseText ?? fen2yuan(row.baseFen) }}</span></template>
        </el-table-column>
        <el-table-column label="汇率" min-width="70" prop="loveRate" />
        <el-table-column label="关联单号" min-width="150" prop="refNo" />
        <el-table-column label="时间" min-width="150" prop="createTime" />
      </el-table>
      <Pager
        v-if="tab === 'txs'"
        v-model:page-num="txPageNum"
        :total="txTotal"
        :page-size="20"
        unit="笔流水"
        @update:page-num="loadTxs"
      />

      <!-- 退款回滚（P1 T3.5）：回收流水 + 透支户，两个视角上下分块 -->
      <template v-else-if="tab === 'refund'">
        <div class="refund-kpi">
          <div class="rkpi">
            <div class="v">{{ refundSummary.refundCount }}</div>
            <div class="k">退款回收笔数</div>
          </div>
          <div class="rkpi">
            <div class="v">{{ refundSummary.refundLove }}</div>
            <div class="k">已回收爱心值（个）</div>
          </div>
          <div class="rkpi">
            <div class="v" :class="refundSummary.overdraftCount > 0 ? 'bad' : ''">{{ refundSummary.overdraftCount }}</div>
            <div class="k">透支户（待追偿）</div>
          </div>
        </div>

        <div class="refund-block">
          <div class="block-hd">退款回收流水
            <span class="block-sub">退款后按单逐笔回收的爱心值，关联原订单号</span>
          </div>
          <el-table v-loading="refundLoading" :data="refunds" empty-text="暂无退款回收流水" style="width: 100%">
            <el-table-column label="流水号" min-width="80" prop="id" />
            <el-table-column label="用户" min-width="160">
              <template #default="{ row }">
                <div class="user-cell">
                  <span class="user-name">{{ row.nickname || '未设昵称' }}</span>
                  <CopyText :value="row.userId" label="用户 ID" class="text-dim user-id">ID {{ row.userId }}</CopyText>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="类型" min-width="100" prop="typeText" />
            <el-table-column label="回收爱心值" min-width="110">
              <template #default="{ row }">
                <!-- 回收是支出：direction 由服务端定，符号同流水页口径（'+'/'-'） -->
                <span class="love-num out">−{{ row.amount }}</span>
              </template>
            </el-table-column>
            <el-table-column label="回收后余额" min-width="110">
              <template #default="{ row }">
                <!-- 负数即透支，标红提醒：这笔回收把账户扣穿了 -->
                <span :class="Number(row.balanceAfter) < 0 ? 'overdraft' : ''">{{ row.balanceAfter }}</span>
              </template>
            </el-table-column>
            <el-table-column label="原订单号" min-width="150" prop="orderNo" />
            <el-table-column label="时间" min-width="150" prop="createTime" />
          </el-table>
          <Pager
            v-model:page-num="refundPageNum"
            :total="refundTotal"
            :page-size="20"
            unit="笔回收流水"
            @update:page-num="loadRefund"
          />
        </div>

        <div class="refund-block">
          <div class="block-hd">透支户清单
            <span class="block-sub">余额被退款回收扣成负数的账户，消费/捐赠已被冻结，需登记追偿</span>
          </div>
          <el-table v-loading="refundLoading" :data="overdrafts" empty-text="当前无透支户" style="width: 100%">
            <el-table-column label="用户" min-width="160">
              <template #default="{ row }">
                <div class="user-cell">
                  <span class="user-name">{{ row.nickname || '未设昵称' }}</span>
                  <CopyText :value="row.userId" label="用户 ID" class="text-dim user-id">ID {{ row.userId }}</CopyText>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="透支金额" min-width="110">
              <template #default="{ row }"><b class="overdraft">{{ row.balance }}</b></template>
            </el-table-column>
            <el-table-column label="累计入 / 出" min-width="110">
              <template #default="{ row }">{{ row.totalIn }} / {{ row.totalOut }}</template>
            </el-table-column>
            <el-table-column label="冻结旗标" min-width="90">
              <template #default="{ row }">
                <StatusBadge :tone="row.overdraft ? 'r' : 'n'" :text="row.overdraft ? '冻结中' : '未冻结'" />
              </template>
            </el-table-column>
            <el-table-column label="最近一笔回收" min-width="150">
              <template #default="{ row }">
                <span v-if="row.lastReverseTime">{{ row.lastOrderNo }} · {{ row.lastReverseTime }}</span>
                <span v-else class="text-dim">-</span>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="120" fixed="right">
              <template #default="{ row }">
                <el-button v-perm="PERM.FUND_RISK_DISPOSE" link type="primary" @click="openRecovery(row)">
                  登记追偿
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </template>
    </PanelCard>

    <el-dialog v-model="grantVisible" title="发放爱心值（测试 / 客服补偿）" width="460px">
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="仅超级管理员可操作，只增不减"
        description="发放计入可兑爱心值，可用于换零钱和捐赠；同时写入爱心值流水与操作日志。需要扣减时请走退款回收或账目冲正。"
        style="margin-bottom: 14px"
      />
      <el-form label-width="88px">
        <el-form-item label="用户" required>
          <UserPicker
            v-model="grantForm.userId"
            placeholder="搜索昵称，或直接输入小程序用户 ID"
            @change="grantUser = $event"
          />
        </el-form-item>
        <el-form-item label="发放数量" required>
          <el-input-number v-model="grantForm.amount" :min="1" :max="100000" :step="100" style="width: 100%" />
        </el-form-item>
        <el-form-item label="发放原因" required>
          <el-input v-model="grantForm.reason" maxlength="100" show-word-limit placeholder="例如：助残日活动暖心补贴（将记入操作日志）" />
        </el-form-item>
        <el-form-item label="二次确认">
          <el-checkbox v-model="grantForm.confirmed">已核对用户与数量，本次发放不可撤销</el-checkbox>
        </el-form-item>
      </el-form>
      <div class="form-tip">幂等控制：同一请求重复提交不会重复入账。</div>
      <template #footer>
        <el-button @click="grantVisible = false">取消</el-button>
        <el-button type="primary" :loading="grantSaving" @click="submitGrant">确认发放</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="recoveryVisible" title="登记透支追偿" width="460px">
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="仅超级管理员可登记；同一 requestId 只登记一次（幂等）"
        description="追偿是登记动作：平台不代扣用户资产，登记后运营按说明线下联系用户还款，还款到账后由客服在台账销账。"
        style="margin-bottom: 14px"
      />
      <el-form label-width="88px">
        <el-form-item label="用户">
          <div>{{ recoveryForm.nickname }}（ID {{ recoveryForm.userId }}）</div>
          <div class="form-tip">当前透支 {{ recoveryForm.balance }} 爱心值，消费与捐赠已被冻结</div>
        </el-form-item>
        <el-form-item label="追偿说明" required>
          <el-input
            v-model="recoveryForm.note"
            type="textarea"
            :rows="3"
            maxlength="200"
            show-word-limit
            placeholder="例如：已电话联系，约定 3 个工作日内补还"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="recoveryVisible = false">取消</el-button>
        <el-button type="primary" :loading="recoverySaving" @click="submitRecovery">确认登记</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
/* 标题行单位口径 tag */
.unit-tag {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  background: var(--blue-100);
  color: var(--blue);
  font-size: var(--fs-xs);
  white-space: nowrap;
}

/* A13 顶部 5 列校验卡 */
.verify-grid {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 16px;

  .verify-item {
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    padding: 14px 16px;
    min-width: 0;
  }

  .vk {
    font-size: var(--fs-xs);
    color: var(--ink-2);
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .vv {
    margin-top: 8px;
    font-family: var(--font-serif);
    font-size: var(--fs-num);
    font-weight: var(--fw-bold);
    font-variant-numeric: tabular-nums lining-nums;
    color: var(--ink);
    line-height: 1.15;

    small {
      font-family: var(--font-sans);
      font-size: var(--fs-xs);
      font-weight: var(--fw-regular);
      color: var(--ink-3);
      margin-left: 4px;
    }

    .ok { color: var(--green-700); font-size: var(--fs-xl); }
    .bad { color: var(--red); font-size: var(--fs-xl); }
  }

  .vh {
    margin-top: 6px;
    font-size: var(--fs-xs);
    color: var(--ink-3);
    display: flex;
    align-items: center;
    gap: 4px;
  }
}

.diff-num {
  font-family: var(--font-serif);
  font-weight: var(--fw-bold);
  font-variant-numeric: tabular-nums;

  &.pos { color: var(--red); }
  &.neg { color: var(--amber-600); }
}

.plain-table {
  :deep(th.el-table__cell) { background: var(--bg) !important; }
}

.w-search {
  width: 220px;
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

.love-num {
  font-family: var(--font-serif);
  font-weight: var(--fw-bold);
  font-variant-numeric: tabular-nums lining-nums;

  &.in {
    color: var(--green-700);
  }

  &.out {
    color: var(--amber-600);
  }
}

/* 仅可捐赠橙标：签到积分不可换零钱 */
.gift-only {
  color: var(--amber-600);
  font-weight: var(--fw-bold);
  background: var(--amber-100);
  border-radius: var(--radius-sm);
  padding: 2px 8px;
  font-size: var(--fs-xs);
}

.price {
  i {
    font-style: normal;
    font-size: 12px;
    margin-right: 1px;
  }
}

.text-dim {
  color: var(--ink-3);
}

/* 用户列：昵称在上、ID 在下，运营一眼能对上「哪个人」而不只是编号 */
.user-cell {
  display: flex;
  flex-direction: column;
  line-height: 1.35;

  .user-name {
    font-weight: 500;
  }

  .user-id {
    font-size: 12px;
  }
}

.form-tip {
  margin-top: 4px;
  font-size: 12px;
  color: var(--ink-3);
  line-height: 1.5;
}

/* ---------------- 退款回滚 Tab ---------------- */

.refund-kpi {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 16px;
  padding: 16px;
  border-bottom: 1px solid var(--line);
}

.rkpi {
  .v {
    font-family: var(--font-serif);
    font-size: var(--fs-num);
    font-weight: var(--fw-bold);
    font-variant-numeric: tabular-nums lining-nums;
    color: var(--ink);
  }

  .k {
    margin-top: 4px;
    font-size: var(--fs-xs);
    color: var(--ink-3);
  }

  .bad {
    color: var(--red);
  }
}

.refund-block {
  padding: 14px 16px 8px;

  .block-hd {
    font-weight: 600;
    margin-bottom: 10px;
  }

  .block-sub {
    margin-left: 10px;
    font-weight: 400;
    font-size: 12px;
    color: var(--ink-3);
  }
}

.overdraft {
  color: var(--red);
}
</style>
