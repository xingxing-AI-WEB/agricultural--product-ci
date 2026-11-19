<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { goodsApi } from '@/api/goods'
import { MAX_VIDEO_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_MB } from '@/config/upload'

withDefaults(defineProps<{ modelValue: string; hint?: string }>(), { hint: '' })
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const fileRef = ref<HTMLInputElement>()
const uploading = ref(false)

function pick(): void {
  if (!uploading.value) fileRef.value?.click()
}

async function onFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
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
  uploading.value = true
  try {
    const res = await goodsApi.uploadVideo(file, file.name)
    emit('update:modelValue', res.url)
    ElMessage.success('商品视频已上传')
  } finally {
    uploading.value = false
  }
}
</script>

<template>
  <div class="video-uploader">
    <div class="preview" @click="pick">
      <video v-if="modelValue" :src="modelValue" controls preload="metadata" />
      <div v-else class="placeholder">
        <el-icon><VideoCamera /></el-icon>
        <span>{{ uploading ? '上传中…' : '上传商品视频' }}</span>
      </div>
    </div>
    <div class="ops">
      <el-button size="small" :loading="uploading" @click="pick">{{ modelValue ? '替换视频' : '选择视频' }}</el-button>
      <el-button v-if="modelValue" size="small" text type="danger" @click="emit('update:modelValue', '')">清除</el-button>
    </div>
    <div v-if="hint" class="hint">{{ hint }}</div>
    <input ref="fileRef" type="file" accept=".mp4,.mov,video/mp4,video/quicktime" hidden @change="onFile" />
  </div>
</template>

<style scoped>
.video-uploader { display: inline-flex; flex-direction: column; gap: 8px; }
.preview { width: 180px; height: 240px; border: 1px dashed var(--line); border-radius: 12px; overflow: hidden; background: var(--bg); cursor: pointer; }
.preview video { width: 100%; height: 100%; object-fit: cover; }
.placeholder { width: 100%; height: 100%; display: flex; flex-direction: column; gap: 8px; align-items: center; justify-content: center; color: var(--ink-3); font-size: 12px; }
.ops { display: flex; gap: 4px; }
.hint { max-width: 260px; font-size: 11px; color: var(--ink-3); }
</style>
