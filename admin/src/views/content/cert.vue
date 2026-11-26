<script setup lang="ts">
/**
 * 捐赠证书（F 批次；2026-11-02 产品收口为「只保留捐赠证书」）
 *
 * 口径：
 *   - 只有捐赠证书一种：用户捐出爱心值后由捐赠流程自动发证（幂等 refNo = 捐赠编号）；
 *   - 编号 CERT-YYYY-XXXX 全局唯一，作废不回收（作废后补发用新编号）；
 *   - 本页只做台账查看、补发（同 refNo 幂等）与作废，不再发推广/农户/爱心关爱证书；
 *   - 证书样式对齐抖音公益：照片 + 「第 N 位爱心伙伴」+ 乡善集落款，C 端负责排版导出。
 */
import { onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { certApi, type CertItem } from '@/api/content'
import { HONOR_CERT_STATUS } from '@/config/constants'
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
const pageSize = ref(50)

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
 *
 * 幂等键是捐赠编号（refNo）：同号重复补发只会返回已有证书，不会重复发证，
 * 所以这里预填不会造成重复发证书的副作用；但「编号填错」会发成一张新证书，
 * 因此额外提示来源，让运营知道这是带进来的、不需要再手输。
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
    // 同名重放不是「又发了一张」——必须说清是已有证书，否则运营会以为发重了 / 发成功了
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
  revokeDialog.note = ''
  revokeDialog.visible = true
}

async function onRevokeSubmit(): Promise<void> {
  const row = revokeDialog.row
  if (!row) return
  revoking.value = true
  try {
    await certApi.revoke({ id: row.id, revokeNote: revokeDialog.note.trim() || undefined })
    revokeDialog.visible = false
    ElMessage.success('已作废：' + row.certNo + '（编号不回收）')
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
    <PanelCard title="捐赠证书">
      <template #extra>
        <span class="stat text-dim">共 {{ total }} 张</span>
        <el-button v-perm="'content:cert:edit'" type="primary" size="small" @click="onIssue">
          补发证书
        </el-button>
        <el-input
          v-model="keyword" placeholder="编号 / 持有人" clearable style="width: 170px"
          @keyup.enter="reloadFirstPage" @clear="reloadFirstPage"
        >
          <template #append>
            <el-button @click="reloadFirstPage">搜索</el-button>
          </template>
        </el-input>
      </template>

      <el-alert
        class="hint" type="info" :closable="false" show-icon
        title="这里只管理捐赠证书：用户捐出爱心值后自动发放，一笔捐赠对应一张，重复提交不会重复发证；编号按 CERT-年份-序号 编排，作废后不回收。证书在用户端按下发样式排版（照片 + 第 N 位爱心伙伴 + 乡善集落款）。"
      />

      <FilterTabs
        v-model="status"
        class="tabs"
        :options="[
          { key: 'all', name: '全部' },
          { key: 1, name: '有效' },
          { key: 0, name: '已作废' },
        ]"
        @update:model-value="reloadFirstPage"
      />

      <el-table v-loading="loading" :data="list" class="table">
        <template #empty>
          <el-empty description="还没有捐赠证书；用户捐出爱心值后会自动发证" :image-size="70" />
        </template>
        <el-table-column label="证书编号" min-width="150">
          <template #default="{ row }"><span class="mono">{{ row.certNo }}</span></template>
        </el-table-column>
        <el-table-column label="持有人" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.holderName }}<span v-if="row.userId" class="text-dim">（ID {{ row.userId }}）</span>
          </template>
        </el-table-column>
        <el-table-column label="事由" min-width="170" show-overflow-tooltip prop="title" />
        <el-table-column label="捐赠金额" width="100">
          <template #default="{ row }">
            <span v-if="row.amountText" class="amount">¥{{ row.amountText }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="爱心伙伴" width="100">
          <template #default="{ row }">
            <span v-if="row.partnerSeq">第 {{ row.partnerSeq }} 位</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="业务单号" min-width="150" show-overflow-tooltip>
          <template #default="{ row }"><span class="mono">{{ row.refNo || '—' }}</span></template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <StatusBadge :tone="HONOR_CERT_STATUS[row.status]?.tone || 'n'" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="颁发时间" min-width="150" prop="issueTime" />
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }">
            <el-button
              v-if="row.status === 1" v-perm="'content:cert:edit'"
              link type="danger" size="small" @click="onOpenRevoke(row)"
            >作废</el-button>
            <span v-else class="text-dim">{{ row.revokeNote || '已作废' }}</span>
          </template>
        </el-table-column>
      </el-table>
      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="pageSize"
        @update:page-num="load"
      />
    </PanelCard>

    <el-dialog v-model="issueDialog.visible" title="补发捐赠证书" width="480px">
      <div class="issue-body">
        <el-alert
          v-if="prefilledFrom"
          class="issue-hint" type="success" :closable="false" show-icon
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
          <el-input
            v-model="issueDialog.title" maxlength="64"
            placeholder="选填；默认「感谢您对助残公益事业的善意与支持」"
          />
        </div>
        <el-alert
          class="issue-hint" type="info" :closable="false" show-icon
          title="同一业务单号已发过证书时不会重复颁发，直接返回已有证书编号。补发只用于历史捐赠补录。"
        />
      </div>
      <template #footer>
        <el-button @click="issueDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="issuing" @click="onIssueSubmit">补发</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="revokeDialog.visible" title="作废证书" width="440px">
      <div v-if="revokeDialog.row" class="issue-body">
        <div class="issue-row">
          <span class="k">证书</span>
          <span class="mono">{{ revokeDialog.row.certNo }}</span>
        </div>
        <div class="issue-row">
          <span class="k">持有人</span>
          <span>{{ revokeDialog.row.holderName }} · {{ revokeDialog.row.typeText }}</span>
        </div>
        <el-input
          v-model="revokeDialog.note" type="textarea" :rows="2" maxlength="128" show-word-limit
          placeholder="作废原因（选填，默认「信息有误，重新颁发」）"
        />
        <el-alert
          class="issue-hint" type="warning" :closable="false" show-icon
          title="作废只改状态不删记录，编号不回收；如需补发，用新业务单号重新颁发。"
        />
      </div>
      <template #footer>
        <el-button @click="revokeDialog.visible = false">取消</el-button>
        <el-button type="danger" :loading="revoking" @click="onRevokeSubmit">确认作废</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.stat { margin-right: 12px; font-size: 13px; }
.table { margin-top: 12px; }
.tabs { margin-top: 12px; }
.mono { font-family: Menlo, Consolas, monospace; }
.amount { font-weight: 600; color: var(--el-color-success); }
.issue-body { display: flex; flex-direction: column; gap: 14px; }
.issue-row { display: flex; gap: 14px; align-items: center; font-size: 14px; }
.issue-row .k { color: var(--el-text-color-secondary); width: 70px; flex-shrink: 0; }
.issue-hint { margin-top: 2px; }
</style>
