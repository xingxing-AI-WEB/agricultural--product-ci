<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { farmerApi, farmerVideoApi, type FarmerDetail } from '@/api/farmer'
import { abortChunkUpload, fileFingerprint, UploadAborted } from '@/utils/uploadChunk'
import { CERT_STATUS, PERM } from '@/config/constants'
import { fen2yuan, formatWan } from '@/utils/money'
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）
import { dedupeRegionText } from '@/utils/region'
import { formatDateTime } from '@/utils/date'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'

const route = useRoute()
const router = useRouter()
const user = useUserStore()

const farmerId = computed(() => Number(route.params.id))
const detail = ref<FarmerDetail | null>(null)
const loading = ref(false)
const materialVisible = ref(false)
const material = ref<{ type: string; name: string; url: string } | null>(null)

const canViewMaterial = computed(() => user.hasPerm(PERM.FARMER_MATERIAL_VIEW))

function certMeta(status: number) {
  return CERT_STATUS[status] ?? { text: '未知', tone: 'n' as const }
}

async function load(): Promise<void> {
  loading.value = true
  try {
    detail.value = await farmerApi.detail(farmerId.value)
  } finally {
    loading.value = false
  }
}

async function viewMaterial(type: string): Promise<void> {
  try {
    const res = await farmerApi.material(farmerId.value, type)
    material.value = res
    materialVisible.value = true
    ElMessage.info('本次查看已写入材料访问日志（可被农户查询）')
  } catch {
    /* 无权限 403 / 材料已删除 41001 由 request 层提示 */
  }
}

/* ---------------- 代编辑故事文案（F 批次代发布） ---------------- */

const storyDialog = reactive({
  visible: false,
  saving: false,
  story: '',
})

async function onEditStory(): Promise<void> {
  try {
    const res = await farmerApi.getStory(farmerId.value)
    storyDialog.story = res.story
    storyDialog.visible = true
  } catch {
    /* 404 由 request 层提示 */
  }
}

async function onStorySubmit(): Promise<void> {
  if (!storyDialog.story.trim()) {
    ElMessage.warning('请填写故事文案')
    return
  }
  storyDialog.saving = true
  try {
    await farmerApi.saveStory({ farmerId: farmerId.value, story: storyDialog.story.trim() })
    ElMessage.success('已保存，小程序首页故事流即时生效')
    storyDialog.visible = false
  } finally {
    storyDialog.saving = false
  }
}

/* ---------------- 故事视频（C 端故事流视频通道） ---------------- */

const videoDialog = reactive({
  visible: false,
  uploading: false,
  saving: false,
  file: null as File | null,
  duration: 0,
  /**
   * 问题11：上传/保存失败必须**区分**并持久显示，不能静默关窗。
   * failKind = 'upload'（文件没传上去）/ 'save'（传上去了但没挂到农户）/ ''（无失败）
   */
  failKind: '' as '' | 'upload' | 'save',
  failReason: '',
  /**
   * 上传进度（2026-11-27 性能优化）：0~100；-1 = 不确定态（progressEvent.total 未知），
   * 不确定态 UI 按字节数显示「已传 X MB / 共 Y MB」。
   */
  progress: -1,
  loadedBytes: 0,
  totalBytes: 0,
})

/** 本地视频 object URL：读完 duration / 换文件 / 读取失败都要 revoke，否则 120MB 文件句柄挂着不放 */
let videoObjUrl = ''
/** 上传取消信号：上传中点「取消上传」中断请求（中断不算失败，不落 failed 资产） */
let uploadAbort: AbortController | null = null

/** 释放 object URL；带 url 参数时只释放那一个（旧文件的迟到回调不能误伤新文件的 URL） */
function releaseVideoObjUrl(url?: string): void {
  const target = url ?? videoObjUrl
  if (!target) return
  URL.revokeObjectURL(target)
  if (videoObjUrl === target) videoObjUrl = ''
}

/** 字节 → MB 文案（上传进度兜底展示） */
function fmtMB(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

function onOpenVideo(): void {
  videoDialog.file = null
  videoDialog.duration = 0
  videoDialog.failKind = ''
  videoDialog.failReason = ''
  videoDialog.progress = -1
  videoDialog.loadedBytes = 0
  videoDialog.totalBytes = 0
  // 上次可能只选了文件没传：object URL 顺手释放
  releaseVideoObjUrl()
  videoDialog.visible = true
}

function onPickVideo(e: Event): void {
  const input = e.target as HTMLInputElement
  const f = input.files?.[0]
  videoDialog.file = null
  videoDialog.duration = 0
  // 选新文件前先释放上一次的 object URL（含上次读 metadata 失败/还没回来的残留）
  releaseVideoObjUrl()
  if (!f) return
  if (!/\.mp4$/i.test(f.name)) {
    ElMessage.warning('仅支持 mp4 格式（微信 video 组件最稳的容器）')
    input.value = ''
    return
  }
  if (f.size > 120 * 1024 * 1024) {
    ElMessage.warning('视频不能超过 120MB')
    input.value = ''
    return
  }
  videoDialog.file = f
  // 从本地元数据读时长，免得运营再手动填
  const url = URL.createObjectURL(f)
  videoObjUrl = url
  const el = document.createElement('video')
  el.preload = 'metadata'
  el.onloadedmetadata = () => {
    // 迟到的旧文件回调不能覆盖新文件的时长（换文件竞态）；旧 URL 在换文件时已释放
    if (videoObjUrl !== url) return
    videoDialog.duration = Math.round(el.duration || 0)
    // 读完 duration 立即释放：120MB 的文件引用不能挂在页面生命周期上
    releaseVideoObjUrl(url)
  }
  // 坏文件/不支持的编码读不到元数据：同样要释放，否则 object URL 一直挂着
  el.onerror = () => {
    if (videoObjUrl !== url) return
    releaseVideoObjUrl(url)
  }
  el.src = url
}

/** 上传中取消：中断请求（连同自动重试）。中断不算失败，不落 failed 资产 */
function onCancelUpload(): void {
  uploadAbort?.abort()
}

async function onVideoSubmit(): Promise<void> {
  if (!videoDialog.file) {
    ElMessage.warning('请选择 mp4 视频文件')
    return
  }
  videoDialog.uploading = true
  // 每次提交前清掉上次的失败态，避免旧原因误导
  videoDialog.failKind = ''
  videoDialog.failReason = ''
  videoDialog.progress = -1
  videoDialog.loadedBytes = 0
  const file = videoDialog.file
  videoDialog.totalBytes = file.size
  /** 取消收口：回到无失败态 —— 中断不算失败，不落 failed 资产 */
  const cancelled = (): void => {
    uploadAbort = null
    videoDialog.uploading = false
    videoDialog.progress = -1
    ElMessage.info('已取消上传')
  }
  let up: { url: string; bytes: number } | null = null
  /*
   * 120MB 走**分片上传**（服务端 server/src/uploadChunked.js，见 utils/uploadChunk.ts）：
   * 每片 4MB，失败只重传缺的片；`uploadId` 跨次尝试保留 → 重试是**断点续传**而不是从 0 开始。
   * 这比整块 postRaw 的「全量重传」省掉最多 (n-1)/n 的重复流量。
   *
   * 跨刷新续传由 uploadVideoChunked 按文件指纹存 localStorage 处理：
   * 刷新页面后重选同一个文件，仍从上次的分片继续。
   */
  const fp = fileFingerprint(file.name, file)
  let resumeId = ''
  const maxAttempts = 2
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const ac = new AbortController()
    uploadAbort = ac
    try {
      const r = await farmerVideoApi.uploadChunked({
        name: file.name,
        file,
        uploadId: resumeId,
        signal: ac.signal,
        onProgress: (pct, loaded, total) => {
          videoDialog.progress = pct
          videoDialog.loadedBytes = loaded
          // total=0（未知长度）时用本地文件大小兜底展示
          videoDialog.totalBytes = total > 0 ? total : file.size
        },
      })
      up = { url: r.url, bytes: r.bytes }
      resumeId = r.uploadId
      break
    } catch (e) {
      // 用户点「取消上传」：中断不算失败，不落 failed 资产，也不留会话垃圾
      if (ac.signal.aborted || e instanceof UploadAborted) {
        void abortChunkUpload(resumeId, fp)
        cancelled()
        return
      }
      /*
       * 分片会话号记下来：下一次尝试从断点续传，
       * 已传成功的片不会重发（服务端 init 会返回 received 列表）。
       */
      const sid = (e as { uploadId?: string })?.uploadId
      if (sid) resumeId = sid
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 1500 * 2 ** (attempt - 1)))
        // 退避等待期间被取消 → 同样按「取消」收口，不能再发起一次上传
        if (!ac.signal.aborted) continue
        void abortChunkUpload(resumeId, fp)
        cancelled()
        return
      }
      /*
       * 问题11：上传失败要停在这里，**不能**继续走保存 ——
       * 保存会把空 videoUrl 挂到农户上，C 端故事流就变成「有视频但播不出来」。
       */
      videoDialog.uploading = false
      videoDialog.failKind = 'upload'
      videoDialog.failReason = (e as Error)?.message || '视频上传失败，请检查网络后重试'
      return
    }
  }
  uploadAbort = null
  videoDialog.uploading = false
  if (!up) return
  videoDialog.saving = true
  try {
    await farmerVideoApi.save({
      farmerId: farmerId.value,
      videoUrl: up.url,
      videoPoster: '',
      videoDurationSec: videoDialog.duration,
    })
    ElMessage.success('故事视频已保存，小程序首页故事流即时生效')
    videoDialog.visible = false
  } catch (e) {
    /*
     * 问题11：上传成功但挂载失败同样是失败态，必须让运营看见，不能静默关窗 ——
     * 原来这里只靠 request 层弹个 toast，弹完就关窗，运营不知道视频到底挂上没有。
     */
    videoDialog.failKind = 'save'
    videoDialog.failReason = (e as Error)?.message || '视频已上传，但保存到农户失败，请重试'
  } finally {
    videoDialog.uploading = false
    videoDialog.saving = false
  }
}

onMounted(load)
</script>

<template>
  <div v-loading="loading" class="page">
    <PanelCard>
      <template #extra>
        <el-button v-perm="PERM.FARMER_STORY_EDIT" type="primary" plain @click="onEditStory">代编辑故事</el-button>
        <el-button v-perm="PERM.FARMER_STORY_EDIT" plain @click="onOpenVideo">故事视频</el-button>
        <el-button @click="router.back()">返回</el-button>
      </template>
      <div v-if="detail" class="head">
        <div class="left">
          <span class="avatar"><el-icon><User /></el-icon></span>
          <div>
            <div class="name">
              {{ detail.name }}
              <StatusBadge :tone="certMeta(detail.certStatus).tone" :text="certMeta(detail.certStatus).text" />
            </div>
            <div class="sub">{{ dedupeRegionText(detail.region) }} · {{ detail.disabilityType }} · {{ detail.manageType }}</div>
          </div>
        </div>
        <div class="right">
          <div class="k"><span>累计增收</span><b class="price">{{ formatWan(detail.incomeFen) }}</b></div>
          <div class="k"><span>在售商品</span><b>{{ detail.goodsCount }} 款</b></div>
        </div>
      </div>
    </PanelCard>

    <div class="two-col">
      <PanelCard title="认证信息">
        <el-descriptions :column="1" border size="small">
          <el-descriptions-item label="联系电话">{{ detail?.phone }}</el-descriptions-item>
          <el-descriptions-item label="提交时间">{{ formatDateTime(detail?.submitTime) }}</el-descriptions-item>
          <el-descriptions-item label="审核时间">{{ formatDateTime(detail?.auditTime) }}</el-descriptions-item>
          <el-descriptions-item label="驳回原因">{{ detail?.auditReason || '—' }}</el-descriptions-item>
        </el-descriptions>

        <div class="material-box">
          <div class="mb-title">认证原始材料（敏感）</div>
          <el-alert
            v-if="detail?.materialDeleted"
            type="success"
            :closable="false"
            show-icon
            title="已按合规要求处理"
            description="身份证/残疾证原图已删除或匿名化；食品/生鲜类目资质保留存档用于平台合规。仅保留脱敏值与审核结论（C-1）。"
          />
          <template v-else>
            <div class="mb-tip">
              查看需独立权限 <code>farmer:material:view</code>，并会写入不可篡改的访问日志。
            </div>
            <div class="mb-ops">
              <el-button v-perm="PERM.FARMER_MATERIAL_VIEW" size="small" @click="viewMaterial('id_card')">
                查看身份证
              </el-button>
              <el-button v-perm="PERM.FARMER_MATERIAL_VIEW" size="small" @click="viewMaterial('disability_card')">
                查看残疾证
              </el-button>
              <el-button v-perm="PERM.FARMER_MATERIAL_VIEW" size="small" @click="viewMaterial('food_license')">
                查看食品/生鲜资质
              </el-button>
              <span v-if="!canViewMaterial" class="text-dim">当前账号无材料查看权限</span>
            </div>
          </template>
        </div>
      </PanelCard>

      <PanelCard title="在售商品">
        <el-table :data="detail?.goods ?? []" size="small" empty-text="暂无在售商品">
          <el-table-column label="商品" min-width="180" prop="name" show-overflow-tooltip />
          <el-table-column label="价格" width="100">
            <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.priceFen) }}</span></template>
          </el-table-column>
          <el-table-column label="库存" width="80" prop="stock" />
          <el-table-column label="状态" width="90">
            <template #default="{ row }">
              <StatusBadge :tone="row.status === 1 ? 'g' : 'n'" :text="row.status === 1 ? '上架' : '下架'" />
            </template>
          </el-table-column>
        </el-table>

        <div class="income-title">增收明细（近 8 笔已完成订单）</div>
        <el-table :data="detail?.incomeList ?? []" size="small" empty-text="暂无增收记录">
          <el-table-column label="订单号" min-width="150" prop="orderNo" />
          <el-table-column label="日期" width="110" prop="date" />
          <el-table-column label="农户收益" width="120">
            <template #default="{ row }">
              <span class="price"><i>¥</i>{{ fen2yuan(row.incomeFen) }}</span>
            </template>
          </el-table-column>
        </el-table>
      </PanelCard>
    </div>

    <el-dialog v-model="materialVisible" :title="material?.name || '认证材料'" width="520px">
      <img v-if="material" class="material-img" :src="material.url" :alt="material.name" />
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="合规提示"
        description="本次查看已记录操作人 / IP / 地点 / 时间 / 对象 / 类型 / 用途，农户可查询。"
        style="margin-top: 12px"
      />
    </el-dialog>

    <el-dialog v-model="storyDialog.visible" title="代编辑故事文案" width="560px">
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="代发布说明"
        description="文案由运营代农户撰写，保存后小程序首页故事流即时生效；每次修改都会留痕到操作日志。"
        style="margin-bottom: 14px"
      />
      <el-input
        v-model="storyDialog.story" type="textarea" :rows="6" maxlength="500" show-word-limit
        placeholder="讲讲这位农户的故事：为什么种、种什么、怎么卖…"
      />
      <template #footer>
        <el-button @click="storyDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="storyDialog.saving" @click="onStorySubmit">保存</el-button>
      </template>
    </el-dialog>
    <!-- 上传中禁用右上角 × / 点遮罩 / Esc 关闭：半截文件没人想看到；要走就点「取消上传」 -->
    <el-dialog
      v-model="videoDialog.visible" title="故事视频" width="520px"
      :show-close="!videoDialog.uploading"
      :close-on-click-modal="!videoDialog.uploading"
      :close-on-press-escape="!videoDialog.uploading"
    >
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="竖版 mp4 直传"
        description="上传后小程序首页故事流即以视频播放这条故事；封面留空则自动用首个在售商品主图。"
        style="margin-bottom: 14px"
      />
      <input type="file" accept="video/mp4" @change="onPickVideo" />
      <div v-if="videoDialog.file" class="video-file">
        {{ videoDialog.file.name }}（{{ (videoDialog.file.size / 1024 / 1024).toFixed(1) }}MB
        <template v-if="videoDialog.duration">· {{ videoDialog.duration }} 秒</template>）
      </div>
      <!--
        上传进度（2026-11-27 性能优化）：替代纯转圈。
        pct=-1 不确定态（progressEvent.total 未知）按字节数兜底：「已传 X MB / 共 Y MB」。
      -->
      <div v-if="videoDialog.uploading" class="upload-progress">
        <el-progress v-if="videoDialog.progress >= 0" :percentage="videoDialog.progress" :stroke-width="10" />
        <div v-else class="upload-progress-text">
          已传 {{ fmtMB(videoDialog.loadedBytes) }} / 共 {{ fmtMB(videoDialog.totalBytes) }}
        </div>
      </div>
      <!--
        问题11：失败态必须明确区分「上传失败」/「保存失败」并持久显示，
        不能只弹个 toast 就关窗，让运营误以为已经挂上了。
      -->
      <el-alert
        v-if="videoDialog.failKind"
        type="error"
        :closable="false"
        show-icon
        style="margin: 12px 0"
        :title="videoDialog.failKind === 'upload' ? '上传失败' : '保存失败'"
        :description="videoDialog.failReason"
      />
      <template #footer>
        <!-- 上传中按钮换成「取消上传」（AbortController 中断）；中断不算失败，不落 failed 资产 -->
        <el-button v-if="videoDialog.uploading" @click="onCancelUpload">取消上传</el-button>
        <el-button v-else @click="videoDialog.visible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="videoDialog.uploading || videoDialog.saving"
          @click="onVideoSubmit"
        >
          {{ videoDialog.uploading ? '上传中…' : videoDialog.failKind === 'upload' ? '重新上传' : videoDialog.failKind === 'save' ? '重试保存' : '保存' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.head .left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.avatar {
  width: 46px;
  height: 46px;
  border-radius: 50%;
  background: var(--green-100);
  color: var(--green-700);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 20px;
}

.name {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: 'Noto Serif SC', serif;
  font-size: 17px;
  font-weight: 700;
}

.sub {
  margin-top: 4px;
  font-size: 12px;
  color: var(--ink-3);
}

.head .right {
  display: flex;
  gap: 26px;
}

.head .k {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--ink-2);

  b {
    font-size: 18px;
  }
}

.material-box {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px dashed var(--line);
}

.mb-title {
  font-weight: 500;
  margin-bottom: 8px;
}

.mb-tip {
  font-size: 12px;
  color: var(--ink-2);
  margin-bottom: 8px;

  code {
    background: var(--bg);
    padding: 1px 5px;
    border-radius: 4px;
    font-size: 11px;
  }
}

.mb-ops {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.income-title {
  margin: 16px 0 10px;
  font-weight: 500;
}

.material-img {
  width: 100%;
  border-radius: 10px;
  border: 1px solid var(--line);
}

.video-file {
  margin-top: 10px;
  font-size: 12px;
  color: var(--ink-2);
}

.upload-progress {
  margin: 12px 0;
}

.upload-progress-text {
  font-size: 12px;
  color: var(--ink-2);
}
</style>
