<script setup lang="ts">
/**
 * 小程序用户选人器（发放爱心值 / 公益时长等「按人发东西」的动作共用）
 *
 * 为什么要有这个组件：
 *   后台此前用裸文本框收「用户 ID」，而用户 ID 在小程序端任何页面都看不到 ——
 *   运营等于要凭空敲一串数字。发错人不可撤回（爱心值只增不减），
 *   所以选人必须做到三件事：
 *     ① 能用运营手上有的信息（昵称或 ID）找到人；
 *     ② 选中后页面持续显示「昵称 + ID」，不能只剩一串数字；
 *     ③ 提交前能再看一眼是不是这个人。
 *
 * 值守：
 *   - v-model 只负责 userId（number，0 = 未选）；
 *   - change 事件抛出完整 brief，父组件可以展示在确认弹窗里。
 */
import { computed, ref, watch } from 'vue'
import { loveApi, type LoveUserBrief } from '@/api/love'

const props = withDefaults(defineProps<{
  /** 已选用户 ID，0 表示未选 */
  modelValue: number
  placeholder?: string
  disabled?: boolean
}>(), {
  placeholder: '搜索昵称，或直接输入用户 ID',
  disabled: false,
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: number): void
  (e: 'change', user: LoveUserBrief | null): void
}>()

/** 输入框文案：选中后显示「昵称（ID xxx）」，未选中时就是用户在打的字 */
const inputText = ref('')
const selected = ref<LoveUserBrief | null>(null)
const searching = ref(false)

interface Suggestion extends LoveUserBrief {
  value: string
}

function displayOf(u: LoveUserBrief): string {
  const name = u.nickname || '未设昵称'
  return `${name}（ID ${u.userId}）`
}

async function fetchSuggestions(keyword: string, cb: (items: Suggestion[]) => void): Promise<void> {
  const kw = String(keyword || '').trim()
  searching.value = true
  try {
    const res = await loveApi.users({ keyword: kw, pageNum: 1, pageSize: 20 })
    cb((res.list || []).map((u) => ({
      ...u,
      // el-autocomplete 会把 value 写回输入框；这里故意写完整身份，
      // 避免「选完只剩数字」，同时 value 里带 ID 方便用户核对
      value: displayOf(u),
    })))
  } catch {
    cb([])
  } finally {
    searching.value = false
  }
}

/**
 * 用户直接在输入框里敲纯数字 ID 时，不点下拉也能用（老运营手上有导出表）
 * el-autocomplete 没有「回车即取」的行为，所以这里自己判：纯数字 → 直接当 ID
 */
function onInput(text: string): void {
  inputText.value = text
  if (selected.value) {
    selected.value = null
    emit('update:modelValue', 0)
    emit('change', null)
  }
  const digits = text.replace(/\D/g, '')
  if (/^\d{1,12}$/.test(text.trim()) && digits) {
    // 不在这里 emit：用户可能还想继续输；等失焦/回车时再确认（见 onConfirmId）
  }
}

function onSelect(item: Record<string, unknown>): void {
  const u = item as unknown as Suggestion
  const brief: LoveUserBrief = {
    userId: Number(u.userId),
    nickname: u.nickname || '',
    avatar: u.avatar || '',
    roleTag: u.roleTag,
  }
  selected.value = brief
  inputText.value = displayOf(brief)
  emit('update:modelValue', brief.userId)
  emit('change', brief)
}

/** 纯数字 ID 直接回车：认为用户就是要用这个 ID */
function onEnter(): void {
  if (selected.value) return
  const text = inputText.value.trim()
  if (!/^\d{1,12}$/.test(text)) return
  const id = Number(text)
  if (!id) return
  const brief: LoveUserBrief = { userId: id, nickname: '', avatar: '' }
  selected.value = brief
  emit('update:modelValue', id)
  emit('change', brief)
}

function onClear(): void {
  selected.value = null
  inputText.value = ''
  emit('update:modelValue', 0)
  emit('change', null)
}

/** 父组件把 modelValue 重置为 0（关弹窗、发放成功后）时，本地展示同步清空 */
watch(() => props.modelValue, (v) => {
  if (!v) {
    selected.value = null
    inputText.value = ''
    return
  }
  /*
   * 父组件可能从筛选框预填一个纯数字 ID。这个 ID 必须可见，
   * 否则用户看到空输入框，提交时却会发给一个隐藏的 userId。
   */
  if (!selected.value) {
    inputText.value = `ID ${v}`
  }
})

const selectedText = computed(() => {
  const u = selected.value
  if (!u) return ''
  return u.nickname ? `${u.nickname} · ID ${u.userId}` : `ID ${u.userId}`
})
</script>

<template>
  <div class="user-picker">
    <el-autocomplete
      :model-value="inputText"
      :fetch-suggestions="fetchSuggestions"
      :trigger-on-focus="true"
      :disabled="disabled"
      :placeholder="placeholder"
      :loading="searching"
      clearable
      style="width: 100%"
      @input="onInput"
      @select="onSelect"
      @keyup.enter="onEnter"
      @clear="onClear"
    >
      <template #default="{ item }">
        <div class="sug">
          <span class="sug-name">{{ item.nickname || '未设昵称' }}</span>
          <span class="sug-id">ID {{ item.userId }}</span>
          <span v-if="item.roleTag" class="sug-role">{{ item.roleTag }}</span>
        </div>
      </template>
    </el-autocomplete>

    <!-- 选中后持续显示身份：这是「发对人」唯一的可视化依据 -->
    <div v-if="selected" class="picked">
      <span class="picked-k">已选</span>
      <span class="picked-v">{{ selectedText }}</span>
      <el-button link type="primary" size="small" @click="onClear">换一个</el-button>
    </div>
    <p v-else class="picker-tip">支持按昵称搜索；也支持直接输入纯数字用户 ID 后回车。</p>
  </div>
</template>

<style scoped lang="scss">
.user-picker {
  width: 100%;
}

.sug {
  display: flex;
  align-items: center;
  gap: 8px;

  .sug-name {
    font-weight: 500;
  }

  .sug-id {
    font-size: 12px;
    color: var(--ink-3, #909399);
  }

  .sug-role {
    margin-left: auto;
    font-size: 12px;
    color: var(--ink-3, #909399);
  }
}

.picked {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  padding: 6px 10px;
  font-size: 13px;
  background: #eaf3de;
  border: 1px solid #b9cfa2;
  border-radius: 6px;

  .picked-k {
    color: #6a7c55;
    flex-shrink: 0;
  }

  .picked-v {
    font-weight: 600;
    color: #2f4a34;
    word-break: break-all;
  }
}

.picker-tip {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ink-3, #909399);
}
</style>
