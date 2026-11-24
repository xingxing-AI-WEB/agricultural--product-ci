<script setup lang="ts">
/**
 * 拍摄任务（F 批次，2026-10-28）：给农户/拍摄人派拍摄任务，素材回传采用。
 *
 * 关键口径：
 * - 素材文件线下微信传，系统只做台账 + 状态机 + 留痕（不存文件）；
 * - 状态机 0 待拍摄 → 1 已回传 → 2 已采用；0/1 可作废；2 已采用是终态（40082），
 *   也是素材台账——删除会被后端拒绝，只能作废保留记录；
 * - 状态流转只走 /shoot/status 一个入口，编辑弹窗不碰状态。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { shootApi, type ShootTaskItem } from '@/api/content'
import { farmerApi, type FarmerListItem } from '@/api/farmer'
import { PERM, SHOOT_STATUS, SHOOT_TYPE } from '@/config/constants'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const loading = ref(false)
const list = ref<ShootTaskItem[]>([])
const statusFilter = ref('0')
const keyword = ref('')
const farmers = ref<FarmerListItem[]>([])
const pageNum = ref(1)
const total = ref(0)

const statusTabs = [
  { key: '0', name: '待拍摄' },
  { key: '1', name: '已回传' },
  { key: '2', name: '已采用' },
  { key: '3', name: '已作废' },
  { key: 'all', name: '全部' },
]

const pendingCount = computed(() => list.value.filter((x) => x.status === 0).length)

function farmerName(farmerId: number): string {
  const f = farmers.value.find((x) => Number(x.id) === Number(farmerId))
  return f ? f.name : `农户 #${farmerId}`
}

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await shootApi.list({
      status: statusFilter.value,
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

onMounted(() => {
  runLoad(load)
  farmerApi.list({ certStatus: 1, pageNum: 1, pageSize: 100 })
    .then((res) => { farmers.value = res.list })
    .catch(() => { /* 农户下拉拉不到不阻塞列表 */ })
})

/* ---------------- 新建 / 编辑 ---------------- */

const editDialog = reactive({
  visible: false,
  saving: false,
  id: 0,
  farmerId: undefined as number | undefined,
  type: 2,
  title: '',
  note: '',
  assignee: '',
  dueDate: '',
})

const editFormRef = ref<FormInstance>()
const editRules: FormRules = {
  title: [{ required: true, message: '请填写任务标题', trigger: 'blur' }],
  farmerId: [{ required: true, message: '请选择关联农户', trigger: 'change' }],
}

function onEdit(row?: ShootTaskItem): void {
  editDialog.id = row ? row.id : 0
  editDialog.farmerId = row ? row.farmerId : undefined
  editDialog.type = row ? row.type : 2
  editDialog.title = row ? row.title : ''
  editDialog.note = row ? row.note : ''
  editDialog.assignee = row ? row.assignee : ''
  editDialog.dueDate = row ? row.dueDate : ''
  editDialog.visible = true
}

async function onEditSubmit(): Promise<void> {
  const valid = await editFormRef.value?.validate().catch(() => false)
  if (!valid) return
  editDialog.saving = true
  try {
    // 新建/编辑不传 status —— 状态流转只走 /shoot/status，状态机集中一处
    await shootApi.save({
      id: editDialog.id || undefined,
      farmerId: editDialog.farmerId,
      type: editDialog.type,
      title: editDialog.title.trim(),
      note: editDialog.note.trim(),
      assignee: editDialog.assignee.trim(),
      dueDate: editDialog.dueDate || '',
    })
    ElMessage.success(editDialog.id ? '已保存' : '已派单')
    editDialog.visible = false
    await load()
  } finally {
    editDialog.saving = false
  }
}

/* ---------------- 状态流转 ---------------- */

const flowDialog = reactive({
  visible: false,
  saving: false,
  row: null as ShootTaskItem | null,
  status: 1,
  resultNote: '',
})

const flowOptions = computed(() => {
  const from = flowDialog.row?.status ?? 0
  if (from === 0) return [{ value: 1, label: '素材已回传' }, { value: 3, label: '作废任务' }]
  if (from === 1) return [{ value: 2, label: '采用素材' }, { value: 3, label: '作废任务' }]
  return []
})

const flowFormRef = ref<FormInstance>()

function onFlow(row: ShootTaskItem): void {
  flowDialog.row = row
  flowDialog.status = row.status === 0 ? 1 : 2
  flowDialog.resultNote = ''
  flowDialog.visible = true
}

async function onFlowSubmit(): Promise<void> {
  const row = flowDialog.row
  if (!row) return
  if (flowDialog.status === 2 && !flowDialog.resultNote.trim()) {
    ElMessage.warning('采用素材时请备注选用哪条素材')
    return
  }
  flowDialog.saving = true
  try {
    // 40082（终态/越级）由 request 层弹错误；无论成败都刷新
    await shootApi.status({ id: row.id, status: flowDialog.status, resultNote: flowDialog.resultNote.trim() })
    ElMessage.success('状态已更新')
    flowDialog.visible = false
    await load()
  } finally {
    flowDialog.saving = false
  }
}

async function onRemove(row: ShootTaskItem): Promise<void> {
  // 已采用禁删（40082）——按钮根本不出现，这里只防手快
  if (row.status === 2) return
  try {
    await ElMessageBox.confirm(`确认删除已作废任务「${row.title}」？删除后不可恢复。`, '删除确认', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    })
  } catch {
    return
  }
  await shootApi.remove(row.id)
  ElMessage.success('已删除')
  await load()
}

function statusText(status: number): string {
  return SHOOT_STATUS[status]?.text ?? String(status)
}
</script>

<template>
  <div class="page">
    <PanelCard title="拍摄任务">
      <template #extra>
        <span class="stat text-dim">待拍摄 {{ pendingCount }} 条</span>
        <el-input
          v-model="keyword" placeholder="标题 / 拍摄人" clearable style="width: 180px"
          @keyup.enter="load" @clear="load"
        >
          <template #append>
            <el-button @click="load">搜索</el-button>
          </template>
        </el-input>
        <el-button v-perm="PERM.CONTENT_SHOOT_EDIT" type="primary" @click="onEdit()">新建派单</el-button>
      </template>

      <el-alert
        class="hint" type="info" :closable="false" show-icon
        title="素材文件通过微信线下传给拍摄人；系统只记录任务与回传状态。已采用的任务是素材台账，不可删除。"
      />

      <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="load" />

      <el-table v-loading="loading" :data="list" class="table">
        <template #empty>
          <el-empty description="还没有拍摄任务，点「新建派单」指派第一单" :image-size="70">
            <el-button v-perm="PERM.CONTENT_SHOOT_EDIT" type="primary" @click="onEdit()">新建派单</el-button>
          </el-empty>
        </template>
        <el-table-column label="任务" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            <b>{{ row.title }}</b>
            <div v-if="row.note" class="sub text-dim">{{ row.note }}</div>
          </template>
        </el-table-column>
        <el-table-column label="类型" width="90">
          <template #default="{ row }">{{ SHOOT_TYPE[row.type] || row.type }}</template>
        </el-table-column>
        <el-table-column label="关联农户" min-width="120">
          <template #default="{ row }">{{ farmerName(row.farmerId) }}</template>
        </el-table-column>
        <el-table-column label="拍摄人" width="90">
          <template #default="{ row }">{{ row.assignee || '—' }}</template>
        </el-table-column>
        <el-table-column label="截止" width="100">
          <template #default="{ row }">{{ row.dueDate || '—' }}</template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <StatusBadge :tone="SHOOT_STATUS[row.status]?.tone ?? 'n'" :text="statusText(row.status)" />
          </template>
        </el-table-column>
        <el-table-column label="回传 / 采用备注" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.resultNote">{{ row.resultNote }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="创建时间" min-width="140" prop="createTime" />
        <el-table-column label="操作" width="130" fixed="right">
          <template #default="{ row }">
            <template v-if="row.status === 0 || row.status === 1">
              <el-button v-perm="PERM.CONTENT_SHOOT_EDIT" link type="primary" @click="onFlow(row)">
                {{ row.status === 0 ? '回传' : '采用' }}
              </el-button>
              <el-button v-perm="PERM.CONTENT_SHOOT_EDIT" link @click="onEdit(row)">编辑</el-button>
            </template>
            <el-tooltip v-else-if="row.status === 2" content="已采用：素材台账终态，不可再改" placement="top">
              <span class="text-dim">已归档</span>
            </el-tooltip>
            <template v-else>
              <el-button v-perm="PERM.CONTENT_SHOOT_EDIT" link type="danger" @click="onRemove(row)">删除</el-button>
            </template>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="50"
        unit="个任务"
        @update:page-num="load"
      />
    </PanelCard>

    <el-dialog v-model="editDialog.visible" :title="editDialog.id ? '编辑任务' : '新建派单'" width="520px">
      <el-form ref="editFormRef" :model="editDialog" :rules="editRules" label-width="90px">
        <el-form-item label="任务标题" prop="title">
          <el-input v-model="editDialog.title" maxlength="40" placeholder="如：李大哥果园故事视频" />
        </el-form-item>
        <el-form-item label="任务类型">
          <el-radio-group v-model="editDialog.type">
            <el-radio-button :value="1">商品图</el-radio-button>
            <el-radio-button :value="2">故事视频</el-radio-button>
            <el-radio-button :value="3">布景</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="关联农户" prop="farmerId">
          <el-select v-model="editDialog.farmerId" filterable placeholder="选择已认证农户" style="width: 100%">
            <el-option v-for="f in farmers" :key="f.id" :label="f.name" :value="Number(f.id)" />
          </el-select>
        </el-form-item>
        <el-form-item label="拍摄人">
          <el-input v-model="editDialog.assignee" maxlength="20" placeholder="如：小刘（线下沟通）" />
        </el-form-item>
        <el-form-item label="截止日期">
          <el-date-picker v-model="editDialog.dueDate" type="date" value-format="YYYY-MM-DD" placeholder="可选" />
        </el-form-item>
        <el-form-item label="拍摄要求">
          <el-input v-model="editDialog.note" type="textarea" :rows="3" maxlength="200" show-word-limit placeholder="如：竖版 30s，讲采摘过程" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="editDialog.saving" @click="onEditSubmit">
          {{ editDialog.id ? '保存' : '派单' }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="flowDialog.visible" title="状态流转" width="480px">
      <div v-if="flowDialog.row" class="flow-brief">
        <b>{{ flowDialog.row.title }}</b>
        <span class="text-dim">{{ farmerName(flowDialog.row.farmerId) }}</span>
      </div>
      <el-form label-width="90px">
        <el-form-item label="流转为">
          <el-radio-group v-model="flowDialog.status">
            <el-radio-button v-for="opt in flowOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="flowDialog.resultNote" type="textarea" :rows="3" maxlength="200" show-word-limit
            :placeholder="flowDialog.status === 2 ? '如：选用第 2 条' : '如：素材已微信传回'"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="flowDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="flowDialog.saving" @click="onFlowSubmit">确认</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.stat { margin-right: 12px; font-size: 13px; }
.table { margin-top: 12px; }
.hint { margin-bottom: 4px; }
.sub { font-size: 12px; margin-top: 2px; }
.flow-brief { margin-bottom: 14px; display: flex; gap: 8px; align-items: baseline; }
</style>
