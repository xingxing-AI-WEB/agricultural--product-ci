<script setup lang="ts">
/**
 * 商品多媒体编辑器（《商品详情处理方案》第二阶段）
 *
 * 一个商品只有一套媒体列表：视频 + 图片按同一顺序进详情页轮播。
 * - 拖拽排序：第一项就是买家详情页首屏
 * - 图片可指定「商品封面」（列表/分享卡片用它，和轮播顺序是两个独立概念）
 * - 视频上传后异步转码（720×720 + 自动封面），转码完成前不会出现在买家端
 * - 图片最多 6 张（含封面）、视频最多 1 个
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { goodsApi, type GoodsMediaItem } from '@/api/goods'
import { MAX_VIDEO_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_MB } from '@/config/upload'

const props = withDefaults(
  defineProps<{ modelValue: GoodsMediaItem[]; goodsId?: number; maxImages?: number }>(),
  { goodsId: 0, maxImages: 6 },
)
const emit = defineEmits<{ 'update:modelValue': [value: GoodsMediaItem[]] }>()

const items = computed<GoodsMediaItem[]>(() => props.modelValue || [])
const imageCount = computed(() => items.value.filter((m) => m.type === 'image').length)
const videoCount = computed(() => items.value.filter((m) => m.type === 'video').length)
const hasPending = computed(() =>
  items.value.some(
    (m) => m.type === 'video' && ['uploaded', 'queued', 'processing'].includes(String(m.status || '')),
  ),
)

const imageInput = ref<HTMLInputElement>()
const videoInput = ref<HTMLInputElement>()
const uploadingImage = ref(false)
const uploadingVideo = ref(false)
const replaceIndex = ref(-1)
const draggingIndex = ref(-1)
const overIndex = ref(-1)
const previewItem = ref<GoodsMediaItem | null>(null)
const previewVisible = ref(false)

function openPreview(item: GoodsMediaItem): void {
  previewItem.value = item
  previewVisible.value = true
}

let pollTimer: number | undefined

function commit(list: GoodsMediaItem[]): void {
  emit(
    'update:modelValue',
    list.map((m, i) => ({ ...m, sort: i * 10 })),
  )
}

/** 视频缩略图左上角的状态标签文字：转码完成显示「已转码」，失败红标，其余显示后端状态文案 */
function videoStatusText(item: GoodsMediaItem): string {
  if (item.status === 'ready') return '已转码'
  if (item.status === 'failed') return '转码失败'
  return item.statusText || '转码中'
}

/* ---------------- 拖拽排序 ---------------- */

function onDragStart(index: number): void {
  draggingIndex.value = index
}

function onDragOver(index: number, e: DragEvent): void {
  e.preventDefault()
  overIndex.value = index
}

function onDrop(index: number): void {
  const from = draggingIndex.value
  draggingIndex.value = -1
  overIndex.value = -1
  if (from < 0 || from === index) return
  const list = [...items.value]
  const [moved] = list.splice(from, 1)
  list.splice(index, 0, moved)
  commit(list)
}

function onDragEnd(): void {
  draggingIndex.value = -1
  overIndex.value = -1
}

/** 前后移一位：拖拽之外的可访问排序入口（键盘/触屏同样可用） */
function moveItem(index: number, delta: number): void {
  const to = index + delta
  const list = [...items.value]
  if (to < 0 || to >= list.length) return
  const [moved] = list.splice(index, 1)
  list.splice(to, 0, moved)
  commit(list)
}

/* ---------------- 图片上传 ---------------- */

function pickImage(index = -1): void {
  if (uploadingImage.value) return
  replaceIndex.value = index
  imageInput.value?.click()
}

/** 浏览器端压缩到 ≤500KB（与 ImageUploader 同口径，避免宽图传上去被服务端拒） */
function compress(file: File, maxBytes = 500 * 1024): Promise<{ data: string; ext: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      const canvas = document.createElement('canvas')
      let w = img.naturalWidth
      let h = img.naturalHeight
      const maxSide = 1600
      if (Math.max(w, h) > maxSide) {
        const scale = maxSide / Math.max(w, h)
        w = Math.round(w * scale)
        h = Math.round(h * scale)
      }
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('浏览器不支持图片压缩'))
        return
      }
      ctx.drawImage(img, 0, 0, w, h)
      let quality = 0.86
      let data = canvas.toDataURL('image/jpeg', quality)
      while (data.length * 0.75 > maxBytes && quality > 0.5) {
        quality -= 0.08
        data = canvas.toDataURL('image/jpeg', quality)
      }
      if (data.length * 0.75 > maxBytes) {
        const scale = Math.sqrt(maxBytes / (data.length * 0.75))
        canvas.width = Math.max(200, Math.round(w * scale))
        canvas.height = Math.max(200, Math.round(h * scale))
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        data = canvas.toDataURL('image/jpeg', 0.72)
      }
      resolve({ data: data.split(',')[1] || '', ext: 'jpg' })
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('图片读取失败'))
    }
    img.src = url
  })
}

async function onImageFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return
  if (replaceIndex.value < 0 && imageCount.value + files.length > props.maxImages) {
    ElMessage.warning(`图片最多 ${props.maxImages} 张（含封面），请先删除多余图片`)
    return
  }
  uploadingImage.value = true
  try {
    for (const file of files) {
      const { data, ext } = await compress(file)
      const res = await goodsApi.uploadImage({ data, ext, scene: 'goods' })
      const list = [...items.value]
      if (replaceIndex.value > -1 && list[replaceIndex.value]) {
        list[replaceIndex.value] = { ...list[replaceIndex.value], url: res.url, thumbnailUrl: res.url, status: 'ready' }
      } else {
        list.push({
          id: 0,
          type: 'image',
          role: 'gallery',
          url: res.url,
          posterUrl: '',
          thumbnailUrl: res.url,
          status: 'ready',
          statusText: '可发布',
        })
      }
      commit(list)
    }
    ElMessage.success('图片已上传')
  } catch (err) {
    ElMessage.error((err as Error)?.message || '图片上传失败，请重试')
  } finally {
    uploadingImage.value = false
    replaceIndex.value = -1
  }
}

function useSampleImage(): void {
  if (imageCount.value >= props.maxImages) {
    ElMessage.warning(`图片最多 ${props.maxImages} 张（含封面）`)
    return
  }
  goodsApi
    .uploadImage()
    .then((res) => {
      const list = [...items.value]
      list.push({
        id: 0,
        type: 'image',
        role: 'gallery',
        url: res.url,
        posterUrl: '',
        thumbnailUrl: res.url,
        status: 'ready',
        statusText: '可发布',
      })
      commit(list)
      ElMessage.success('已使用示例图')
    })
    .catch(() => ElMessage.error('示例图获取失败，请重试'))
}

/* ---------------- 视频上传与转码 ---------------- */

function pickVideo(): void {
  if (uploadingVideo.value) return
  if (videoCount.value >= 1) {
    ElMessage.warning('一个商品最多 1 个视频，请先删除现有视频')
    return
  }
  videoInput.value?.click()
}

async function onVideoFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!/\.(mp4|mov)$/i.test(file.name)) {
    ElMessage.warning('商品视频仅支持 MP4 / MOV')
    return
  }
  if (file.size > MAX_VIDEO_UPLOAD_BYTES) {
    ElMessage.warning(`商品视频不能超过 ${MAX_VIDEO_UPLOAD_MB}MB`)
    return
  }
  uploadingVideo.value = true
  try {
    const res = await goodsApi.uploadVideo(file, file.name, props.goodsId || undefined)
    const list = [...items.value]
    list.unshift({
      id: res.mediaId || res.id,
      type: 'video',
      role: 'product_video',
      // mock / 直接可用的上传会同步返回 url；真实转码链路返回空，等轮询补齐
      url: res.url || '',
      posterUrl: (res as { posterUrl?: string }).posterUrl || '',
      status: res.status || 'queued',
      statusText: res.statusText || '排队中',
    })
    commit(list)
    ElMessage.success('视频已上传，正在后台转码（720×720），完成后自动生成封面')
    startPolling()
  } catch (err) {
    ElMessage.error((err as Error)?.message || '视频上传失败，请重试')
  } finally {
    uploadingVideo.value = false
  }
}

function mergeStatus(rows: (GoodsMediaItem & { missing?: boolean })[]): void {
  let changed = false
  const list = items.value.map((m) => {
    if (m.type !== 'video') return m
    const row = rows.find((r) => r.id === m.id)
    if (!row || row.missing) return m
    changed = true
    return {
      ...m,
      url: row.url || m.url,
      posterUrl: row.posterUrl || m.posterUrl,
      status: row.status || m.status,
      statusText: row.statusText || m.statusText,
      errorMessage: row.errorMessage || '',
      durationMs: row.durationMs || m.durationMs,
    }
  })
  if (changed) commit(list)
}

async function pollOnce(): Promise<void> {
  const ids = items.value
    .filter((m) => m.type === 'video' && m.id > 0 && ['uploaded', 'queued', 'processing'].includes(String(m.status || '')))
    .map((m) => m.id)
  if (!ids.length) {
    stopPolling()
    return
  }
  let rows: (GoodsMediaItem & { missing?: boolean })[] = []
  try {
    rows = await goodsApi.mediaStatus(ids)
    mergeStatus(rows)
  } catch {
    // 轮询失败不打断编辑：下一轮会再试
    return
  }
  /*
   * 不能依赖 hasPending.value：commit 是向父组件 emit，props 回写要等下一次渲染，
   * 这里刚 merge 完读到的仍是旧列表，成功提示会被吞掉；下一轮 ids 为空又提前 return。
   * 直接看本轮接口返回的状态。
   */
  const stillPending = rows.some(
    (r) => !r.missing && ['uploaded', 'queued', 'processing'].includes(String(r.status || '')),
  )
  if (rows.some((r) => !r.missing && r.status === 'failed')) {
    stopPolling()
    ElMessage.error('视频转码失败，请查看原因后重新转码')
    return
  }
  if (!stillPending) {
    stopPolling()
    ElMessage.success('视频转码完成，可以保存商品了')
  }
}

function startPolling(): void {
  stopPolling()
  pollTimer = window.setInterval(pollOnce, 3000)
  pollOnce()
}

function stopPolling(): void {
  if (pollTimer) window.clearInterval(pollTimer)
  pollTimer = undefined
}

async function retranscode(item: GoodsMediaItem): Promise<void> {
  if (!item.id) {
    ElMessage.warning('该视频没有转码记录，请重新上传')
    return
  }
  try {
    await goodsApi.retranscodeMedia(item.id)
    const list = items.value.map((m): GoodsMediaItem =>
      m.id === item.id
        ? { ...m, status: 'queued', statusText: '排队中', errorMessage: '' }
        : m,
    )
    commit(list)
    startPolling()
    ElMessage.success('已重新提交转码')
  } catch (err) {
    ElMessage.error((err as Error)?.message || '重新转码失败')
  }
}

/* ---------------- 其他操作 ---------------- */

function setCover(index: number): void {
  const list = items.value.map((m, i): GoodsMediaItem => {
    if (m.type !== 'image') return m
    const role: GoodsMediaItem['role'] = i === index ? 'cover' : 'gallery'
    return { ...m, role }
  })
  commit(list)
  ElMessage.success('已设为商品封面（商品列表与分享卡片使用）')
}

async function removeItem(index: number): Promise<void> {
  const item = items.value[index]
  if (!item) return
  if (item.type === 'video') {
    try {
      await ElMessageBox.confirm('确认删除这个商品视频？删除后买家详情页不再展示视频。', '删除视频', {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
      })
    } catch {
      return
    }
    // 草稿行（还没挂到商品上）直接物理删；已挂商品的由保存商品统一清理（服务端会拒绝）
    if (item.id > 0) {
      try {
        await goodsApi.deleteMedia(item.id)
      } catch {
        /* 已挂商品时服务端会拒绝，交给保存流程 */
      }
    }
  }
  const list = [...items.value]
  list.splice(index, 1)
  commit(list)
}

function durationText(ms?: number): string {
  const sec = Math.round(Number(ms || 0) / 1000)
  if (!sec) return ''
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
}

watch(hasPending, (pending) => {
  if (pending) startPolling()
})

onMounted(() => {
  if (hasPending.value) startPolling()
})

onBeforeUnmount(stopPolling)
</script>

<template>
  <div class="media-editor">
    <div class="grid">
      <div
        v-for="(item, index) in items"
        :key="`${item.type}-${item.id}-${index}`"
        class="card"
        :class="{ dragging: draggingIndex === index, over: overIndex === index }"
        draggable="true"
        @dragstart="onDragStart(index)"
        @dragover="onDragOver(index, $event)"
        @drop="onDrop(index)"
        @dragend="onDragEnd"
      >
        <template v-if="item.type === 'image'">
          <img class="thumb" :src="item.thumbnailUrl || item.url" alt="商品图" />
          <span v-if="item.role === 'cover'" class="tag-cover">封面</span>
        </template>

        <template v-else>
          <div class="thumb video" @click="item.url && openPreview(item)">
            <img v-if="item.posterUrl" :src="item.posterUrl" alt="视频封面" />
            <div v-else class="video-ph">
              <span class="tri"></span>
            </div>
            <span v-if="durationText(item.durationMs)" class="duration">{{ durationText(item.durationMs) }}</span>
          </div>
          <span
            class="tag-video"
            :class="item.status === 'ready' ? 'ok' : (item.status === 'failed' ? 'err' : 'wait')"
            :title="item.errorMessage || ''"
          >
            {{ videoStatusText(item) }}
          </span>
        </template>

        <!-- 顶部悬浮操作：设为封面 / 前移 / 后移 / 删除（拖动同样可排序） -->
        <div class="card-ops">
          <button
            v-if="item.type === 'image'"
            class="ico"
            :class="{ on: item.role === 'cover' }"
            type="button"
            title="设为封面"
            @click.stop="setCover(index)"
          >
            <el-icon><StarFilled /></el-icon>
          </button>
          <button class="ico" type="button" title="前移" :disabled="index === 0" @click.stop="moveItem(index, -1)">
            <el-icon><ArrowLeft /></el-icon>
          </button>
          <button
            class="ico"
            type="button"
            title="后移"
            :disabled="index === items.length - 1"
            @click.stop="moveItem(index, 1)"
          >
            <el-icon><ArrowRight /></el-icon>
          </button>
          <button class="ico" type="button" title="删除" @click.stop="removeItem(index)">
            <el-icon><Delete /></el-icon>
          </button>
        </div>

        <!-- 视频转码失败：单独一行给出重新转码入口 -->
        <div v-if="item.type === 'video' && item.status === 'failed'" class="card-foot">
          <el-button size="small" text type="warning" @click="retranscode(item)">重新转码</el-button>
        </div>
        <div v-else-if="item.type === 'image'" class="card-foot">
          <el-button size="small" text type="primary" @click="pickImage(index)">替换</el-button>
        </div>
        <div v-else class="card-foot">
          <el-button size="small" text :disabled="!item.url" @click="openPreview(item)">预览</el-button>
        </div>
      </div>

      <!-- 添加位：虚线框 + 号 -->
      <button class="add-tile" type="button" @click="pickImage(-1)">
        <el-icon class="add-ic"><Plus /></el-icon>
        <span>添加</span>
      </button>
    </div>

    <div class="foot-tip">
      最多 6 张图 + 1 个视频，视频转码完成后买家才可见。拖动卡片可调整展示顺序，第一项就是买家详情页首屏。
    </div>

    <div class="helper-row">
      <el-button size="small" :loading="uploadingImage" :disabled="imageCount >= maxImages" @click="pickImage(-1)">
        上传图片
      </el-button>
      <el-button size="small" :disabled="imageCount >= maxImages" @click="useSampleImage">用示例图</el-button>
      <el-button size="small" :loading="uploadingVideo" :disabled="videoCount >= 1" @click="pickVideo">
        上传视频
      </el-button>
      <span class="text-dim counter">图片 {{ imageCount }}/{{ maxImages }} · 视频 {{ videoCount }}/1</span>
    </div>

    <div class="foot-note">
      图片建议 1:1（1080×1080，≤500KB）；视频 MP4/MOV、≤{{ MAX_VIDEO_UPLOAD_MB }}MB、≤3 分钟，上传后自动转码为 720×720
      并生成封面。转码完成后才会在买家端展示。
    </div>

    <el-dialog v-model="previewVisible" title="视频预览" width="480px" destroy-on-close>
      <video v-if="previewItem?.url" :src="previewItem.url" controls autoplay style="width: 100%" />
      <div v-else class="preview-tip">视频还在转码，完成后可预览</div>
    </el-dialog>

    <input ref="imageInput" type="file" accept="image/*" multiple hidden @change="onImageFile" />
    <input ref="videoInput" type="file" accept=".mp4,.mov,video/mp4,video/quicktime" hidden @change="onVideoFile" />
  </div>
</template>

<style scoped lang="scss">
.media-editor {
  width: 100%;
}

.grid {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

/* 单张卡片：148×148 方形缩略图，圆角 6，顶部悬浮操作条（设计稿 A01） */
.card {
  position: relative;
  width: 152px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  padding: 4px;
  background: hsl(var(--card));
  transition: border-color 0.15s, box-shadow 0.15s;

  &.dragging {
    opacity: 0.5;
  }

  &.over {
    border-color: hsl(var(--primary));
    box-shadow: 0 0 0 2px hsl(var(--primary) / 0.16);
  }
}

.thumb {
  width: 100%;
  height: 144px;
  object-fit: cover;
  border-radius: var(--radius-sm);
  display: block;
  background: hsl(var(--muted));

  &.video {
    position: relative;
    cursor: zoom-in;
    overflow: hidden;

    img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
  }
}

.video-ph {
  width: 100%;
  height: 100%;
  background: #1b1a17;
  display: flex;
  align-items: center;
  justify-content: center;
}

.tri {
  width: 0;
  height: 0;
  border-top: 14px solid transparent;
  border-bottom: 14px solid transparent;
  border-left: 22px solid rgba(255, 255, 255, 0.82);
}

.duration {
  position: absolute;
  right: 6px;
  bottom: 6px;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  font-size: 11px;
}

/* 封面标记 / 转码状态：缩略图左下角的小标签 */
.tag-cover,
.tag-video {
  position: absolute;
  left: 8px;
  top: 8px;
  z-index: 2;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
}

.tag-cover {
  background: var(--green-700);
  color: #fff;
}

.tag-video {
  &.ok {
    background: hsl(148 40% 30% / 0.9);
    color: #fff;
  }

  &.wait {
    background: var(--amber-100);
    color: var(--amber-700);
  }

  &.err {
    background: var(--red-100);
    color: var(--red);
  }
}

/* 顶部悬浮图标操作条：设为封面 / 前移 / 后移 / 删除（设计稿 A01 为常显） */
.card-ops {
  position: absolute;
  right: 8px;
  top: 8px;
  z-index: 3;
  display: flex;
  gap: 2px;
  padding: 2px;
  border-radius: var(--radius-sm);
  background: rgba(255, 255, 255, 0.92);
  transition: opacity 0.15s ease;
}

.ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--ink-2);
  font-size: 12px;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;

  &:hover:not(:disabled) {
    background: hsl(var(--muted));
    color: var(--ink);
  }

  &.on {
    color: var(--amber-500);
  }

  &:disabled {
    color: var(--ink-3);
    cursor: not-allowed;
  }
}

.card-foot {
  display: flex;
  justify-content: center;
  padding: 2px 0 0;
  min-height: 24px;
}

/* 添加位：虚线方框 */
.add-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 152px;
  height: 176px;
  padding: 0;
  border: 1px dashed hsl(var(--border));
  border-radius: var(--radius-md);
  background: hsl(var(--card));
  color: var(--ink-3);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease;

  &:hover {
    border-color: hsl(var(--primary));
    color: hsl(var(--primary));
  }
}

.add-ic {
  font-size: 18px;
}

.foot-tip {
  margin-top: 10px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ink-3);
}

.helper-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}

.counter {
  font-size: 12px;
}

.foot-note {
  margin-top: 8px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink-3);
}

.preview-tip {
  padding: 24px;
  text-align: center;
  color: var(--ink-3);
}
</style>
