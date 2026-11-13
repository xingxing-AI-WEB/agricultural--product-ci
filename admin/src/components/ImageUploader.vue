<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { goodsApi } from '@/api/goods'
import { BIZ } from '@/config/constants'

const props = withDefaults(
  defineProps<{
    modelValue: string
    width?: number
    height?: number
    hint?: string
    /** 压缩目标（KB）；打款凭证等文档类图片要看得清金额，别压成 500KB */
    maxKb?: number
    /** 选择原图的上限（MB）：手机原图常 3–8MB，先放行再在浏览器里压缩 */
    maxSizeMB?: number
    /** 服务端场景：goods 限 500KB，其他场景 2MB */
    scene?: string
  }>(),
  { width: 160, height: 100, hint: '', maxKb: 2000, maxSizeMB: 20, scene: 'admin' },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const fileRef = ref<HTMLInputElement>()
const uploading = ref(false)

function pick(): void {
  if (uploading.value) return
  fileRef.value?.click()
}

/** 浏览器端先缩尺寸、再逐级降质量，压到调用方给的目标（默认 2MB，够看清银行回单） */
function compress(file: File, maxBytes = 2 * 1024 * 1024): Promise<{ data: string; ext: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      const canvas = document.createElement('canvas')
      let w = img.naturalWidth
      let h = img.naturalHeight
      // 凭证/回单类图片保留更多像素，金额和印章才看得清
      const maxSide = props.maxKb >= 1000 ? 2400 : 1600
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
      // 逐级降质量；仍超限再缩尺寸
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

async function onFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  // 先按「原图」放宽上限：手机直出照片普遍 3–8MB，按 500KB 拦会让运营误以为不能上传。
  // 真正的体积控制在 compress() 里按 maxKb 完成。
  const maxSourceMB = Math.max(Number(props.maxSizeMB) || 20, Number(BIZ.BANNER_MAX_SIZE_MB) || 0.5)
  if (file.size > maxSourceMB * 1024 * 1024) {
    ElMessage.warning(`图片不能超过 ${maxSourceMB}MB`)
    input.value = ''
    return
  }
  uploading.value = true
  try {
    // 留 2% 余量：base64 体积是估算的，压到刚好 2MB 可能被服务端按字节数拒绝
    const { data, ext } = await compress(file, Math.floor((Number(props.maxKb) || 2000) * 1024 * 0.98))
    const res = await goodsApi.uploadImage({ data, ext, scene: props.scene })
    emit('update:modelValue', res.url)
    ElMessage.success('图片已上传')
  } catch (err) {
    // 离线 / Mock 环境：退回本地预览，保证演示不断
    const reader = new FileReader()
    const dataUrl = await new Promise<string>((resolve) => {
      reader.onload = () => resolve(String(reader.result || ''))
      reader.readAsDataURL(file)
    })
    if (dataUrl) {
      emit('update:modelValue', dataUrl)
      ElMessage.warning((err as Error)?.message || '上传失败，已用本地预览')
    } else {
      ElMessage.error('图片上传失败，请重试')
    }
  } finally {
    uploading.value = false
    input.value = ''
  }
}

async function useSample(): Promise<void> {
  const res = await goodsApi.uploadImage()
  emit('update:modelValue', res.url)
  ElMessage.success('已使用示例图')
}

function clear(): void {
  emit('update:modelValue', '')
}
</script>

<template>
  <div class="uploader">
    <div class="preview" :style="{ width: `${width}px`, height: `${height}px` }" @click="pick">
      <img v-if="modelValue" :src="modelValue" alt="预览" />
      <div v-else class="ph">
        <el-icon v-if="!uploading"><Plus /></el-icon>
        <span v-else class="busy">上传中…</span>
      </div>
    </div>
    <div class="ops">
      <el-button size="small" :loading="uploading" @click="pick">选择图片</el-button>
      <el-button size="small" text type="primary" @click="useSample">用示例图</el-button>
      <el-button v-if="modelValue" size="small" text type="danger" @click="clear">清除</el-button>
    </div>
    <div v-if="hint" class="hint">{{ hint }}</div>
    <input ref="fileRef" type="file" accept="image/*" hidden @change="onFile" />
  </div>
</template>

<style scoped lang="scss">
.uploader {
  display: inline-flex;
  flex-direction: column;
  gap: 6px;
}

.preview {
  border: 1px dashed var(--line);
  border-radius: 10px;
  overflow: hidden;
  cursor: pointer;
  background: var(--bg);
  display: flex;
  align-items: center;
  justify-content: center;

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
}

.ph {
  color: var(--ink-3);
  font-size: 20px;
}

.busy {
  font-size: 12px;
  color: var(--ink-3);
}

.ops {
  display: flex;
  gap: 4px;
  align-items: center;
}

.hint {
  font-size: 11px;
  color: var(--ink-3);
}
</style>
