<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { messageApi, type MessageItem } from '@/api/message'
import { BIZ, MESSAGE_TYPES } from '@/config/constants'
import { formatDateTime } from '@/utils/date'
import PanelCard from '@/components/PanelCard.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const router = useRouter()

const tabs = computed(() => {
  const all = [{ key: 'all', name: '全部', count: unread.value || undefined }]
  return [...all, ...MESSAGE_TYPES.map((t) => ({ key: t.key, name: t.name }))]
})

const query = reactive({ type: 'all', pageNum: 1, pageSize: BIZ.PAGE_SIZE })
const list = ref<MessageItem[]>([])
const total = ref(0)
const unread = ref(0)
const loading = ref(false)

const TYPE_META: Record<string, { text: string; type: 'success' | 'warning' | 'danger' | 'info'; tone: string }> = {
  cert: { text: '认证', type: 'success', tone: 'g' },
  order: { text: '订单', type: 'info', tone: 'b' },
  fund: { text: '资金', type: 'warning', tone: 'o' },
  goods: { text: '商品', type: 'warning', tone: 'o' },
  lead: { text: '招商线索', type: 'info', tone: 'n' },
  content: { text: '内容加热', type: 'info', tone: 'n' },
}

/** 历史消息可能带旧类型 / 空类型，兜底成「系统」而不是空白标签 */
function typeMeta(type: string): { text: string; type: 'success' | 'warning' | 'danger' | 'info'; tone: string } {
  return TYPE_META[type] ?? { text: '系统', type: 'info', tone: 'n' }
}

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const [res, cnt] = await Promise.all([messageApi.list({ ...query }), messageApi.unreadCount()])
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
    unread.value = cnt.count
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function markRead(row: MessageItem): void {
  // 跳转不等待「标已读」接口：网络慢时点消息像没反应。
  // 先乐观标已读并立即跳转，失败再回滚红点状态。
  const wasUnread = !row.readFlag
  if (row.link) router.push(row.link)
  if (wasUnread) {
    row.readFlag = true
    unread.value = Math.max(0, unread.value - 1)
    messageApi.read([row.id]).catch(() => {
      row.readFlag = false
      unread.value += 1
    })
  }
}

async function markAll(): Promise<void> {
  await messageApi.read([])
  ElMessage.success('已全部标记为已读')
  unread.value = 0
  load()
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <!-- 设计稿 A42：独立标题行 -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">消息中心</div>
        <div class="ph-sub">按类型查看消息、标记已读，点击消息跳转关联业务页</div>
      </div>
    </div>

    <PanelCard
      title="消息列表"
      :subtitle="`共 ${total} 条 · 未读 ${unread} 条 · 认证 / 订单 / 资金 / 农户 / 系统`"
      body-class="no-pad"
    >
      <!-- 工具条：类型 FilterTabs + 全部已读 -->
      <div class="toolbar" style="padding: 12px 16px">
        <FilterTabs
          :model-value="query.type"
          :options="tabs"
          @update:model-value="(v) => { query.type = String(v); query.pageNum = 1; load() }"
        />
        <div class="spacer" />
        <el-button @click="markAll">全部已读</el-button>
      </div>

      <!-- 提示条（设计稿 A42：浅蓝 info） -->
      <div class="msg-hint">
        <span class="hint-ico">ℹ</span>
        <span>「线索」类消息来自供货入驻表单（原线索池已下线）；「内容加热」为视频加热订单提醒，点击可跳转对应订单。</span>
      </div>

      <!-- 消息列表：未读高亮 + 类型圆点 + 正文 + 时间 + 跳转 -->
      <div v-loading="loading" class="msg-list">
        <el-empty v-if="!loading && !list.length" description="暂无消息" />
        <div
          v-for="m in list"
          :key="m.id"
          class="msg-item"
          :class="{ unread: !m.readFlag }"
          @click="markRead(m)"
        >
          <span class="dot" :class="typeMeta(m.type).tone" />
          <div class="body">
            <div class="row">
              <el-tag size="small" :type="typeMeta(m.type).type">{{ typeMeta(m.type).text }}</el-tag>
              <span class="tt">{{ m.title }}</span>
              <el-tag v-if="!m.readFlag" size="small" type="danger" effect="plain">未读</el-tag>
            </div>
            <div class="ct">{{ m.content }}</div>
          </div>
          <div class="time">{{ formatDateTime(m.createTime) }}</div>
        </div>
      </div>

      <Pager
        v-model:page-num="query.pageNum"
        :total="total"
        :page-size="query.pageSize"
        unit="条消息"
        @update:page-num="load"
      />
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.msg-hint {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0 16px 8px;
  padding: 10px 12px;
  border: 1px solid var(--blue-100);
  border-radius: var(--radius-md);
  background: var(--blue-100);
  color: var(--ink-2);
  font-size: var(--fs-xs);
  line-height: 1.6;

  .hint-ico {
    color: var(--blue);
    flex: none;
  }
}

.msg-list {
  min-height: 160px;
  padding: 4px 16px 16px;
}

.msg-item {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 14px 4px;
  border-bottom: 1px solid var(--line);
  cursor: pointer;
  transition: background 0.15s ease;

  &:last-child {
    border-bottom: none;
  }

  &:hover {
    background: var(--bg);
  }

  &.unread {
    background: var(--green-100);
    border-radius: var(--radius-md);
    padding: 14px 10px;
    margin: 0 -10px;
    border-bottom-color: transparent;

    .tt {
      color: var(--green-800);
    }
  }
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-top: 6px;
  flex: 0 0 8px;

  &.g { background: var(--green-700); }
  &.b { background: var(--blue); }
  &.o { background: var(--amber-600); }
  &.r { background: var(--red); }
  &.n { background: var(--ink-3); }
}

.body {
  flex: 1;
  min-width: 0;
}

.row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tt {
  font-size: var(--fs-md);
  font-weight: 500;
  color: var(--ink);
}

.ct {
  margin-top: 4px;
  font-size: var(--fs-sm);
  color: var(--ink-2);
  line-height: 1.6;
}

.time {
  font-size: var(--fs-xs);
  color: var(--ink-3);
  white-space: nowrap;
}
</style>
