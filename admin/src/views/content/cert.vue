<script setup lang="ts">
/**
 * 捐赠证书（A22 · 对齐第二套设计稿）
 *
 * 口径：一笔捐赠一张，refNo 幂等不重复颁发；编号 CERT-年份-序号，作废不删记录、不回收编号。
 * 业务红线：
 *  - 补发业务单号必填；同 refNo 重放 created=false 时必须提示「未重复颁发」；
 *  - 作废只置状态、写审计留痕（后端写操作日志 + 通知持有人）；作废原因默认「信息有误，重新颁发」；
 *  - 从捐赠台账跳转自动带参预填并 router.replace 清 query，防刷新重复弹窗；
 *  - FilterTabs 状态胶囊 + 搜索 + createLoadGuard/runLoad 保留。
 */
import { onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { certApi, type CertItem } from '@/api/content'
import { HONOR_CERT_STATUS, PERM } from '@/config/constants'
import FilterTabs from '@/components/FilterTabs.vue'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const route = useRoute()
const router = useRouter()

const loading = ref(false)
const list = ref<CertItem[]>([])
const total = ref(0)
const status = ref<'all' | 0 | 1>('all')
const keyword = ref('')
const pageNum = ref(1)
const pageSize = ref(20)

/** 从爱心捐赠台账跳转带入的上下文（D-11），仅用于弹窗提示 */
const prefilledFrom = ref('')

const issueDialog = reactive<{
  visible: boolean
  refNo: string
  userId: string
  holderName: string
  title: string
}>({ visible: false, refNo: '', userId: '', holderName: '', title: '' })

const revokeDialog = reactive<{ visible: boolean; row: CertItem | null; note: string }>({
  visible: false,
  row: null,
  note: '',
})
const issuing = ref(false)
const revoking = ref(false)

const statusTabs = [
  { key: 'all', name: '全部' },
  { key: 1, name: '有效' },
  { key: 0, name: '已作废' },
]

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await certApi.list({
      status: status.value === 'all' ? undefined : status.value,
      keyword: keyword.value.trim(),
      pageNum: pageNum.value,
      pageSize: pageSize.value,
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function reloadFirstPage(): void {
  pageNum.value = 1
  load()
}

function onStatus(key: string | number): void {
  status.value = key === 'all' ? 'all' : Number(key) as 0 | 1
  reloadFirstPage()
}

function onIssue(): void {
  issueDialog.refNo = ''
  issueDialog.userId = ''
  issueDialog.holderName = ''
  issueDialog.title = ''
  prefilledFrom.value = ''
  issueDialog.visible = true
}

/**
 * 从「爱心捐赠台账 → 补发证书」跳过来时自动带参并弹窗。
 * 打开后立即清掉 query，避免刷新页面又弹一次。
 */
function applyQueryPrefill(): void {
  const refNo = String(route.query.refNo ?? '').trim()
  if (!refNo) return
  const userId = String(route.query.userId ?? '').trim()
  issueDialog.refNo = refNo
  issueDialog.userId = /^\d+$/.test(userId) ? userId : ''
  issueDialog.holderName = ''
  issueDialog.title = ''
  prefilledFrom.value = String(route.query.from ?? '') === 'donation'
    ? '爱心捐赠台账'
    : '上一页'
  issueDialog.visible = true
  router.replace({ path: route.path, query: {} })
}

async function onIssueSubmit(): Promise<void> {
  if (!issueDialog.refNo.trim()) {
    ElMessage.warning('请填写业务单号（捐赠编号），同一编号只会发一张证书')
    return
  }
  if (!issueDialog.userId.trim() && !issueDialog.holderName.trim()) {
    ElMessage.warning('请填写持有人：用户 ID 或持有人名称至少填一个')
    return
  }
  issuing.value = true
  try {
    const res = await certApi.issue({
      type: 1,
      refNo: issueDialog.refNo.trim(),
      userId: issueDialog.userId.trim() ? Number(issueDialog.userId) : undefined,
      holderName: issueDialog.holderName.trim() || undefined,
      title: issueDialog.title.trim() || undefined,
    })
    issueDialog.visible = false
    const who = res.holderName ? '，持有人：' + res.holderName + (res.userId ? '（ID ' + res.userId + '）' : '') : ''
    ElMessage.success(
      res.created === false
        ? '该业务单号已发过证书，未重复颁发：' + res.certNo + who
        : '已补发：' + res.certNo + who
    )
    prefilledFrom.value = ''
    load()
  } finally {
    issuing.value = false
  }
}

function onOpenRevoke(row: CertItem): void {
  revokeDialog.row = row
  // 设计稿默认原因；运营可自行修改（后端审计留痕以实际提交为准）
  revokeDialog.note = '信息有误，重新颁发'
  revokeDialog.visible = true
}

async function onRevokeSubmit(): Promise<void> {
  const row = revokeDialog.row
  if (!row) return
  revoking.value = true
  try {
    await certApi.revoke({ id: row.id, revokeNote: revokeDialog.note.trim() || undefined })
    revokeDialog.visible = false
    ElMessage.success('已作废：' + row.certNo + '（记录保留、编号不回收）')
    load()
  } finally {
    revoking.value = false
  }
}

onMounted(function () {
  runLoad(load)
  applyQueryPrefill()
})
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">捐赠证书</div>
        <div class="ph-sub">捐赠证书台账 · 一笔捐赠一张，refNo 幂等不重复颁发，支持查看 / 补发 / 作废</div>
      </div>
      <div class="ph-actions">
        <span class="total-hint">共 {{ total }} 张</span>
        <el-button v-perm="PERM.CONTENT_CERT_EDIT" type="primary" @click="onIssue">
          <el-icon class="btn-ic"><Plus /></el-icon>补发证书
        </el-button>
        <el-input v-model="keyword" placeholder="证书编号 / 持有人 / 用户 ID" clearable class="w-search" @keyup.enter="reloadFirstPage" @clear="reloadFirstPage">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <el-alert
        class="hint" type="info" :closable="false" show-icon
        title="编号规则 CERT-年份-序号，按年递增、不回收复用；作废仅置状态，不删除记录、不回收编号；用户端证书样式与本页预览一致。"
      />

      <div class="filter-bar tool-row">
        <FilterTabs :model-value="status" :options="statusTabs" @update:model-value="onStatus" />
      </div>

      <el-table v-loading="loading" :data="list" class="cert-table" empty-text="还没有捐赠证书；用户捐出爱心值后会自动发证">
        <el-table-column label="证书编号" min-width="170">
          <template #default="{ row }"><span class="mono">{{ row.certNo }}</span></template>
        </el-table-column>
        <el-table-column label="持有人" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="cell-strong">{{ row.holderName }}</span>
            <div v-if="row.userId" class="sub">UID {{ row.userId }}</div>
          </template>
        </el-table-column>
        <el-table-column label="事由" min-width="170" show-overflow-tooltip prop="title" />
        <el-table-column label="捐赠金额" min-width="120">
          <template #default="{ row }">
            <span v-if="row.amountText" class="price"><i class="cny">¥</i>{{ row.amountText }}</span>
            <span v-else class="text-muted">—</span>
          </template>
        </el-table-column>
        <el-table-column label="爱心伙伴" min-width="110">
          <template #default="{ row }">
            <span v-if="row.partnerSeq">第 {{ row.partnerSeq }} 位</span>
            <span v-else class="text-muted">—</span>
          </template>
        </el-table-column>
        <el-table-column label="业务单号" min-width="170" show-overflow-tooltip>
          <template #default="{ row }"><span class="mono">{{ row.refNo || '—' }}</span></template>
        </el-table-column>
        <el-table-column label="状态" min-width="120">
          <template #default="{ row }">
            <StatusBadge :tone="HONOR_CERT_STATUS[row.status]?.tone || 'n'" :text="row.statusText" />
            <div v-if="row.status === 0 && row.revokeNote" class="fail-reason">{{ row.revokeNote }}</div>
          </template>
        </el-table-column>
        <el-table-column label="颁发时间" min-width="150" prop="issueTime" />
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }">
            <el-button
              v-if="row.status === 1" v-perm="PERM.CONTENT_CERT_EDIT"
              link type="danger" @click="onOpenRevoke(row)"
            >作废</el-button>
            <span v-else class="text-muted">—</span>
          </template>
        </el-table-column>
      </el-table>
      <Pager v-model:page-num="pageNum" :total="total" :page-size="pageSize" @update:page-num="load" />
    </PanelCard>

    <!-- 补发证书弹窗（支持从捐赠台账带参预填） -->
    <el-dialog v-model="issueDialog.visible" title="补发证书" width="520px">
      <div class="issue-body">
        <el-alert
          v-if="prefilledFrom" class="issue-hint" type="success" :closable="false" show-icon
          :title="`已从${prefilledFrom}带入捐赠编号与用户 ID，无需手抄；请核对后补发。`"
        />
        <div class="issue-row">
          <span class="k">业务单号</span>
          <el-input v-model="issueDialog.refNo" placeholder="捐赠编号（同一编号只会发一张证书）" />
        </div>
        <div class="issue-row">
          <span class="k">用户 ID</span>
          <el-input v-model="issueDialog.userId" placeholder="选填；填了自动取该用户昵称作持有人" />
        </div>
        <div class="issue-row">
          <span class="k">持有人</span>
          <el-input v-model="issueDialog.holderName" placeholder="无账号的持有人直接填名称" />
        </div>
        <div class="issue-row">
          <span class="k">事由</span>
          <el-input v-model="issueDialog.title" maxlength="64" placeholder="选填；默认「感谢您对助残公益事业的善意与支持」" />
        </div>
        <el-alert
          class="issue-hint" type="info" :closable="false" show-icon
          title="相同业务单号重复补发时，系统提示「未重复颁发」，不会生成重复证书。"
        />
      </div>
      <template #footer>
        <el-button @click="issueDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="issuing" @click="onIssueSubmit">确认补发</el-button>
      </template>
    </el-dialog>

    <!-- 作废证书弹窗（原因必填提示 + 不删记录不回收编号警告） -->
    <el-dialog v-model="revokeDialog.visible" title="作废证书" width="520px">
      <div v-if="revokeDialog.row" class="issue-body">
        <div class="issue-row">
          <span class="k">当前证书</span>
          <span class="mono">{{ revokeDialog.row.certNo }}</span>
          <span class="text-muted">· 持有人 {{ revokeDialog.row.holderName }} · 状态 {{ revokeDialog.row.statusText }}</span>
        </div>
        <div class="issue-row">
          <span class="k">作废原因</span>
          <el-input
            v-model="revokeDialog.note" type="textarea" :rows="2" maxlength="128" show-word-limit
            placeholder="默认「信息有误，重新颁发」，可自行修改；写入审计留痕"
          />
        </div>
        <el-alert
          class="issue-hint" type="warning" :closable="false" show-icon
          title="作废后不删除记录、不回收编号；用户端该证书将标记「已作废」，可为持有人重新补发新编号证书。"
        />
      </div>
      <template #footer>
        <el-button @click="revokeDialog.visible = false">取消</el-button>
        <el-button type="danger" :loading="revoking" @click="onRevokeSubmit">确认作废</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.total-hint { font-size: var(--fs-sm); color: var(--ink-2); white-space: nowrap; }
.btn-ic { margin-right: 4px; }
.w-search { width: 260px; }
.hint { margin-bottom: 0; }
.tool-row { border-bottom: 1px solid var(--line); }
.cert-table :deep(th.el-table__cell) { background: var(--bg) !important; }
.mono { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: var(--fs-sm); }
.cell-strong { font-weight: var(--fw-medium); font-size: var(--fs-sm); }
.sub { margin-top: 3px; font-size: var(--fs-xs); color: var(--ink-3); }
.fail-reason { margin-top: 4px; max-width: 160px; color: var(--red); font-size: var(--fs-xs); }
.issue-body { display: flex; flex-direction: column; gap: 14px; }
.issue-row { display: flex; gap: 10px; align-items: center; font-size: var(--fs-md); }
.issue-row .k { width: 80px; flex-shrink: 0; color: var(--ink-2); }
.issue-hint { margin-top: 2px; }
</style>
