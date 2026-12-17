<script setup lang="ts">
/**
 * 自捐拦截复核（P1 T3.2）：商家自捐拦截事件的复核台。
 *
 * 数据来源：GET /admin/risk/events（fund:risk:view）；复核写动作：
 * POST /admin/risk/event/review（fund:risk:dispose，仅超管）。
 * 复核语义：同方向重复提交 = 幂等重试（返回 duplicated）；反方向翻案 40908。
 */
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { loveApi, type RiskEventItem } from '@/api/love'
import { useUserStore } from '@/store/user'
import { PERM } from '@/config/constants'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'
import CopyText from '@/components/CopyText.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'
import KpiCard from '@/components/KpiCard.vue'

const loading = ref(false)
const events = ref<RiskEventItem[]>([])
const total = ref(0)
const pageNum = ref(1)

/** 拦截规则下拉：与服务端 SELF_DONATION_* 命名同源，不在这里猜新规则 */
const ruleOptions = [
  { value: '', label: '全部规则' },
  { value: 'SELF_DONATION_DIRECT', label: '店主直绑' },
  { value: 'SELF_DONATION_DELEGATE', label: '家人代管' },
  { value: 'SELF_DONATION_SHOP_OWNER', label: '店铺挂靠' },
]

const statusTabs = computed(() => [
  { key: 'all', name: '全部', count: statusCounts.value.all },
  { key: '0', name: '待复核', count: statusCounts.value['0'], danger: true },
  { key: '1', name: '已确认违规', count: statusCounts.value['1'] },
  { key: '2', name: '已误报放行', count: statusCounts.value['2'] },
])

const statusTab = ref('all')
const ruleFilter = ref('')
const userIdFilter = ref('')

/** KPI：待复核数 / 事件总数（服务端分页 total，不拿当前页冒充全量） */
const pendingCount = ref(0)
const eventTotal = ref(0)
const statusCounts = ref<Record<string, number>>({ all: 0, '0': 0, '1': 0, '2': 0 })

const loadGuard = createLoadGuard()

/** 查询：用户 ID 必须是数字，否则 Number() 得 NaN，序列化后服务端全部不匹配、列表静默清空 */
function search(): void {
  const raw = userIdFilter.value.trim()
  if (raw && !/^\d+$/.test(raw)) {
    ElMessage.warning('用户 ID 必须是数字')
    return
  }
  pageNum.value = 1
  load()
}

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const params: Record<string, unknown> = { pageNum: pageNum.value, pageSize: 20 }
    if (ruleFilter.value) params.rule = ruleFilter.value
    if (userIdFilter.value.trim()) params.userId = Number(userIdFilter.value.trim())
    if (statusTab.value !== 'all') params.status = statusTab.value
    const [res, pend, all, c1, c2] = await Promise.all([
      loveApi.riskEvents(params),
      loveApi.riskEvents({ pageNum: 1, pageSize: 1, status: 0 }),
      loveApi.riskEvents({ pageNum: 1, pageSize: 1 }),
      loveApi.riskEvents({ pageNum: 1, pageSize: 1, status: 1 }),
      loveApi.riskEvents({ pageNum: 1, pageSize: 1, status: 2 }),
    ])
    if (!loadGuard.isLatest(my)) return
    events.value = res.list
    total.value = res.total
    pendingCount.value = pend.total
    eventTotal.value = all.total
    statusCounts.value = { all: all.total, '0': pend.total, '1': c1.total, '2': c2.total }
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

const userStore = useUserStore()
const canDispose = computed(() => userStore.hasPerm(PERM.FUND_RISK_DISPOSE))

function statusTone(status: number): 'r' | 'o' | 'n' {
  // QA 严重项：待复核(0)此前返回 'g'（绿），高优待办显示成正常态；应为橙 'o'
  // 确认违规=红、误报放行=灰（已结案）
  return status === 1 ? 'r' : status === 2 ? 'n' : 'o'
}

/** 命中规则徽标文案：与服务端 SELF_DONATION_* 同源，未知规则原样展示 */
function ruleText(rule: string): string {
  const found = ruleOptions.find((o) => o.value === rule)
  return found && found.value ? found.label : (rule || '未知规则')
}

/* ---------------- 复核弹窗 ---------------- */

const reviewVisible = ref(false)
const reviewSaving = ref(false)
const reviewForm = ref({
  id: 0,
  userId: 0,
  userNickname: '',
  rule: '',
  targetText: '',
  amount: 0,
  createTime: '',
  action: 'confirmed' as 'confirmed' | 'dismissed',
  note: '',
})

function openReview(row: RiskEventItem): void {
  const target = row.targetFarmerId
    ? `农户 #${row.targetFarmerId} ${row.targetFarmerName || ''}`
    : row.targetProjectId
      ? `项目 #${row.targetProjectId} ${row.targetProjectTitle || ''}`
      : '助残公益池'
  reviewForm.value = {
    id: row.id,
    userId: row.userId,
    userNickname: row.userNickname,
    rule: row.rule,
    targetText: target,
    amount: row.amount,
    createTime: row.createTime,
    action: 'confirmed',
    note: '',
  }
  reviewVisible.value = true
}

async function submitReview(): Promise<void> {
  const form = reviewForm.value
  // 误报放行必须写结论：否则运营在审计时无法自证「为什么这单不是违规」
  if (form.action === 'dismissed' && !form.note.trim()) {
    ElMessage.warning('误报放行必须填写复核说明')
    return
  }
  /*
   * QA 严重项：「确认违规」是审计定性动作、一经提交不可反悔（服务端 40908 拒反方向），
   * 此前点确认直接执行。误报放行不扣任何东西不加确认；确认违规先确认再提交。
   */
  if (form.action === 'confirmed') {
    try {
      await ElMessageBox.confirm(
        `确认将「${form.userNickname || '用户 ' + form.userId}」的自捐拦截定性为违规？\n一经提交不可反悔。`,
        '确认违规',
        { confirmButtonText: '确认', cancelButtonText: '再核一下', type: 'warning' },
      )
    } catch {
      return // 用户取消
    }
  }
  reviewSaving.value = true
  try {
    const res = await loveApi.reviewRiskEvent({
      id: form.id,
      action: form.action,
      note: form.note.trim(),
    })
    ElMessage.success(res.duplicated ? '该事件已复核过，本次为幂等重试' : '复核完成')
    reviewVisible.value = false
    pageNum.value = 1
    await load()
  } catch (err) {
    /*
     * 40908（反方向翻案/已复核）：请求层已按现有错误模式 toast，
     * 这里不再重复提示，直接刷新列表让运营看到服务端权威状态。
     */
    await load()
  } finally {
    reviewSaving.value = false
  }
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <!-- 标题行（A17） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">自捐拦截复核</div>
        <div class="ph-sub">商家自捐拦截事件复核台 · 确认违规 / 误报放行（定性是审计结论，改判受服务端校验约束）</div>
      </div>
      <div class="ph-actions">
        <span class="rule-tag">拦截规则：店主直绑 / 家人代管 / 店铺挂靠</span>
      </div>
    </div>

    <!-- 2 KPI：待复核数 / 事件总数 -->
    <div class="kpi-pair">
      <KpiCard label="待复核数" :value="pendingCount" unit="起" icon="Warning" icon-bg="#d97706" delta-text="需在复核台逐起定性" />
      <KpiCard label="事件总数" :value="eventTotal" unit="起" icon="Tickets" icon-bg="#2e6b4a" delta-text="本月自捐拦截全量事件" />
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="statusTab" :options="statusTabs" @update:model-value="() => { pageNum = 1; load() }" />
        <el-select v-model="ruleFilter" class="w-rule" clearable>
          <el-option v-for="opt in ruleOptions" :key="opt.value" :value="opt.value" :label="opt.label" />
        </el-select>
        <el-input
          v-model="userIdFilter"
          placeholder="用户 ID（精确匹配）"
          clearable
          class="w-user"
          @keyup.enter="search"
          @clear="search"
        />
        <div class="spacer" />
        <el-button type="primary" @click="search">查询</el-button>
      </div>

      <el-table v-loading="loading" :data="events" empty-text="暂无拦截事件" class="plain-table">
        <el-table-column label="事件 ID" width="130">
          <template #default="{ row }"><span class="mono">RE{{ row.id }}</span></template>
        </el-table-column>
        <el-table-column label="用户" min-width="150">
          <template #default="{ row }">
            <div class="user-cell">
              <span class="user-name">{{ row.userNickname || '未设昵称' }}</span>
              <CopyText :value="row.userId" label="用户 ID" class="text-dim user-id">ID {{ row.userId }}</CopyText>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="命中规则" width="120">
          <template #default="{ row }"><StatusBadge tone="o" :text="ruleText(row.rule)" /></template>
        </el-table-column>
        <el-table-column label="目标" min-width="170">
          <template #default="{ row }">
            <span v-if="row.targetFarmerId">农户 #{{ row.targetFarmerId }} {{ row.targetFarmerName }}</span>
            <span v-else-if="row.targetProjectId">项目 #{{ row.targetProjectId }} {{ row.targetProjectTitle }}</span>
            <span v-else class="text-dim">助残公益池</span>
          </template>
        </el-table-column>
        <el-table-column label="尝试个数" width="100">
          <template #default="{ row }">
            <span :class="row.amount > 0 ? '' : 'text-dim'">{{ row.amount > 0 ? row.amount : '未知' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="拦截时间" min-width="160" prop="createTime" />
        <el-table-column label="复核状态" width="100">
          <template #default="{ row }">
            <StatusBadge :tone="statusTone(Number(row.status))" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="复核人 / 时间" min-width="180">
          <template #default="{ row }">
            <span v-if="row.reviewTime">{{ row.reviewAdminName || '-' }} · {{ row.reviewTime }}</span>
            <span v-else class="text-dim">-</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="130" fixed="right">
          <template #default="{ row }">
            <el-button
              v-perm="PERM.FUND_RISK_DISPOSE"
              link
              type="primary"
              :disabled="Number(row.status) !== 0"
              @click="openReview(row)"
            >
              {{ Number(row.status) === 1 ? '已确认' : Number(row.status) === 2 ? '已放行' : '复核' }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>
      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="20"
        unit="条事件"
        @update:page-num="load"
      />
    </PanelCard>

    <el-dialog v-model="reviewVisible" title="复核拦截事件" width="520px">
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="定性是审计结论：确认违规与误报放行一经提交不可反悔；反方向改判将被服务端拒绝（40908），请一次核对后提交。"
        style="margin-bottom: 14px"
      />
      <el-descriptions :column="1" border size="small" class="desc">
        <el-descriptions-item label="事件 ID"><span class="mono">RE{{ reviewForm.id }}</span></el-descriptions-item>
        <el-descriptions-item label="用户">{{ reviewForm.userNickname || '未设昵称' }}（ID {{ reviewForm.userId }}）</el-descriptions-item>
        <el-descriptions-item label="命中规则"><StatusBadge tone="o" :text="ruleText(reviewForm.rule)" /></el-descriptions-item>
        <el-descriptions-item label="自捐目标">{{ reviewForm.targetText || '—' }}</el-descriptions-item>
        <el-descriptions-item label="尝试个数">{{ reviewForm.amount }} 次（均已被拦截）</el-descriptions-item>
        <el-descriptions-item label="拦截时间">{{ reviewForm.createTime }}</el-descriptions-item>
      </el-descriptions>
      <el-form label-width="88px">
        <el-form-item label="复核结论">
          <el-radio-group v-model="reviewForm.action">
            <el-radio value="confirmed">确认违规</el-radio>
            <el-radio value="dismissed">误报放行</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="复核说明" required>
          <el-input
            v-model="reviewForm.note"
            type="textarea"
            :rows="3"
            maxlength="200"
            show-word-limit
            :placeholder="reviewForm.action === 'dismissed' ? '误报放行必填（如：家人代管误操作，已电话确认）' : '选填'"
          />
          <div class="risk-hint">选择「误报放行」时说明必填，否则提交将被拦截。</div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="reviewVisible = false">取消</el-button>
        <el-button type="primary" :loading="reviewSaving" @click="submitReview">确认复核</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.rule-tag {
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

.kpi-pair {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 16px;
}

.w-rule { width: 170px; }
.w-user { width: 180px; }

.plain-table :deep(th.el-table__cell) { background: var(--bg) !important; }

.mono { font-family: var(--font-serif); }

.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);

  .spacer { flex: 1; }
}

.desc { margin-bottom: 14px; }

.risk-hint {
  margin-top: 6px;
  font-size: var(--fs-xs);
  color: var(--red);
  font-weight: var(--fw-medium);
}

.text-dim { color: var(--ink-3); }

.user-cell {
  display: flex;
  flex-direction: column;
  line-height: 1.35;

  .user-name { font-weight: var(--fw-medium); }
  .user-id { font-size: var(--fs-xs); }
}
</style>
