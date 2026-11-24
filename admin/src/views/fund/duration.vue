<script setup lang="ts">
/**
 * 公益时长台账（2026-11-12 新口径）
 *
 * 获得方式：
 *   1. 购物自动发放 —— 订单确认收货后，商品实付每满 ¥10 得 1 小时（系统入账）；
 *   2. 运营发放 —— 本页「发放公益时长」，必须填写原因。
 * 退款会生成一条出账记录冲回该单已发放的时长。
 *
 * 历史爱心值兑换单保留审核入口（仅 status=0 可处理）：
 *   通过 = 扣爱心值 + 发编号；拒绝不扣。新口径下不再产生兑换申请。
 * 文案红线：对外叫「公益时长」，全站不出现「志愿」字样。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { loveApi, type DurationItem, type LoveUserBrief } from '@/api/love'
import { DURATION_STATUS, PERM } from '@/config/constants'
import { useUserStore } from '@/store/user'
import FilterTabs from '@/components/FilterTabs.vue'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import Pager from '@/components/Pager.vue'
import UserPicker from '@/components/UserPicker.vue'
import CopyText from '@/components/CopyText.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const userStore = useUserStore()
const canGrant = computed(() => userStore.hasPerm(PERM.FUND_DURATION_GRANT))

const loading = ref(false)
const list = ref<DurationItem[]>([])
const total = ref(0)
const pageNum = ref(1)
const status = ref<'all' | 0 | 1 | 2>('all')
const source = ref<'all' | 'order' | 'admin_grant' | 'order_refund' | 'love_exchange'>('all')
const keyword = ref(String(useRoute().query.keyword ?? ''))

const reviewDialog = reactive<{
  visible: boolean
  row: DurationItem | null
  action: 'pass' | 'reject'
  note: string
}>({ visible: false, row: null, action: 'pass', note: '' })
const reviewing = ref(false)

const grantDialog = reactive<{
  visible: boolean
  /** 已选用户 ID；0 = 未选。选人走 UserPicker，不再裸输文本框 */
  userId: number
  hours: number
  reason: string
  /** 本次发放的幂等键：打开弹窗时生成，重试期间保持不变，成功后随弹窗一起作废 */
  requestNo: string
}>({
  visible: false,
  userId: 0,
  hours: 1,
  reason: '',
  requestNo: '',
})
/** 已选用户（提交前二次确认「是不是这个人」） */
const grantUser = ref<LoveUserBrief | null>(null)
const granting = ref(false)

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await loveApi.durations({
      status: status.value === 'all' ? undefined : status.value,
      source: source.value === 'all' ? undefined : source.value,
      keyword: keyword.value.trim(),
      pageNum: pageNum.value,
      pageSize: 50,
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function onOpenReview(row: DurationItem): void {
  reviewDialog.row = row
  reviewDialog.action = 'pass'
  reviewDialog.note = ''
  reviewDialog.visible = true
}

async function onReview(): Promise<void> {
  const row = reviewDialog.row
  if (!row) return
  if (reviewDialog.action === 'reject' && !reviewDialog.note.trim()) {
    ElMessage.warning('拒绝时请填写原因（用户端可见）')
    return
  }
  reviewing.value = true
  try {
    const res = await loveApi.reviewDuration({
      id: row.id,
      action: reviewDialog.action,
      reviewNote: reviewDialog.note.trim() || undefined,
    })
    reviewDialog.visible = false
    if (res.status === 1) {
      ElMessage.success('已发放：' + res.code)
    } else {
      ElMessage.success('已拒绝，爱心值未扣减')
    }
    load()
  } finally {
    reviewing.value = false
  }
}

function onFilterChange(): void {
  pageNum.value = 1
  load()
}

function onRevokeHint(row: DurationItem): void {
  const isOut = Number(row.direction) === -1
  ElMessageBox.alert(
    '发放编号 ' + row.code + '，用户 ' + row.userId + (isOut ? ' 被收回 ' : ' 已获得 ') + row.hours +
      ' 小时公益时长（来源：' + row.sourceText + '）。' +
      (isOut
        ? '该记录为退款冲回，已从账户余额中扣减。'
        : '公益时长不能兑换现金，退款时平台会收回对应时长。'),
    isOut ? '收回详情' : '发放详情',
    { confirmButtonText: '知道了' },
  )
}

function newRequestNo(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
}

function openGrant(): void {
  grantDialog.userId = 0
  grantUser.value = null
  grantDialog.hours = 1
  grantDialog.reason = ''
  grantDialog.requestNo = newRequestNo()
  grantDialog.visible = true
}

async function submitGrant(): Promise<void> {
  const userId = Number(grantDialog.userId || 0)
  if (!Number.isInteger(userId) || userId <= 0) {
    ElMessage.warning('请选择要发放的用户')
    return
  }
  if (!Number.isInteger(grantDialog.hours) || grantDialog.hours <= 0) {
    ElMessage.warning('发放小时数必须是正整数')
    return
  }
  if (!grantDialog.reason.trim()) {
    ElMessage.warning('请填写发放原因')
    return
  }
  // 发放只增不减：提交前必须让运营再看一眼「发给谁」，只显示 ID 等于没确认
  const who = grantUser.value && grantUser.value.nickname
    ? `${grantUser.value.nickname}（ID ${userId}）`
    : `ID ${userId}`
  try {
    await ElMessageBox.confirm(
      `确认向「${who}」发放 ${grantDialog.hours} 小时公益时长？\n\n原因：${grantDialog.reason.trim()}\n\n发放后不可撤回。`,
      '确认发放',
      { confirmButtonText: '确认发放', cancelButtonText: '再核一下', type: 'warning' },
    )
  } catch {
    return
  }
  granting.value = true
  try {
    const res = await loveApi.grantDuration({
      userId,
      hours: grantDialog.hours,
      reason: grantDialog.reason.trim(),
      requestNo: grantDialog.requestNo,
    })
    grantDialog.visible = false
    ElMessage.success(
      `已向 ${res.nickname || who} 发放 ${res.hours} 小时，该用户当前共 ${res.balance} 小时`,
    )
    load()
  } finally {
    granting.value = false
  }
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <PanelCard title="公益时长台账">
      <template #extra>
        <span class="stat text-dim">共 {{ total }} 条</span>
        <el-input
          v-model="keyword" placeholder="发放编号 / 订单号 / 用户 ID / 昵称" clearable style="width: 260px"
          @keyup.enter="load" @clear="load"
        >
          <template #append>
            <el-button @click="load">搜索</el-button>
          </template>
        </el-input>
        <el-button v-if="canGrant" plain type="warning" @click="openGrant">发放公益时长</el-button>
      </template>

      <el-alert
        class="hint" type="info" :closable="false" show-icon
        title="购物确认收货后自动发放：商品实付每满 ¥10 得 1 小时（运费不计）；退款自动收回。运营也可在此直接发放，需填写原因。"
      />

      <FilterTabs
        v-model="source"
        class="tabs"
        :options="[
          { key: 'all', name: '全部来源' },
          { key: 'order', name: '购物获得' },
          { key: 'admin_grant', name: '平台发放' },
          { key: 'order_refund', name: '退款收回' },
          { key: 'love_exchange', name: '历史兑换' },
        ]"
        @update:model-value="onFilterChange"
      />
      <FilterTabs
        v-model="status"
        class="tabs"
        :options="[
          { key: 'all', name: '全部状态' },
          { key: 0, name: '待审核（历史）' },
          { key: 1, name: '已发放' },
          { key: 2, name: '已拒绝' },
        ]"
        @update:model-value="onFilterChange"
      />

      <el-table v-loading="loading" :data="list" class="table">
        <template #empty>
          <el-empty
            description="还没有公益时长记录；用户确认收货后系统自动入账，或由运营在此发放"
            :image-size="70"
          />
        </template>
        <el-table-column label="用户" width="140">
          <template #default="{ row }">
            <div class="user-cell">
              <span class="user-name">{{ row.userName || '未设昵称' }}</span>
              <CopyText :value="row.userId" label="用户 ID" class="user-id">ID {{ row.userId }}</CopyText>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="来源" width="110">
          <template #default="{ row }">{{ row.sourceText }}</template>
        </el-table-column>
        <el-table-column label="变动" width="110">
          <template #default="{ row }">
            <span class="hours" :class="row.direction === 1 ? 'in' : 'out'">
              {{ row.direction === 1 ? '+' : '−' }}{{ row.hours }} 小时
            </span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <StatusBadge :tone="DURATION_STATUS[row.status]?.tone || 'n'" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="发放编号" min-width="170">
          <template #default="{ row }">
            <CopyText v-if="row.code" :value="row.code" label="发放编号" mono>{{ row.code }}</CopyText>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="关联单号" min-width="160">
          <template #default="{ row }">
            <CopyText v-if="row.refNo" :value="row.refNo" label="关联单号" mono>{{ row.refNo }}</CopyText>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="说明" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.remark || row.reviewNote || '—' }}
          </template>
        </el-table-column>
        <el-table-column label="时间" min-width="150" prop="createTime" />
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }">
            <el-button
              v-if="row.status === 0" v-perm="'fund:duration:edit'"
              type="primary" size="small"
              @click="onOpenReview(row)"
            >审核</el-button>
            <el-button
              v-else-if="row.status === 1" link type="primary" size="small"
              @click="onRevokeHint(row)"
            >详情</el-button>
            <span v-else class="text-dim">已结束</span>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="50"
        unit="条记录"
        @update:page-num="load"
      />
    </PanelCard>

    <!-- 运营发放 -->
    <el-dialog v-model="grantDialog.visible" title="发放公益时长" width="460px">
      <el-alert
        type="warning" :closable="false" show-icon
        title="只增不减，发放后不可撤回"
        description="发放会写入公益时长账本、操作日志，并给用户发送站内信；用户可在小程序「我的爱心 → 公益时长」查看。退款回收与未来服务兑换不走这里。"
        style="margin-bottom: 14px"
      />
      <el-form label-width="88px">
        <el-form-item label="用户" required>
          <UserPicker
            v-model="grantDialog.userId"
            placeholder="搜索昵称，或直接输入小程序用户 ID"
            @change="grantUser = $event"
          />
        </el-form-item>
        <el-form-item label="发放小时" required>
          <el-input-number v-model="grantDialog.hours" :min="1" :max="10000" :step="1" style="width: 100%" />
        </el-form-item>
        <el-form-item label="发放原因" required>
          <el-input
            v-model="grantDialog.reason" maxlength="200" show-word-limit
            placeholder="例如：公益活动回馈 / 客服补偿 / 活动奖励"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="grantDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="granting" @click="submitGrant">确认发放</el-button>
      </template>
    </el-dialog>

    <!-- 历史爱心值兑换单审核 -->
    <el-dialog
      v-model="reviewDialog.visible" title="审核历史公益时长兑换单" width="460px"
      @closed="reviewDialog.row = null"
    >
      <div v-if="reviewDialog.row" class="review-body">
        <div class="review-row">
          <span class="k">用户</span>
          <span>{{ reviewDialog.row.userName || '用户' }}（ID {{ reviewDialog.row.userId }}）</span>
        </div>
        <div class="review-row">
          <span class="k">兑换档位</span>
          <span>{{ reviewDialog.row.amount }} 爱心值 → {{ reviewDialog.row.hours }} 小时公益时长</span>
        </div>
        <div class="review-row">
          <span class="k">申请时间</span>
          <span>{{ reviewDialog.row.createTime }}</span>
        </div>
        <el-radio-group v-model="reviewDialog.action" class="review-actions">
          <el-radio value="pass">通过发放（扣 {{ reviewDialog.row.amount }} 爱心值 + 发编号）</el-radio>
          <el-radio value="reject">拒绝（不扣爱心值）</el-radio>
        </el-radio-group>
        <el-input
          v-model="reviewDialog.note" type="textarea" :rows="2" maxlength="128" show-word-limit
          :placeholder="reviewDialog.action === 'reject' ? '拒绝原因（必填，用户端可见）' : '备注（选填）'"
        />
        <el-alert
          class="review-hint" type="warning" :closable="false" show-icon
          title="仅历史爱心值兑换单需要审核；新口径下购物时长自动到账、运营发放即时生效。"
        />
      </div>
      <template #footer>
        <el-button @click="reviewDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="reviewing" @click="onReview">确认</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.stat { margin-right: 12px; font-size: 13px; }
.table { margin-top: 12px; }
.tabs { margin-top: 12px; }
.mono { font-family: Menlo, Consolas, monospace; }
.hours.in { color: var(--el-color-success); font-weight: 600; }
.hours.out { color: var(--el-color-danger); font-weight: 600; }
.review-body { display: flex; flex-direction: column; gap: 14px; }
.review-row { display: flex; gap: 14px; font-size: 14px; }
.review-row .k { color: var(--el-text-color-secondary); width: 70px; flex-shrink: 0; }
.review-actions { flex-direction: column; align-items: flex-start; gap: 10px; }
.review-hint { margin-top: 2px; }
.user-cell { display: flex; flex-direction: column; line-height: 1.25; }
.user-name { color: var(--el-text-color-primary); }
.user-id { color: var(--el-text-color-secondary); font-size: 12px; }
</style>
