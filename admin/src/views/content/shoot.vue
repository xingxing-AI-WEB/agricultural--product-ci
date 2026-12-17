<script setup lang="ts">
/**
 * 拍摄任务（A20 · 对齐第二套设计稿）
 *
 * 口径：素材通过线下微信回传，系统只记录任务与留痕（不存文件）。
 * 状态机 0 待拍摄 → 1 已回传 → 2 已采用；0/1 可作废为 3；2 为终态不可删/改（40082）。
 * 状态流转只走 /shoot/status 一个入口；createLoadGuard + runLoad 保留；
 * 采用素材备注必填、删除已作废任务二次确认，均保留。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { shootApi, type ShootTaskItem } from '@/api/content'
import { farmerApi, type FarmerListItem } from '@/api/farmer'
import { BIZ, PERM, SHOOT_STATUS, SHOOT_TYPE } from '@/config/constants'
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

/** 待拍摄数量：后端无全量计数接口时，按当前筛选页内的条数显示（缺接口已在报告列出） */
const pendingCount = computed(() => list.value.filter((x) => x.status === 0).length)

function farmerName(farmerId: number): string {
  const f = farmers.value.find((x) => Number(x.id) === Number(farmerId))
  return f ? f.name : `农户 #${farmerId}`
}

function typeTone(type: number): 'g' | 'b' | 'o' | 'n' {
  if (type === 1) return 'g'
  if (type === 2) return 'b'
  if (type === 3) return 'o'
  return 'n'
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

async function loadFarmers(): Promise<void> {
  const res = await farmerApi.list({ certStatus: 1, pageNum: 1, pageSize: BIZ.MAX_PAGE_SIZE })
  farmers.value = res.list
}

function onTab(key: string | number): void {
  statusFilter.value = String(key)
  pageNum.value = 1
  load()
}

function search(): void {
  pageNum.value = 1
  load()
}

onMounted(() => {
  // 农户下拉自带失败兜底，不阻塞列表
  runLoad(loadFarmers, 'farmers')
  runLoad(load)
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
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">拍摄任务</div>
        <div class="ph-sub">给农户/拍摄人派拍摄任务，管理待拍摄 → 已回传 → 已采用流转</div>
      </div>
      <div class="ph-actions">
        <span class="pending-count">待拍摄 {{ pendingCount }} 条</span>
        <el-input v-model="keyword" placeholder="标题 / 拍摄人" clearable class="w-search" @keyup.enter="search" @clear="search">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button v-perm="PERM.CONTENT_SHOOT_EDIT" type="primary" @click="onEdit()">
          <el-icon class="btn-ic"><Plus /></el-icon>新建派单
        </el-button>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <!-- 口径 alert：素材线下微信传，系统只记任务与留痕 -->
      <el-alert
        class="hint" type="info" :closable="false" show-icon
        title="素材文件通过线下微信回传，系统只记录任务与留痕（不存文件）。已采用的任务是素材台账，不可删除或改动。"
      />

      <div class="filter-bar tool-row">
        <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="onTab" />
      </div>

      <el-table v-loading="loading" :data="list" class="shoot-table" empty-text="还没有拍摄任务">
        <template #empty>
          <el-empty description="还没有拍摄任务，点「新建派单」指派第一单" :image-size="70">
            <el-button v-perm="PERM.CONTENT_SHOOT_EDIT" type="primary" @click="onEdit()">新建派单</el-button>
          </el-empty>
        </template>
        <el-table-column label="任务" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            <div class="cell-strong">{{ row.title }}</div>
            <div v-if="row.note" class="sub">{{ row.note }}</div>
          </template>
        </el-table-column>
        <el-table-column label="类型" width="110">
          <template #default="{ row }">
            <StatusBadge :tone="typeTone(row.type)" :text="SHOOT_TYPE[row.type] || String(row.type)" />
          </template>
        </el-table-column>
        <el-table-column label="关联农户" min-width="120">
          <template #default="{ row }">{{ farmerName(row.farmerId) }}</template>
        </el-table-column>
        <el-table-column label="拍摄人" width="100">
          <template #default="{ row }">{{ row.assignee || '—' }}</template>
        </el-table-column>
        <el-table-column label="截止" width="110">
          <template #default="{ row }">{{ row.dueDate || '—' }}</template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <StatusBadge :tone="SHOOT_STATUS[row.status]?.tone ?? 'n'" :text="statusText(row.status)" />
          </template>
        </el-table-column>
        <el-table-column label="备注" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.resultNote">{{ row.resultNote }}</span>
            <span v-else class="text-muted">—</span>
          </template>
        </el-table-column>
        <el-table-column label="创建时间" min-width="140" prop="createTime" />
        <el-table-column label="操作" width="150" fixed="right">
          <template #default="{ row }">
            <template v-if="row.status === 0 || row.status === 1">
              <el-button v-perm="PERM.CONTENT_SHOOT_EDIT" link type="primary" @click="onFlow(row)">
                {{ row.status === 0 ? '回传登记' : '采用' }}
              </el-button>
              <el-button v-perm="PERM.CONTENT_SHOOT_EDIT" link @click="onEdit(row)">编辑</el-button>
              <el-button v-perm="PERM.CONTENT_SHOOT_EDIT" link type="warning" @click="onFlow(row)">作废</el-button>
            </template>
            <el-tooltip v-else-if="row.status === 2" content="已采用：素材台账终态，不可再改" placement="top">
              <span class="text-muted">已归档</span>
            </el-tooltip>
            <template v-else>
              <el-button v-perm="PERM.CONTENT_SHOOT_EDIT" link type="danger" @click="onRemove(row)">删除</el-button>
            </template>
          </template>
        </el-table-column>
      </el-table>

      <Pager v-model:page-num="pageNum" :total="total" :page-size="50" unit="个任务" @update:page-num="load" />
    </PanelCard>

    <!-- 新建派单 / 状态流转两个弹窗（按需打开；设计稿并排展示两种弹窗态） -->
    <el-dialog v-model="editDialog.visible" :title="editDialog.id ? '编辑任务' : '新建派单'" width="560px">
      <el-form ref="editFormRef" :model="editDialog" :rules="editRules" label-width="100px">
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

    <el-dialog v-model="flowDialog.visible" title="状态流转" width="520px">
      <div v-if="flowDialog.row" class="flow-brief">
        <b>{{ flowDialog.row.title }}</b>
        <span class="text-muted">{{ farmerName(flowDialog.row.farmerId) }}</span>
      </div>
      <el-form label-width="100px">
        <el-form-item label="流转为">
          <el-radio-group v-model="flowDialog.status">
            <el-radio-button v-for="opt in flowOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="flowDialog.resultNote" type="textarea" :rows="3" maxlength="200" show-word-limit
            :placeholder="flowDialog.status === 2 ? '如：选用第 2 条（必填）' : '如：素材已微信传回'"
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

<style scoped lang="scss">
.pending-count { font-size: var(--fs-sm); color: var(--ink-2); white-space: nowrap; }
.btn-ic { margin-right: 4px; }
.w-search { width: 180px; }
.hint { margin-bottom: 0; }
.tool-row { border-bottom: 1px solid var(--line); }
.shoot-table :deep(th.el-table__cell) { background: var(--bg) !important; }
.sub { margin-top: 3px; font-size: var(--fs-xs); color: var(--ink-3); }
.cell-strong { font-weight: var(--fw-bold); font-size: var(--fs-sm); }
.flow-brief {
  margin-bottom: 14px;
  display: flex;
  gap: 8px;
  align-items: baseline;
}
</style>
