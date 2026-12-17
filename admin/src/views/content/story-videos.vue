<script setup lang="ts">
/**
 * 短视频内容（A18 · 对齐第二套设计稿）
 *
 * 定位：批量上传 → 绑定商家/商品 → 转码（轮询）→ 发布到首页。
 * 业务红线（不可破坏）：
 *  - 一条视频绑一个商家 + 多个商品（其中一个是主商品），首页署名必填；
 *  - status queued→processing→ready→published + failed/disabled/uploaded，
 *    发布必须转码 ready（后端校验 videoUrl + ready），canXxx 一律以后端下发为准；
 *  - 每 3 秒轮询转码状态，失败 3 次自动停；createLoadGuard 序号守卫 + runLoad 兜底；
 *  - 撤回/停用/批量停用二次确认；失败重试、草稿标注、规格提示保留。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  storyVideoApi,
  type StoryVideoItem,
  type StoryVideoOption,
} from '@/api/storyVideo'
import { PERM } from '@/config/constants'
import { MAX_VIDEO_UPLOAD_MB } from '@/config/upload'
import PanelCard from '@/components/PanelCard.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad, setLoadError } from '@/utils/pageLoad'

const route = useRoute()
const router = useRouter()
const loading = ref(false)
const list = ref<StoryVideoItem[]>([])
const total = ref(0)
const pageNum = ref(1)
const pageSize = ref(20)
const status = ref('all')
const keyword = ref('')
const options = ref<StoryVideoOption[]>([])
const maxDurationSec = ref(300)
const maxVideoMB = ref(MAX_VIDEO_UPLOAD_MB)
const uploading = ref(false)
const fileInput = ref<HTMLInputElement>()
const progressText = ref('')
const selectedRows = ref<StoryVideoItem[]>([])
const tableRef = ref<{ clearSelection: () => void }>()
const farmerFilterId = ref(Number(route.query.farmerId) || 0)

const target = reactive({
  farmerIndex: 0,
  goodsIds: [] as number[],
  primaryGoodsId: 0,
  displayName: '',
  title: '',
  description: '',
})
const editVisible = ref(false)
/** 编辑保存中（防双击重复提交，QA 一般项） */
const editSaving = ref(false)
const editing = ref<StoryVideoItem | null>(null)
const editForm = reactive({
  farmerIndex: 0,
  goodsIds: [] as number[],
  primaryGoodsId: 0,
  displayName: '',
  title: '',
  description: '',
  sort: 0,
})

/*
 * 状态筛选（P3）：ready 与 published 互斥，published 是独立状态；
 * 原实现把发布压成 ready+enabled，可发布列表混着已发布视频，已由后端修正。
 */
const tabs = [
  { key: 'all', name: '全部' },
  { key: 'queued', name: '等待处理' },
  { key: 'processing', name: '转码中' },
  { key: 'ready', name: '可发布' },
  { key: 'published', name: '已发布' },
  { key: 'failed', name: '失败', danger: true },
  { key: 'disabled', name: '已停用' },
]

const targetFarmer = computed(() => options.value[target.farmerIndex] ?? null)
const farmerFilterName = computed(() => {
  const farmer = options.value.find((item) => item.farmerId === farmerFilterId.value)
  return farmer ? farmer.contactName || farmer.name : `农户 #${farmerFilterId.value}`
})
const targetGoods = computed(() =>
  targetFarmer.value?.goods.find((x) => x.goodsId === target.primaryGoodsId) ?? null,
)
const hasProcessing = computed(() => list.value.some((x) => x.status === 'queued' || x.status === 'processing'))

/** 徽标色调：优先后端下发的 statusTone，前端兜底只作备用 */
function statusTone(row: StoryVideoItem): 'g' | 'o' | 'r' | 'b' | 'n' {
  if (row.statusTone) return row.statusTone
  if (row.status === 'ready' || row.status === 'published') return 'g'
  if (row.status === 'processing' || row.status === 'queued') return 'o'
  if (row.status === 'failed') return 'r'
  if (row.status === 'uploaded') return 'b'
  return 'n'
}

function resetTargetName(): void {
  const farmer = targetFarmer.value
  const goods = targetGoods.value
  target.displayName = farmer && goods
    ? `${farmer.contactName || farmer.name}${goods.name}`.slice(0, 128)
    : farmer
      ? `${farmer.contactName || farmer.name}的小店`.slice(0, 128)
      : ''
  target.title = farmer && goods
    ? `${farmer.contactName || farmer.name} · ${goods.name}`
    : farmer
      ? `${farmer.contactName || farmer.name}的小店`
      : ''
}

const loadGuard = createLoadGuard()

async function load(silent = false): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await storyVideoApi.list({
      status: status.value,
      keyword: keyword.value.trim(),
      farmerId: farmerFilterId.value || undefined,
      pageNum: pageNum.value,
      pageSize: pageSize.value,
    }, silent)
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

async function loadOptions(): Promise<void> {
  const res = await storyVideoApi.options()
  options.value = res.farmers
  maxDurationSec.value = res.maxDurationSec
  maxVideoMB.value = Number(res.maxVideoMB) || maxVideoMB.value
  if (farmerFilterId.value) {
    const index = options.value.findIndex((item) => item.farmerId === farmerFilterId.value)
    if (index >= 0) {
      target.farmerIndex = index
      target.goodsIds = []
      target.primaryGoodsId = 0
    }
  }
  if (!targetFarmer.value || !targetGoods.value) {
    target.farmerIndex = 0
    target.goodsIds = []
    target.primaryGoodsId = 0
  }
  resetTargetName()
}

function onTargetFarmer(): void {
  target.goodsIds = []
  target.primaryGoodsId = 0
  resetTargetName()
}

function onTargetGoods(): void {
  if (!target.goodsIds.includes(target.primaryGoodsId)) {
    target.primaryGoodsId = target.goodsIds[0] ?? 0
  }
  resetTargetName()
}

function onTab(key: string | number): void {
  status.value = String(key)
  pageNum.value = 1
  load()
}

function clearFarmerFilter(): void {
  farmerFilterId.value = 0
  pageNum.value = 1
  const query = { ...route.query }
  delete query.farmerId
  router.replace({ path: route.path, query })
  load()
}

function pickFiles(): void {
  if (uploading.value) return
  fileInput.value?.click()
}

async function uploadFiles(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length) return
  const farmer = targetFarmer.value
  if (!farmer) {
    ElMessage.warning('请先选择商家')
    return
  }
  if (!target.displayName.trim()) {
    ElMessage.warning('请填写首页署名')
    return
  }
  uploading.value = true
  const accepted: File[] = []
  const failed: string[] = []
  for (const file of files) {
    if (!/\.(mp4|mov)$/i.test(file.name)) {
      failed.push(`${file.name}（格式不支持）`)
      continue
    }
    if (file.size > maxVideoMB.value * 1024 * 1024) {
      failed.push(`${file.name}（超过 ${maxVideoMB.value}MB）`)
      continue
    }
    accepted.push(file)
  }
  let completed = 0
  let success = 0
  let cursor = 0
  const uploadOne = async (file: File): Promise<void> => {
    const up = await storyVideoApi.upload(file.name, file)
    await storyVideoApi.save({
      storyVideoId: up.storyVideoId,
      farmerId: farmer.farmerId,
      goodsIds: target.goodsIds,
      primaryGoodsId: target.primaryGoodsId,
      displayName: target.displayName.trim(),
      title: target.title.trim(),
      description: target.description.trim(),
    })
    success += 1
  }
  const worker = async (): Promise<void> => {
    while (cursor < accepted.length) {
      const index = cursor
      cursor += 1
      const file = accepted[index]
      try {
        await uploadOne(file)
      } catch {
        failed.push(`${file.name}（上传或提交失败）`)
      } finally {
        completed += 1
        progressText.value = `批量处理 ${completed}/${accepted.length}，成功 ${success}，失败 ${failed.length}`
      }
    }
  }
  try {
    // 视频原始文件受服务端上限约束，逐个上传避免多条请求同时占用 Node 内存和带宽。
    await worker()
    await load()
    if (success) ElMessage.success(`已提交 ${success} 条视频，转码完成后可发布`)
    if (failed.length) {
      ElMessage.warning(`有 ${failed.length} 条未提交：${failed.slice(0, 3).join('、')}`)
    }
  } finally {
    uploading.value = false
    progressText.value = ''
  }
}

function openEdit(row: StoryVideoItem): void {
  editing.value = row
  const farmerIndex = Math.max(0, options.value.findIndex((x) => x.farmerId === row.farmerId))
  editForm.farmerIndex = farmerIndex
  editForm.goodsIds = (row.relatedGoods ?? []).map((x) => x.goodsId)
  editForm.primaryGoodsId = row.primaryGoodsId || row.goodsId || editForm.goodsIds[0] || 0
  editForm.displayName = row.displayName
  editForm.title = row.title
  editForm.description = row.description
  editForm.sort = 0
  editVisible.value = true
}

function onEditFarmer(): void {
  editForm.goodsIds = []
  editForm.primaryGoodsId = 0
}

async function saveEdit(): Promise<void> {
  const row = editing.value
  const farmer = options.value[editForm.farmerIndex]
  if (!row || !farmer) return
  if (!editForm.displayName.trim()) {
    ElMessage.warning('请填写首页署名')
    return
  }
  // QA 一般项：保存按钮此前无 loading —— 双击会重复提交同一份编辑
  if (editSaving.value) return
  editSaving.value = true
  try {
    await storyVideoApi.save({
      storyVideoId: row.storyVideoId,
      farmerId: farmer.farmerId,
      goodsIds: editForm.goodsIds,
      primaryGoodsId: editForm.primaryGoodsId,
      displayName: editForm.displayName,
      title: editForm.title,
      description: editForm.description,
      sort: editForm.sort,
    })
    if (row.status === 'uploaded' || row.status === 'failed') {
      ElMessage.success('已保存并进入转码队列')
    } else if (row.status === 'disabled') {
      ElMessage.success('已保存；该视频仍为停用，点击「发布」可重新上架')
    } else {
      ElMessage.success('已保存')
    }
    editVisible.value = false
    load()
  } finally {
    editSaving.value = false
  }
}

type StoryVideoAction = 'retry' | 'publish' | 'unpublish' | 'disable'

async function doAction(row: StoryVideoItem, action: StoryVideoAction): Promise<void> {
  if (action === 'disable' || action === 'unpublish') {
    const isUnpublish = action === 'unpublish'
    try {
      await ElMessageBox.confirm(
        isUnpublish
          ? `撤回「${row.displayName}」后，它会立即退出首页视频流，并回到「可发布」列表，可随时重新发布。`
          : `停用「${row.displayName}」后，它会立即退出首页视频流。`,
        isUnpublish ? '撤回视频' : '停用视频',
        { type: 'warning', confirmButtonText: isUnpublish ? '撤回' : '停用' },
      )
    } catch {
      return
    }
  }
  await storyVideoApi.action(row.storyVideoId, action)
  const text: Record<StoryVideoAction, string> = {
    publish: '已发布',
    unpublish: '已撤回为「可发布」',
    retry: '已重新排队',
    disable: '已停用',
  }
  ElMessage.success(text[action])
  load()
}

function onSelectionChange(rows: StoryVideoItem[]): void {
  selectedRows.value = rows
}

function relatedGoodsText(row: StoryVideoItem): string {
  return row.relatedGoods?.length
    ? row.relatedGoods.map((item) => item.name).join('、')
    : '仅农户介绍'
}

async function batchAction(action: 'retry' | 'publish' | 'unpublish' | 'disable'): Promise<void> {
  const rows = selectedRows.value.filter((row) => {
    if (action === 'retry') return row.canRetry
    if (action === 'publish') return row.canPublish
    if (action === 'unpublish') return !!row.canUnpublish
    return row.canDisable
  })
  if (!rows.length) {
    ElMessage.warning('所选视频中没有可执行该操作的条目')
    return
  }
  if (action === 'disable' || action === 'unpublish') {
    try {
      await ElMessageBox.confirm(
        action === 'unpublish'
          ? `确认撤回所选的 ${rows.length} 条视频？撤回后回到「可发布」。`
          : `确认停用所选的 ${rows.length} 条视频？`,
        action === 'unpublish' ? '批量撤回' : '批量停用',
        { type: 'warning' },
      )
    } catch {
      return
    }
  }
  let done = 0
  for (const row of rows) {
    try {
      await storyVideoApi.action(row.storyVideoId, action)
      done += 1
    } catch {
      // 单条失败不回滚其他条目，最终统一刷新并提示完成数。
    }
  }
  ElMessage.success(`已处理 ${done}/${rows.length} 条`)
  tableRef.value?.clearSelection()
  selectedRows.value = []
  await load()
}

let pollTimer: ReturnType<typeof setInterval> | null = null
/** 轮询连续失败次数：静默重试 3 次仍失败就停掉，避免每 3 秒刷一次错误 */
let pollFailures = 0
/** 组件已卸载：阻止迟到的轮询结果把错误写到下一个页面 */
let disposed = false
watch(
  () => route.query.farmerId,
  (value) => {
    farmerFilterId.value = Number(value) || 0
    pageNum.value = 1
    load()
  },
)
onMounted(async () => {
  await runLoad(loadOptions)
  await runLoad(load)
  pollTimer = setInterval(async () => {
    if (disposed || !hasProcessing.value || loading.value) return
    try {
      // 轮询用 silent：失败由页面横幅统一提示，不再每 3 秒弹一次 toast
      await load(true)
      pollFailures = 0
    } catch (e) {
      if (disposed) return
      pollFailures += 1
      setLoadError(e, 'poll')
      if (pollFailures >= 3) {
        if (pollTimer) clearInterval(pollTimer)
        pollTimer = null
        setLoadError('自动刷新已暂停：连续 3 次获取视频状态失败，请手动刷新', 'poll')
      }
    }
  }, 3000)
})
onBeforeUnmount(() => {
  disposed = true
  if (pollTimer) clearInterval(pollTimer)
})
</script>

<template>
  <div class="page">
    <!-- 页头：标题独立成行（设计稿 A18），主按钮批量上传 -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">短视频内容</div>
        <div class="ph-sub">一条视频绑定一个商家和一个商品，转码完成后才能发布到首页</div>
      </div>
      <div class="ph-actions">
        <el-button v-perm="PERM.FARMER_STORY_EDIT" type="primary" :loading="uploading" @click="pickFiles">
          <el-icon class="btn-ic"><UploadFilled /></el-icon>批量上传视频
        </el-button>
        <input ref="fileInput" type="file" accept=".mp4,.mov,video/mp4,video/quicktime" multiple hidden @change="uploadFiles" />
      </div>
    </div>

    <!-- 农户筛选上下文 alert（从农户详情进入时） -->
    <el-alert
      v-if="farmerFilterId"
      class="ctx-alert"
      type="info"
      :closable="false"
      show-icon
    >
      当前仅查看「{{ farmerFilterName }}」的视频。
      <el-button link type="primary" @click="clearFarmerFilter">查看全部农户</el-button>
    </el-alert>

    <!-- 面板：上传目标配置区 + 筛选 + 批量条 + 表格 -->
    <PanelCard body-class="no-pad">
      <div class="panel-pad">
        <div class="section-title">上传目标配置</div>
        <div class="upload-target">
          <div class="target-row">
            <el-select v-model="target.farmerIndex" filterable placeholder="绑定商家" @change="onTargetFarmer">
              <el-option v-for="(f, i) in options" :key="f.farmerId" :label="f.name" :value="i" />
            </el-select>
            <el-select
              v-model="target.goodsIds"
              multiple
              filterable
              collapse-tags
              placeholder="关联商品（可多选）"
              @change="onTargetGoods"
            >
              <el-option
                v-for="g in targetFarmer?.goods ?? []"
                :key="g.goodsId"
                :label="`${g.name}${g.status === 1 ? '' : '（草稿）'}`"
                :value="g.goodsId"
              />
            </el-select>
            <el-select
              v-if="target.goodsIds.length > 1"
              v-model="target.primaryGoodsId"
              placeholder="主商品"
              @change="onTargetGoods"
            >
              <el-option
                v-for="g in targetFarmer?.goods.filter((x) => target.goodsIds.includes(x.goodsId)) ?? []"
                :key="g.goodsId"
                :label="`主商品：${g.name}`"
                :value="g.goodsId"
              />
            </el-select>
          </div>
          <div class="target-row second">
            <el-input v-model="target.displayName" maxlength="128" placeholder="首页署名（必填）" />
            <el-input v-model="target.title" maxlength="128" placeholder="标题（可选）" />
            <el-input
              v-model="target.description" type="textarea" :rows="2" maxlength="500" show-word-limit
              placeholder="说明（可选）" class="description"
            />
          </div>
        </div>
        <el-alert
          class="spec-alert"
          type="info"
          :closable="false"
          show-icon
          :title="`建议 720×720、≤${maxVideoMB}MB；支持 MP4/MOV，时长不超过 ${Math.round(maxDurationSec / 60)} 分钟，上传后自动转码为 720×1280、H.264/AAC、faststart。`"
        />
        <div v-if="progressText" class="progress">{{ progressText }}</div>
      </div>

      <!-- 工具栏：状态胶囊 + 搜索 -->
      <div class="filter-bar tool-row">
        <FilterTabs :model-value="status" :options="tabs" @update:model-value="onTab" />
        <div class="spacer" />
        <el-input v-model="keyword" clearable placeholder="搜商家、商品、标题" class="w-search" @keyup.enter="load()" @clear="load()">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button type="primary" @click="load()">查询</el-button>
      </div>

      <!-- 批量操作栏：已选 N 条 + 失败重试/批量发布/撤回/停用 -->
      <div v-if="selectedRows.length" class="bulk-bar">
        <span class="bulk-count">已选 {{ selectedRows.length }} 条</span>
        <el-button size="small" :disabled="!selectedRows.length" @click="batchAction('retry')">失败重试</el-button>
        <el-button size="small" type="primary" :disabled="!selectedRows.length" @click="batchAction('publish')">批量发布</el-button>
        <el-button size="small" :disabled="!selectedRows.length" @click="batchAction('unpublish')">批量撤回</el-button>
        <el-button size="small" :disabled="!selectedRows.length" @click="batchAction('disable')">批量停用</el-button>
      </div>

      <el-table
        ref="tableRef"
        v-loading="loading"
        :data="list"
        empty-text="还没有视频，请按上面的目标批量上传"
        class="sv-table"
        @selection-change="onSelectionChange"
      >
        <el-table-column type="selection" width="46" />
        <el-table-column label="视频" width="150">
          <template #default="{ row }">
            <video v-if="row.videoUrl" class="thumb" :src="row.videoUrl" :poster="row.posterUrl" controls preload="metadata" />
            <div v-else class="thumb thumb-empty">{{ row.statusText }}</div>
          </template>
        </el-table-column>
        <el-table-column label="署名 / 标题" min-width="210">
          <template #default="{ row }">
            <div class="name">{{ row.displayName || '待绑定' }}</div>
            <div class="sub">{{ row.title || '—' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="商家 / 商品" min-width="180">
          <template #default="{ row }">
            <div>{{ row.farmerName || '—' }}</div>
            <div class="sub">{{ relatedGoodsText(row) }}</div>
          </template>
        </el-table-column>
        <el-table-column label="规格" width="120">
          <template #default="{ row }">
            <span v-if="row.durationSec" class="text-muted">{{ row.width }}×{{ row.height }} · {{ row.durationSec }}s</span>
            <span v-else class="text-muted">—</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="160">
          <template #default="{ row }">
            <!-- 文案只看 status，不再用 enabled 覆盖；转码中显示进度 -->
            <StatusBadge :tone="statusTone(row)" :text="row.statusText" />
            <div v-if="row.errorMessage" class="fail-reason">{{ row.errorMessage }}</div>
          </template>
        </el-table-column>
        <el-table-column label="上传人 / 时间" min-width="170">
          <template #default="{ row }">
            <div>{{ row.uploadAdminName || '—' }}</div>
            <div class="sub">{{ row.createTime }}</div>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="240" fixed="right">
          <template #default="{ row }">
            <!-- 按钮可见性全部按后端下发的 canXxx（源于单一 status） -->
            <el-button v-if="row.status !== 'processing' && row.status !== 'queued'" link type="primary" @click="openEdit(row)">绑定</el-button>
            <el-button v-if="row.canRetry" link type="warning" @click="doAction(row, 'retry')">重试</el-button>
            <el-button v-if="row.canPublish" link type="success" @click="doAction(row, 'publish')">发布</el-button>
            <el-button v-if="row.canUnpublish" link type="info" @click="doAction(row, 'unpublish')">撤回</el-button>
            <el-button v-if="row.canDisable" link type="danger" @click="doAction(row, 'disable')">停用</el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager v-model:page-num="pageNum" :total="total" :page-size="pageSize" unit="条视频" @update:page-num="load()" />
    </PanelCard>

    <!-- 绑定商家与商品弹窗 -->
    <el-dialog v-model="editVisible" title="绑定商家与商品" width="560px">
      <el-form label-width="90px">
        <el-form-item label="商家">
          <el-select v-model="editForm.farmerIndex" filterable @change="onEditFarmer">
            <el-option v-for="(f, i) in options" :key="f.farmerId" :label="f.name" :value="i" />
          </el-select>
        </el-form-item>
        <el-form-item label="商品">
          <el-select v-model="editForm.goodsIds" multiple filterable collapse-tags placeholder="可不关联商品">
            <el-option
              v-for="g in options[editForm.farmerIndex]?.goods ?? []"
              :key="g.goodsId"
              :label="`${g.name}${g.status === 1 ? '' : '（草稿）'}`"
              :value="g.goodsId"
            />
          </el-select>
        </el-form-item>
        <el-form-item v-if="editForm.goodsIds.length > 1" label="主商品">
          <el-select v-model="editForm.primaryGoodsId">
            <el-option
              v-for="g in options[editForm.farmerIndex]?.goods.filter((x) =>
                editForm.goodsIds.includes(x.goodsId),
              ) ?? []"
              :key="g.goodsId"
              :label="g.name"
              :value="g.goodsId"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="首页署名" required><el-input v-model="editForm.displayName" maxlength="128" /></el-form-item>
        <el-form-item label="标题"><el-input v-model="editForm.title" maxlength="128" /></el-form-item>
        <el-form-item label="说明"><el-input v-model="editForm.description" type="textarea" :rows="3" maxlength="500" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="editSaving" @click="saveEdit">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.ctx-alert { margin-bottom: 0; }
.btn-ic { margin-right: 4px; }

.panel-pad { padding: 16px; }
.section-title {
  margin-bottom: 10px;
  font-size: var(--fs-md);
  font-weight: var(--fw-bold);
  color: var(--ink);
}
.upload-target { margin-bottom: 10px; }
.target-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 10px;
  > * { flex: 1 1 180px; max-width: 340px; }
  &.second > * { flex: 1 1 220px; max-width: none; }
  .description { flex: 2 1 320px; }
}
.spec-alert { margin-bottom: 0; }
.progress {
  margin-top: 10px;
  font-size: var(--fs-xs);
  color: var(--ink-2);
}
.tool-row { border-top: 1px solid var(--line); }
.w-search { width: 240px; }
.sv-table :deep(th.el-table__cell) { background: var(--bg) !important; }
.fail-reason {
  margin-top: 4px;
  max-width: 180px;
  color: var(--red);
  font-size: var(--fs-xs);
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thumb {
  display: block;
  width: 64px;
  height: 64px;
  border-radius: var(--radius-md);
  background: var(--ink);
  object-fit: cover;
}
.thumb-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-3);
  font-size: var(--fs-xs);
  text-align: center;
}
.name { font-weight: var(--fw-bold); font-size: var(--fs-sm); }
.sub { margin-top: 3px; font-size: var(--fs-xs); color: var(--ink-3); }
</style>
