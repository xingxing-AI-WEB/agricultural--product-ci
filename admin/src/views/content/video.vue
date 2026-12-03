<script setup lang="ts">
/**
 * 短视频管理（A21 · 对齐第二套设计稿）
 *
 * 定位：商品视频/故事视频通用台账——筛选、绑定、发布、重新转码、停用/恢复（无上传）。
 * 业务红线：
 *  - 失败态明确渲染「上传失败/转码失败」，并阻断绑定/发布（前端双重校验，后端也拒绝）；
 *  - 状态胶囊带数量徽标、失败项描红，来源胶囊 + 搜索；
 *  - 失败积压红字 alert + 「只看失败」快捷入口；
 *  - 绑定/发布/停用均二次确认；createLoadGuard + runLoad 保留。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  videoApi,
  videoStatusMeta,
  canBind,
  canPublish,
  canRetry,
  type VideoItem,
  type VideoStatusCount,
} from '@/api/video'
import { PERM } from '@/config/constants'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad, setLoadError } from '@/utils/pageLoad'

const user = useUserStore()
/** v-perm 摘掉按钮后不留空 span：用 v-if 而不是 v-perm，避免 tooltip 空壳还能 hover */
const hasVideoEdit = computed(() => user.hasPerm(PERM.CONTENT_VIDEO_EDIT))

const loading = ref(false)
const list = ref<VideoItem[]>([])
const counts = ref<VideoStatusCount | null>(null)
const pageNum = ref(1)
const total = ref(0)

const query = reactive({
  status: 'all',
  bizType: 'all',
  keyword: '',
})

/** 状态胶囊：带数量徽标，失败项描红 */
const statusTabs = computed(() => [
  { key: 'all', name: '全部', count: countOf('all'), danger: false },
  { key: 'uploaded', name: '待绑定', count: countOf('uploaded'), danger: false },
  { key: 'queued', name: '等待处理', count: countOf('queued'), danger: false },
  { key: 'processing', name: '转码中', count: countOf('processing'), danger: false },
  { key: 'ready', name: '可发布', count: countOf('ready'), danger: false },
  { key: 'published', name: '已发布', count: countOf('published'), danger: false },
  { key: 'failed', name: '失败', count: countOf('failed'), danger: failedCount.value > 0 },
  { key: 'disabled', name: '已停用', count: countOf('disabled'), danger: false },
])

const bizTabs = [
  { key: 'all', name: '全部' },
  { key: 'goods', name: '商品视频' },
  { key: 'farmer', name: '故事视频' },
]

function countOf(key: string): number {
  if (!counts.value) return 0
  if (key === 'all') return counts.value.all
  return Number((counts.value as unknown as Record<string, number>)[key] ?? 0)
}

const failedCount = computed(() => countOf('failed'))

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await videoApi.list({
      status: query.status,
      bizType: query.bizType,
      keyword: query.keyword.trim(),
      pageNum: pageNum.value,
      pageSize: 20,
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
    counts.value = res.counts
  } catch (e) {
    // 服务端未实现/请求失败时给空列表 + 页面级提示，不产生 unhandled rejection
    if (!loadGuard.isLatest(my)) return
    list.value = []
    total.value = 0
    counts.value = null
    setLoadError(e, 'load')
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function onFilterChange(): void {
  pageNum.value = 1
  load()
}

function onStatus(key: string | number): void {
  query.status = String(key)
  onFilterChange()
}

function onBiz(key: string | number): void {
  query.bizType = String(key)
  onFilterChange()
}

function meta(v: VideoItem) {
  return videoStatusMeta(v)
}

/** 绑定商品：失败态在这里被阻断（前端 + 后端双重校验） */
async function onBind(row: VideoItem): Promise<void> {
  if (!canBind(row)) {
    ElMessage.warning(
      row.status === 'failed'
        ? `该视频${row.failKind === 'transcode' ? '转码' : '上传'}失败，请先「重新转码」再绑定`
        : '当前状态不支持绑定',
    )
    return
  }
  try {
    await ElMessageBox.confirm(
      `确定把「${row.title}」绑定到 ${row.bizType === 'goods' ? '商品' : '农户'}「${row.bizName}」？`,
      '绑定商品',
      { type: 'info', confirmButtonText: '确认绑定', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  await videoApi.bind({ videoId: row.videoId, bizType: row.bizType, bizId: row.bizId })
  ElMessage.success('已绑定')
  load()
}

async function onPublish(row: VideoItem): Promise<void> {
  if (!canPublish(row)) {
    ElMessage.warning(row.status === 'failed' ? '视频处理失败，无法发布' : '只有「可发布」状态才能发布')
    return
  }
  try {
    await ElMessageBox.confirm(`确定发布「${row.title}」？发布后 C 端立即可见。`, '发布视频', {
      type: 'warning', confirmButtonText: '确认发布', cancelButtonText: '取消',
    })
  } catch {
    return
  }
  await videoApi.publish(row.videoId)
  ElMessage.success('已发布')
  load()
}

async function onRetry(row: VideoItem): Promise<void> {
  if (!canRetry(row)) {
    ElMessage.warning('只有失败的视频才需要重新转码')
    return
  }
  await videoApi.retry(row.videoId)
  ElMessage.success('已重新进入转码队列')
  load()
}

async function onToggle(row: VideoItem): Promise<void> {
  const toDisabled = row.status !== 'disabled'
  try {
    await ElMessageBox.confirm(
      toDisabled ? `确定停用「${row.title}」？停用后 C 端不再展示。` : `确定恢复「${row.title}」？`,
      toDisabled ? '停用视频' : '恢复视频',
      { type: 'warning', confirmButtonText: '确认', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  await videoApi.status({ videoId: row.videoId, status: toDisabled ? 'disabled' : 'ready' })
  ElMessage.success(toDisabled ? '已停用' : '已恢复')
  load()
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">短视频管理</div>
        <div class="ph-sub">商品视频 / 故事视频通用台账，不提供上传；失败视频已阻断绑定与发布</div>
      </div>
    </div>

    <!-- 失败积压红字 alert：一眼可见 + 只看失败快捷入口 -->
    <el-alert
      v-if="failedCount > 0" class="fail-alert" type="error" :closable="false" show-icon
      :title="`${failedCount} 个视频处理失败，已阻断绑定 / 发布入口`"
    >
      <template #default>
        <el-button size="small" plain type="danger" @click="onStatus('failed')">只看失败</el-button>
      </template>
    </el-alert>

    <PanelCard body-class="no-pad">
      <!-- 状态胶囊带数量徽标（失败描红）+ 来源胶囊 + 搜索 -->
      <div class="filter-bar tool-row">
        <FilterTabs :model-value="query.status" :options="statusTabs" @update:model-value="onStatus" />
      </div>
      <div class="filter-bar sub-row">
        <FilterTabs :model-value="query.bizType" :options="bizTabs" @update:model-value="onBiz" />
        <div class="spacer" />
        <el-input
          v-model="query.keyword" clearable placeholder="视频标题 / 商品名 / 农户名" class="w-search"
          @keyup.enter="onFilterChange" @clear="onFilterChange"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button type="primary" @click="onFilterChange">查询</el-button>
      </div>

      <el-table v-loading="loading" :data="list" empty-text="暂无视频" class="video-table" style="width: 100%">
        <el-table-column label="视频" min-width="250">
          <template #default="{ row }">
            <div class="v-cell">
              <div class="v-cover">
                <img v-if="row.coverUrl" :src="row.coverUrl" alt="" />
                <span v-else class="v-cover-empty">无封面</span>
                <span v-if="row.durationSec" class="v-dur">{{ row.durationSec }}s</span>
              </div>
              <div class="v-meta">
                <div class="v-title">{{ row.title }}</div>
                <div class="v-sub">{{ row.bizType === 'goods' ? '商品' : '故事' }} · {{ row.bizName || '未绑定' }}</div>
              </div>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="状态" min-width="150">
          <template #default="{ row }">
            <StatusBadge :tone="meta(row).tone" :text="meta(row).text" />
            <el-tooltip v-if="row.status === 'failed' && row.failReason" :content="row.failReason" placement="top">
              <span class="fail-reason">{{ row.failReason }}</span>
            </el-tooltip>
          </template>
        </el-table-column>

        <el-table-column label="转码进度" min-width="130">
          <template #default="{ row }">
            <el-progress v-if="row.status === 'processing'" :percentage="row.progress" :stroke-width="8" />
            <span v-else class="text-muted">—</span>
          </template>
        </el-table-column>

        <el-table-column label="更新时间" min-width="150" prop="updateTime" />

        <el-table-column label="操作" min-width="240" fixed="right">
          <template #default="{ row }">
            <el-tooltip
              :disabled="canBind(row)"
              :content="row.status === 'failed' ? `${row.failKind === 'transcode' ? '转码' : '上传'}失败，需先重新转码` : '当前状态不支持绑定'"
              placement="top"
            >
              <span v-if="hasVideoEdit">
                <el-button link type="primary" :disabled="!canBind(row)" @click="onBind(row)">绑定商品</el-button>
              </span>
            </el-tooltip>
            <el-tooltip
              :disabled="canPublish(row)"
              :content="row.status === 'failed' ? '视频处理失败，无法发布' : '只有「可发布」状态才能发布'"
              placement="top"
            >
              <span v-if="hasVideoEdit">
                <el-button link type="success" :disabled="!canPublish(row)" @click="onPublish(row)">发布</el-button>
              </span>
            </el-tooltip>
            <el-button v-if="canRetry(row) && hasVideoEdit" link type="warning" @click="onRetry(row)">重新转码</el-button>
            <el-button v-if="hasVideoEdit" link type="info" @click="onToggle(row)">
              {{ row.status === 'disabled' ? '恢复' : '停用' }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager v-model:page-num="pageNum" :total="total" :page-size="20" unit="个视频" @update:page-num="load" />
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.fail-alert { margin-bottom: 0; }
.tool-row { border-bottom: 1px solid var(--line); }
.sub-row { padding-top: 10px; }
.w-search { width: 240px; }
.video-table :deep(th.el-table__cell) { background: var(--bg) !important; }
.v-cell { display: flex; align-items: center; gap: 10px; }
.v-cover {
  position: relative;
  width: 72px;
  height: 48px;
  flex: 0 0 auto;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg);
  img { width: 100%; height: 100%; object-fit: cover; }
  .v-cover-empty { display: block; line-height: 48px; text-align: center; font-size: var(--fs-xs); color: var(--ink-3); }
  .v-dur {
    position: absolute; right: 3px; bottom: 3px;
    padding: 0 4px; border-radius: var(--radius-sm);
    background: rgb(0 0 0 / 0.6); color: #fff; font-size: var(--fs-xs); line-height: 15px;
  }
}
.v-title { font-size: var(--fs-sm); font-weight: var(--fw-medium); }
.v-sub { margin-top: 2px; font-size: var(--fs-xs); color: var(--ink-3); }
.fail-reason {
  margin-left: 6px;
  color: var(--red);
  font-size: var(--fs-xs);
  cursor: help;
  text-decoration: underline dotted;
}
</style>
