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
  }>(),
  { width: 160, height: 100, hint: '' },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const fileRef = ref<HTMLInputElement>()

function pick(): void {
  fileRef.value?.click()
}

function onFile(e: Event): void {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  if (file.size > BIZ.BANNER_MAX_SIZE_MB * 1024 * 1024) {
    ElMessage.warning(`图片不能超过 ${BIZ.BANNER_MAX_SIZE_MB}MB`)
    input.value = ''
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    emit('update:modelValue', String(reader.result))
    ElMessage.success('图片已选择（Mock 环境为本地预览）')
  }
  reader.readAsDataURL(file)
  input.value = ''
}

async function useSample(): Promise<void> {
  const res = await goodsApi.uploadImage()
  emit('update:modelValue', res.url)
  ElMessage.success('已使用示例图（Mock 上传接口）')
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
        <el-icon><Plus /></el-icon>
      </div>
    </div>
    <div class="ops">
      <el-button size="small" @click="pick">选择图片</el-button>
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
