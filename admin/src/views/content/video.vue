<script setup lang="ts">
/**
 * 短视频内容管理（问题10、11）
 *
 * 问题10：顶部状态筛选栏原来被严重挤压 —— 改成 Flex + 自动换行（wrap）的胶囊按钮，
 *         空间不够就换行，绝不横向挤压；同时用 Grid 让列表区稳定。
 *
 * 问题11：上传/转码失败后列表里依然显示「待绑定」，用户误解。
 *         这里把失败态明确渲染成「上传失败」「转码失败」，并**阻断**后续
 *         「绑定商品」「发布」入口，避免产生脏数据或误导运营。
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
import Pager from '@/components/Pager.vue'

const user = useUserStore()
/**
 * 编辑权限：用 v-if 而不是 v-perm ——
 * v-perm 是移除节点，外层 el-tooltip 的空壳还在，仍能 hover 弹提示，看着像坏了。
 */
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

/**
 * 状态筛选（问题10）：胶囊按钮 + 自动换行。
 * 顺序按运营的处理动线排：先看要处理的（待绑定/等待/转码中），再看结果（可发布/已发布/失败）。
 */
const statusTabs = [
  { key: 'all', name: '全部' },
  { key: 'uploaded', name: '待绑定' },
  { key: 'queued', name: '等待处理' },
  { key: 'processing', name: '转码中' },
  { key: 'ready', name: '可发布' },
  { key: 'published', name: '已发布' },
  { key: 'failed', name: '失败' },
  { key: 'disabled', name: '已停用' },
]

const bizTabs = [
  { key: 'all', name: '全部来源' },
  { key: 'goods', name: '商品视频' },
  { key: 'farmer', name: '故事视频' },
]

/** 每个筛选项的数量，胶囊上直接带数字，运营一眼看到积压在哪 */
function countOf(key: string): number {
  if (!counts.value) return 0
  if (key === 'all') return counts.value.all
  return Number((counts.value as unknown as Record<string, number>)[key] ?? 0)
}

const failedCount = computed(() => countOf('failed'))

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await videoApi.list({
      status: query.status,
      bizType: query.bizType,
      keyword: query.keyword.trim(),
      pageNum: pageNum.value,
      pageSize: 20,
    })
    list.value = res.list
    total.value = res.total
    counts.value = res.counts
  } catch {
    // 服务端未实现/请求失败时给空列表 + 全局错误提示，不产生 unhandled rejection
    list.value = []
    total.value = 0
    counts.value = null
  } finally {
    loading.value = false
  }
}

function onFilterChange(): void {
  pageNum.value = 1
  load()
}

function meta(v: VideoItem) {
  return videoStatusMeta(v)
}

/**
 * 绑定商品（问题11）：失败态在这里被**阻断**。
 * 不只是禁用按钮 —— 即使有人绕过 UI 直接调接口，服务端也会拒绝。
 */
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
      type: 'warning',
      confirmButtonText: '确认发布',
      cancelButtonText: '取消',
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

onMounted(load)
</script>

<template>
  <div class="page">
    <!-- 失败积压提示：上传/转码失败必须一眼可见，不能埋在列表里 -->
    <el-alert
      v-if="failedCount > 0"
      type="error"
      :closable="false"
      show-icon
      class="fail-alert"
      :title="`有 ${failedCount} 个视频处理失败（上传失败 / 转码失败），失败视频已阻断「绑定商品」「发布」入口`"
    >
      <template #default>
        <el-button size="small" type="danger" plain @click="query.status = 'failed'; onFilterChange()">
          只看失败
        </el-button>
      </template>
    </el-alert>

    <PanelCard body-class="no-pad">
      <!--
        问题10：状态筛选栏。
        原来横向一行排不下被挤压，这里改成 flex-wrap 胶囊按钮 ——
        空间不够就自动换行，宁可多占一行也不让标签被压变形。
      -->
      <div class="filter-bar">
        <div class="filter-row wrap">
          <button
            v-for="t in statusTabs"
            :key="t.key"
            type="button"
            class="pill"
            :class="{ on: query.status === t.key, fail: t.key === 'failed' && failedCount > 0 }"
            @click="query.status = t.key; onFilterChange()"
          >
            {{ t.name }}
            <span class="pill-n">{{ countOf(t.key) }}</span>
          </button>
        </div>

        <div class="filter-row wrap sub">
          <button
            v-for="t in bizTabs"
            :key="t.key"
            type="button"
            class="pill ghost"
            :class="{ on: query.bizType === t.key }"
            @click="query.bizType = t.key; onFilterChange()"
          >
            {{ t.name }}
          </button>

          <div class="spacer" />

          <el-input
            v-model="query.keyword"
            placeholder="视频标题 / 商品名 / 农户名"
            clearable
            class="kw"
            @keyup.enter="onFilterChange"
            @clear="onFilterChange"
          />
          <el-button type="primary" @click="onFilterChange">查询</el-button>
        </div>
      </div>

      <el-table v-loading="loading" :data="list" empty-text="暂无视频" style="width: 100%">
        <el-table-column label="视频" min-width="240">
          <template #default="{ row }">
            <div class="v-cell">
              <div class="v-cover">
                <img v-if="row.coverUrl" :src="row.coverUrl" alt="" />
                <span v-else class="v-cover-empty">无封面</span>
                <span v-if="row.durationSec" class="v-dur">{{ row.durationSec }}s</span>
              </div>
              <div class="v-meta">
                <div class="v-title">{{ row.title }}</div>
                <div class="v-sub">
                  {{ row.bizType === 'goods' ? '商品' : '故事' }} · {{ row.bizName || '未绑定' }}
                </div>
              </div>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="状态" min-width="130">
          <template #default="{ row }">
            <!-- 问题11：失败态必须明确渲染成「上传失败 / 转码失败」，不是「待绑定」 -->
            <StatusBadge :tone="meta(row).tone" :text="meta(row).text" />
            <el-tooltip v-if="row.status === 'failed' && row.failReason" :content="row.failReason" placement="top">
              <span class="fail-reason">原因</span>
            </el-tooltip>
          </template>
        </el-table-column>

        <el-table-column label="转码进度" min-width="120">
          <template #default="{ row }">
            <el-progress
              v-if="row.status === 'processing'"
              :percentage="row.progress"
              :stroke-width="8"
            />
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>

        <el-table-column label="更新时间" min-width="150" prop="updateTime" />

        <el-table-column label="操作" min-width="230" fixed="right">
          <template #default="{ row }">
            <!--
              问题11：失败态下「绑定商品」「发布」**禁用**并给出原因，
              不让运营点出一个必然报错的动作，也不让脏数据进库。
            -->
            <el-tooltip
              :disabled="canBind(row)"
              :content="row.status === 'failed' ? `${row.failKind === 'transcode' ? '转码' : '上传'}失败，需先重新转码` : '当前状态不支持绑定'"
              placement="top"
            >
              <!-- v-perm 摘掉按钮后不留空 span：否则还能 hover 弹提示，像坏了 -->
              <span v-if="hasVideoEdit">
                <el-button
                  link
                  type="primary"
                  :disabled="!canBind(row)"
                  @click="onBind(row)"
                >
                  绑定商品
                </el-button>
              </span>
            </el-tooltip>

            <el-tooltip
              :disabled="canPublish(row)"
              :content="row.status === 'failed' ? '视频处理失败，无法发布' : '只有「可发布」状态才能发布'"
              placement="top"
            >
              <span v-if="hasVideoEdit">
                <el-button
                  link
                  type="success"
                  :disabled="!canPublish(row)"
                  @click="onPublish(row)"
                >
                  发布
                </el-button>
              </span>
            </el-tooltip>

            <el-button
              v-if="canRetry(row) && hasVideoEdit"
              link
              type="warning"
              @click="onRetry(row)"
            >
              重新转码
            </el-button>

            <el-button v-if="hasVideoEdit" link type="info" @click="onToggle(row)">
              {{ row.status === 'disabled' ? '恢复' : '停用' }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="20"
        unit="个视频"
        @update:page-num="load"
      />
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.fail-alert {
  margin-bottom: 12px;
}

/* ---------- 筛选栏（问题10）：flex-wrap 胶囊，空间不够自动换行 ---------- */
.filter-bar {
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);
}

.filter-row {
  display: flex;
  align-items: center;
  gap: 8px;

  /* 核心：允许换行，标签永远不被挤压变形 */
  &.wrap {
    flex-wrap: wrap;
    row-gap: 8px;
  }

  &.sub {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px dashed var(--line);
  }

  .spacer {
    flex: 1 1 auto;
    min-width: 8px;
  }

  .kw {
    width: 220px;
  }
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  /* 固定高度 + 不压缩：胶囊被挤压是最主要的观感问题 */
  height: 32px;
  padding: 0 14px;
  flex: 0 0 auto;
  white-space: nowrap;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface, #fff);
  color: var(--ink-2);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s ease;

  &:hover {
    border-color: var(--green-600, #3d8f5f);
    color: var(--green-700, #2e6b4a);
  }

  &.on {
    background: var(--green-700, #2e6b4a);
    border-color: var(--green-700, #2e6b4a);
    color: #fff;

    .pill-n {
      background: rgba(255, 255, 255, 0.22);
      color: #fff;
    }
  }

  /* 问题11：失败项有积压时把胶囊描红，运营一眼看到 */
  &.fail {
    border-color: #d64541;
    color: #d64541;
  }

  &.ghost {
    background: transparent;
    height: 28px;
    font-size: 12px;
  }

  .pill-n {
    min-width: 20px;
    padding: 0 6px;
    height: 18px;
    line-height: 18px;
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.06);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    text-align: center;
  }
}

/* ---------- 列表 ---------- */
.v-cell {
  display: flex;
  align-items: center;
  gap: 10px;
}

.v-cover {
  position: relative;
  width: 72px;
  height: 48px;
  flex: 0 0 auto;
  border-radius: 6px;
  overflow: hidden;
  background: #f0ece4;

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .v-cover-empty {
    display: block;
    line-height: 48px;
    text-align: center;
    font-size: 11px;
    color: var(--ink-3);
  }

  .v-dur {
    position: absolute;
    right: 3px;
    bottom: 3px;
    padding: 0 4px;
    border-radius: 3px;
    background: rgba(0, 0, 0, 0.6);
    color: #fff;
    font-size: 10px;
    line-height: 15px;
  }
}

.v-title {
  font-size: 13px;
  font-weight: 500;
}

.v-sub {
  margin-top: 2px;
  font-size: 12px;
  color: var(--ink-3);
}

.fail-reason {
  margin-left: 6px;
  color: #d64541;
  font-size: 12px;
  cursor: help;
  text-decoration: underline dotted;
}

.text-dim {
  color: var(--ink-3);
}
</style>
