<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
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

const tabs = [{ key: 'all', name: '全部' }, ...MESSAGE_TYPES.map((t) => ({ key: t.key, name: t.name }))]

const query = reactive({ type: 'all', pageNum: 1, pageSize: BIZ.PAGE_SIZE })
const list = ref<MessageItem[]>([])
const total = ref(0)
const loading = ref(false)

const TYPE_META: Record<string, { text: string; type: 'success' | 'warning' | 'danger' | 'info'; tone: string }> = {
  cert: { text: '认证', type: 'warning', tone: 'o' },
  order: { text: '订单', type: 'success', tone: 'g' },
  fund: { text: '资金', type: 'danger', tone: 'r' },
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
    const res = await messageApi.list({ ...query })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function markRead(row: MessageItem): void {
  // 跳转不等待「标已读」接口：网络慢时点消息像没反应，2026-11-13 客户反馈过。
  // 先乐观标已读并立即跳转，失败再回滚红点状态。
  const wasUnread = !row.readFlag
  if (row.link) router.push(row.link)
  if (wasUnread) {
    row.readFlag = true
    messageApi.read([row.id]).catch(() => {
      row.readFlag = false
    })
  }
}

async function markAll(): Promise<void> {
  await messageApi.read([])
  ElMessage.success('已全部标记为已读')
  load()
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs
          :model-value="query.type"
          :options="tabs"
          @update:model-value="(v) => { query.type = String(v); query.pageNum = 1; load() }"
        />
        <div class="spacer" />
        <el-button @click="markAll">全部已读</el-button>
      </div>

      <div class="msg-hint">
        线索：小程序「供货入驻」表单提交的招商线索（原线索池已下线，联系方式见消息正文）；
        内容加热：视频加热订单等运营提醒。
      </div>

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
  margin: 0 16px 8px;
  padding: 8px 12px;
  border-radius: 8px;
  background: #f7f4ea;
  color: var(--ink-2);
  font-size: 12px;
  line-height: 1.6;
}

.msg-list {
  min-height: 160px;
  padding: 8px 16px 16px;
}

.msg-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  margin-bottom: 8px;
  cursor: pointer;
  transition: background 0.15s ease;

  &:hover {
    background: #fbf9f3;
  }

  &.unread {
    background: var(--green-100);
    border-color: #cfe4d7;
  }
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-top: 6px;
  flex: 0 0 8px;

  &.o {
    background: var(--amber-500);
  }
  &.g {
    background: var(--green-500);
  }
  &.r {
    background: var(--red);
  }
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
  font-weight: 500;
}

.ct {
  margin-top: 4px;
  font-size: 12px;
  color: var(--ink-2);
}

.time {
  font-size: 11px;
  color: var(--ink-3);
  white-space: nowrap;
}
</style>
