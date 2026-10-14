<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useAppStore } from '@/store/app'
import { useUserStore } from '@/store/user'
import { messageApi, type MessageItem } from '@/api/message'
import { formatShortTime } from '@/utils/date'

const route = useRoute()
const router = useRouter()
const app = useAppStore()
const user = useUserStore()

const unread = ref(0)
const drawerVisible = ref(false)
const messages = ref<MessageItem[]>([])
const loading = ref(false)

const crumbTitle = computed(() => (route.meta.title as string) || '工作台')

const TYPE_TAG: Record<string, { text: string; type: 'success' | 'warning' | 'danger' }> = {
  cert: { text: '认证', type: 'warning' },
  order: { text: '订单', type: 'success' },
  fund: { text: '资金', type: 'danger' },
}

async function loadUnread(): Promise<void> {
  try {
    const res = await messageApi.unreadCount()
    unread.value = res.count
  } catch {
    unread.value = 0
  }
}

async function openDrawer(): Promise<void> {
  drawerVisible.value = true
  loading.value = true
  try {
    const res = await messageApi.list({ pageNum: 1, pageSize: 20 })
    messages.value = res.list
  } finally {
    loading.value = false
  }
}

async function markAllRead(): Promise<void> {
  await messageApi.read([])
  await loadUnread()
  messages.value = messages.value.map((m) => ({ ...m, readFlag: true }))
  ElMessage.success('已全部标记为已读')
}

async function goMessage(m: MessageItem): Promise<void> {
  if (!m.readFlag) {
    await messageApi.read([m.id])
    await loadUnread()
    m.readFlag = true
  }
  drawerVisible.value = false
  if (m.link) router.push(m.link)
}

async function handleLogout(): Promise<void> {
  await ElMessageBox.confirm('确认退出当前账号？', '退出登录', { type: 'warning' })
  await user.logout()
  router.replace('/login')
}

function onSearchClick(): void {
  ElMessage.info('全局搜索为二期功能，接口位置已预留')
}

onMounted(loadUnread)
watch(() => route.path, loadUnread)
</script>

<template>
  <header class="topbar">
    <el-icon class="burger" @click="app.openDrawer()"><Menu /></el-icon>

    <div class="crumb">
      乡助优选 / <b>{{ crumbTitle }}</b>
    </div>

    <div class="spacer" />

    <div class="search" @click="onSearchClick">
      <el-icon><Search /></el-icon>
      <span>搜索订单 / 商品 / 农户</span>
    </div>

    <el-badge :value="unread" :hidden="unread === 0" class="bell">
      <el-icon @click="openDrawer"><Bell /></el-icon>
    </el-badge>

    <el-dropdown trigger="click">
      <div class="admin">
        <div class="avatar"><el-icon><User /></el-icon></div>
        <div class="info">
          <div class="nm">{{ user.displayName }}</div>
          <div class="rl">{{ user.roleCodes.join(' / ') || '—' }}</div>
        </div>
        <el-icon class="arrow"><ArrowDown /></el-icon>
      </div>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item disabled>{{ user.userInfo?.account }}</el-dropdown-item>
          <el-dropdown-item divided @click="handleLogout">退出登录</el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>
  </header>

  <el-drawer v-model="drawerVisible" title="消息中心" size="380px">
    <div class="drawer-hd">
      <span class="text-muted">仅认证 / 订单 / 资金 3 类消息</span>
      <el-button link type="primary" @click="markAllRead">全部已读</el-button>
    </div>
    <div v-loading="loading" class="msg-list">
      <el-empty v-if="!loading && !messages.length" description="暂无消息" />
      <div
        v-for="m in messages"
        :key="m.id"
        class="msg-item"
        :class="{ unread: !m.readFlag }"
        @click="goMessage(m)"
      >
        <div class="row">
          <el-tag size="small" :type="TYPE_TAG[m.type]?.type">{{ TYPE_TAG[m.type]?.text }}</el-tag>
          <span class="title">{{ m.title }}</span>
        </div>
        <div class="content">{{ m.content }}</div>
        <div class="time">{{ formatShortTime(m.createTime) }}</div>
      </div>
    </div>
  </el-drawer>
</template>

<style scoped lang="scss">
.topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  height: 56px;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 0 20px;
  background: var(--paper);
  border-bottom: 1px solid var(--line);
}

.burger {
  display: none;
  font-size: 20px;
  cursor: pointer;
}

.crumb {
  font-size: 13px;
  color: var(--ink-2);
  b {
    color: var(--ink);
  }
}

.spacer {
  flex: 1;
}

.search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 16px;
  background: var(--bg);
  color: var(--ink-3);
  font-size: 12px;
  cursor: pointer;
  min-width: 200px;
}

.bell {
  cursor: pointer;
  font-size: 18px;
  color: var(--ink-2);
  display: inline-flex;
}

.admin {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.admin .avatar {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--green-100);
  color: var(--green-700);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.admin .nm {
  font-size: 13px;
}

.admin .rl {
  font-size: 11px;
  color: var(--ink-3);
}

.arrow {
  font-size: 12px;
  color: var(--ink-3);
}

.drawer-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  font-size: 12px;
}

.msg-list {
  min-height: 120px;
}

.msg-item {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--line);
  margin-bottom: 8px;
  cursor: pointer;

  &.unread {
    background: var(--green-100);
    border-color: #cfe4d7;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .title {
    font-size: 13px;
    font-weight: 500;
  }

  .content {
    margin-top: 4px;
    font-size: 12px;
    color: var(--ink-2);
  }

  .time {
    margin-top: 4px;
    font-size: 11px;
    color: var(--ink-3);
  }
}

@media (max-width: 900px) {
  .search {
    display: none;
  }
}

@media (max-width: 640px) {
  .topbar {
    padding: 0 12px;
    gap: 10px;
  }
  .burger {
    display: inline-flex;
  }
  .admin .info {
    display: none;
  }
}
</style>
