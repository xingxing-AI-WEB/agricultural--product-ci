<script setup lang="ts">
/**
 * 荣誉证书（F 批次，2026-10-28）
 *
 * 编号体系先落地，模板占位（印章素材待李总）：
 *   - 编号 CERT-YYYY-XXXX 全局唯一，作废不回收（作废后重新发证用新编号）；
 *   - 幂等键 type+refNo：同一业务事实（如一笔捐赠）只发一张，重复提交返回已有证书；
 *   - 捐赠荣誉由捐赠流程自动发证，本页主要用于手动发推广/农户荣誉与台账管理。
 */
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { certApi, type CertItem } from '@/api/content'
import { HONOR_CERT_STATUS, CERT_TYPE } from '@/config/constants'
import FilterTabs from '@/components/FilterTabs.vue'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'

const loading = ref(false)
const list = ref<CertItem[]>([])
const total = ref(0)
const status = ref<'all' | 0 | 1>('all')
const keyword = ref('')

const issueDialog = reactive<{
  visible: boolean
  type: number
  refNo: string
  userId: string
  holderName: string
  title: string
}>({ visible: false, type: 2, refNo: '', userId: '', holderName: '', title: '' })

const revokeDialog = reactive<{ visible: boolean; row: CertItem | null; note: string }>({
  visible: false,
  row: null,
  note: '',
})

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await certApi.list({
      status: status.value === 'all' ? undefined : status.value,
      keyword: keyword.value.trim(),
      pageNum: 1,
      pageSize: 50,
    })
    list.value = res.list
    total.value = res.total
  } finally {
    loading.value = false
  }
}

function onIssue(): void {
  issueDialog.type = 2
  issueDialog.refNo = ''
  issueDialog.userId = ''
  issueDialog.holderName = ''
  issueDialog.title = ''
  issueDialog.visible = true
}

async function onIssueSubmit(): Promise<void> {
  if (!issueDialog.refNo.trim()) {
    ElMessage.warning('请填写业务单号（如捐赠编号 / 推广活动编号），它是防重复发证的幂等键')
    return
  }
  if (issueDialog.type !== 1 && !issueDialog.userId.trim() && !issueDialog.holderName.trim()) {
    ElMessage.warning('请填写持有人：用户 ID 或持有人名称至少填一个')
    return
  }
  const res = await certApi.issue({
    type: issueDialog.type,
    refNo: issueDialog.refNo.trim(),
    userId: issueDialog.userId.trim() ? Number(issueDialog.userId) : undefined,
    holderName: issueDialog.holderName.trim() || undefined,
    title: issueDialog.title.trim() || undefined,
  })
  issueDialog.visible = false
  ElMessage.success('已颁发：' + res.certNo)
  load()
}

function onOpenRevoke(row: CertItem): void {
  revokeDialog.row = row
  revokeDialog.note = ''
  revokeDialog.visible = true
}

async function onRevokeSubmit(): Promise<void> {
  const row = revokeDialog.row
  if (!row) return
  await certApi.revoke({ id: row.id, revokeNote: revokeDialog.note.trim() || undefined })
  revokeDialog.visible = false
  ElMessage.success('已作废：' + row.certNo + '（编号不回收）')
  load()
}

onMounted(load)
</script>

<template>
  <div class="page">
    <PanelCard title="荣誉证书">
      <template #extra>
        <span class="stat text-dim">共 {{ total }} 张</span>
        <el-button v-perm="'content:cert:edit'" type="primary" size="small" @click="onIssue">
          手动发证
        </el-button>
        <el-input
          v-model="keyword" placeholder="编号 / 持有人" clearable style="width: 170px"
          @keyup.enter="load" @clear="load"
        >
          <template #append>
            <el-button @click="load">搜索</el-button>
          </template>
        </el-input>
      </template>

      <el-alert
        class="hint" type="info" :closable="false" show-icon
        title="编号 CERT-YYYY-XXXX 全局唯一，作废不回收；同业务单号（type + refNo）重复提交只发一张。捐赠荣誉由捐赠流程自动发证。模板为占位版，印章素材待定。"
      />

      <FilterTabs
        v-model="status"
        class="tabs"
        :options="[
          { key: 'all', name: '全部' },
          { key: 1, name: '有效' },
          { key: 0, name: '已作废' },
        ]"
        @change="load"
      />

      <el-table v-loading="loading" :data="list" class="table">
        <template #empty>
          <el-empty description="还没有证书；捐赠会自动发证，推广 / 农户荣誉可手动发" :image-size="70">
            <el-button v-perm="'content:cert:edit'" type="primary" @click="onIssue">手动发证</el-button>
          </el-empty>
        </template>
        <el-table-column label="证书编号" min-width="150">
          <template #default="{ row }"><span class="mono">{{ row.certNo }}</span></template>
        </el-table-column>
        <el-table-column label="类型" width="100">
          <template #default="{ row }">{{ CERT_TYPE[row.type] || row.type }}</template>
        </el-table-column>
        <el-table-column label="持有人" min-width="130" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.holderName }}<span v-if="row.userId" class="text-dim">（ID {{ row.userId }}）</span>
          </template>
        </el-table-column>
        <el-table-column label="事由" min-width="180" show-overflow-tooltip prop="title" />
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
    </PanelCard>

    <el-dialog v-model="issueDialog.visible" title="手动发证" width="480px">
      <div class="issue-body">
        <div class="issue-row">
          <span class="k">证书类型</span>
          <el-radio-group v-model="issueDialog.type">
            <el-radio :value="1">捐赠荣誉</el-radio>
            <el-radio :value="2">推广荣誉</el-radio>
            <el-radio :value="3">农户荣誉</el-radio>
          </el-radio-group>
        </div>
        <div class="issue-row">
          <span class="k">业务单号</span>
          <el-input v-model="issueDialog.refNo" placeholder="捐赠编号 / 活动编号（防重复发证的幂等键）" />
        </div>
        <div class="issue-row">
          <span class="k">用户 ID</span>
          <el-input v-model="issueDialog.userId" placeholder="选填；填了自动取该用户昵称作持有人" />
        </div>
        <div class="issue-row">
          <span class="k">持有人</span>
          <el-input v-model="issueDialog.holderName" placeholder="无账号的农户/合作方直接填名称" />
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
          title="同类型 + 同业务单号已发过证书时，不会重复颁发，返回已有证书编号。"
        />
      </div>
      <template #footer>
        <el-button @click="issueDialog.visible = false">取消</el-button>
        <el-button type="primary" @click="onIssueSubmit">颁发</el-button>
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
          <span>{{ revokeDialog.row.holderName }} · {{ CERT_TYPE[revokeDialog.row.type] }}</span>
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
        <el-button type="danger" @click="onRevokeSubmit">确认作废</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.stat { margin-right: 12px; font-size: 13px; }
.table { margin-top: 12px; }
.tabs { margin-top: 12px; }
.mono { font-family: Menlo, Consolas, monospace; }
.issue-body { display: flex; flex-direction: column; gap: 14px; }
.issue-row { display: flex; gap: 14px; align-items: center; font-size: 14px; }
.issue-row .k { color: var(--el-text-color-secondary); width: 70px; flex-shrink: 0; }
.issue-row .el-radio-group { flex-wrap: wrap; }
.issue-hint { margin-top: 2px; }
</style>
