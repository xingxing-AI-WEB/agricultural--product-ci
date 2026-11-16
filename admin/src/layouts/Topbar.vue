<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useAppStore } from '@/store/app'
import { useUserStore } from '@/store/user'
import { messageApi, type MessageItem } from '@/api/message'
import { formatShortTime } from '@/utils/date'
import { searchApi, type SearchGroup, type SearchItem } from '@/api/search'
import { fen2yuan } from '@/utils/money'

const route = useRoute()
const router = useRouter()
const app = useAppStore()
const user = useUserStore()

const unread = ref(0)
const drawerVisible = ref(false)
const messages = ref<MessageItem[]>([])
const loading = ref(false)
const searchVisible = ref(false)
const searchKeyword = ref('')
const searchLoading = ref(false)
const searchGroups = ref<Partial<Record<'orders' | 'goods' | 'farmers', SearchGroup>>>({})
const searchInput = ref<{ focus: () => void }>()
let searchTimer: ReturnType<typeof setTimeout> | null = null

const crumbTitle = computed(() => (route.meta.title as string) || '工作台')

/**
 * 商家端没有「消息中心」：messages 是平台级的三类通知（认证 / 订单 / 资金），
 * 商家账号没有 message:message:view 权限，请求会 403。
 * 这里直接不请求、不渲染铃铛，避免控制台一片 403。
 */
const showMessage = computed(() => !user.isMerchant)

/**
 * 角色行：运营商号显示角色码（AU / OP…），商家账号显示身份。
 * 商家只有一个角色码，直接显示「AU」对店家没有任何信息量。
 */
const roleText = computed(() => {
  if (user.isMerchant) {
    if (user.merchantUnbound) return '未绑定店铺'
    return user.merchantKind === 'farmer' ? '助残农户' : '店铺商家'
  }
  return user.roleCodes.join(' / ') || '—'
})

const TYPE_TAG: Record<string, { text: string; type: 'success' | 'warning' | 'danger' }> = {
  cert: { text: '认证', type: 'warning' },
  order: { text: '订单', type: 'success' },
  fund: { text: '资金', type: 'danger' },
}

async function loadUnread(): Promise<void> {
  if (!showMessage.value) return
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
  searchVisible.value = true
  nextTick(() => searchInput.value?.focus())
}

function scheduleSearch(): void {
  if (searchTimer) clearTimeout(searchTimer)
  const q = searchKeyword.value.trim()
  if (!q) {
    searchGroups.value = {}
    searchLoading.value = false
    return
  }
  searchLoading.value = true
  searchTimer = setTimeout(async () => {
    try {
      const res = await searchApi.global(q, 5)
      searchGroups.value = res.groups
    } finally {
      searchLoading.value = false
    }
  }, 250)
}

function openResult(item: SearchItem): void {
  searchVisible.value = false
  router.push(item.route)
}

/** 搜索空态的下一步动作：直接去对应管理页，不让运营靠猜 */
function goFromSearch(path: string): void {
  searchVisible.value = false
  router.push(path)
}

const searchCount = computed(() =>
  Object.values(searchGroups.value).reduce((sum, group) => sum + Number(group?.total || 0), 0),
)

/** 含特殊字符时给一句解释：拦截是安全的，但用户需要知道为什么搜不到 */
const searchHasSpecial = computed(() => /[^\w一-龥\s-]/.test(searchKeyword.value.trim()))

function resultAmount(item: SearchItem): string {
  return typeof item.amountFen === 'number' ? '¥' + fen2yuan(item.amountFen) : ''
}

onMounted(loadUnread)
watch(() => route.path, loadUnread)
onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer)
})
</script>

<template>
  <header class="topbar">
    <el-icon class="burger" @click="app.openDrawer()"><Menu /></el-icon>

    <div class="crumb">
      乡善集 / <b>{{ crumbTitle }}</b>
    </div>

    <div class="spacer" />

    <div class="search" @click="onSearchClick">
      <el-icon><Search /></el-icon>
      <span>搜索订单、商品或农户</span>
    </div>

    <el-badge v-if="showMessage" :value="unread" :hidden="unread === 0" class="bell">
      <el-icon @click="openDrawer"><Bell /></el-icon>
    </el-badge>

    <el-dropdown trigger="click">
      <div class="admin">
        <div class="avatar"><el-icon><User /></el-icon></div>
        <div class="info">
          <div class="nm">{{ user.displayName }}</div>
          <div class="rl">{{ roleText }}</div>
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

  <el-dialog v-model="searchVisible" class="global-search" width="640px" :show-close="false">
    <template #header>
      <el-input
        ref="searchInput"
        v-model="searchKeyword"
        size="large"
        clearable
        placeholder="输入订单号、商品名称或农户姓名"
        @input="scheduleSearch"
        @keyup.enter="scheduleSearch"
      >
        <template #prefix><el-icon><Search /></el-icon></template>
      </el-input>
    </template>
    <div v-loading="searchLoading" class="search-body">
      <el-empty
        v-if="!searchKeyword.trim()"
        description="搜索订单号、商品名称或农户姓名"
        :image-size="70"
      >
        <div class="search-empty">
          <div class="search-hot">试试：时令蔬菜、蜂蜜、西瓜</div>
        </div>
      </el-empty>
      <el-empty
        v-else-if="!searchLoading && searchCount === 0"
        description="没有找到相关结果"
        :image-size="70"
      >
        <div class="search-empty">
          <div v-if="searchHasSpecial" class="search-tip">
            搜索词里包含特殊字符，去掉符号后再试一次
          </div>
          <div class="search-hot">可以换成商品名、订单号或农户姓名</div>
          <div class="search-links">
            <el-button link type="primary" @click="goFromSearch('/goods')">去商品管理看看</el-button>
            <el-button link type="primary" @click="goFromSearch('/farmer')">去农户管理看看</el-button>
            <el-button link type="primary" @click="goFromSearch('/order')">去订单管理看看</el-button>
          </div>
        </div>
      </el-empty>
      <template v-else>
        <section v-if="searchGroups.orders?.items.length" class="search-group">
          <div class="group-title">订单 <span>{{ searchGroups.orders.total }}</span></div>
          <button v-for="item in searchGroups.orders.items" :key="'o' + item.entityId" class="result" @click="openResult(item)">
            <div>
              <div class="result-title">{{ item.title }}</div>
              <div class="result-sub">{{ item.subtitle || '订单' }} · {{ item.statusText }}</div>
            </div>
            <b>{{ resultAmount(item) }}</b>
          </button>
        </section>
        <section v-if="searchGroups.goods?.items.length" class="search-group">
          <div class="group-title">商品 <span>{{ searchGroups.goods.total }}</span></div>
          <button v-for="item in searchGroups.goods.items" :key="'g' + item.entityId" class="result" @click="openResult(item)">
            <div>
              <div class="result-title">{{ item.title }}</div>
              <div class="result-sub">{{ item.subtitle }} · {{ item.statusText }}</div>
            </div>
            <b>{{ resultAmount(item) }}</b>
          </button>
        </section>
        <section v-if="searchGroups.farmers?.items.length" class="search-group">
          <div class="group-title">农户 <span>{{ searchGroups.farmers.total }}</span></div>
          <button v-for="item in searchGroups.farmers.items" :key="'f' + item.entityId" class="result" @click="openResult(item)">
            <div>
              <div class="result-title">{{ item.title }}</div>
              <div class="result-sub">{{ item.subtitle }} · {{ item.statusText }}</div>
            </div>
          </button>
        </section>
      </template>
    </div>
  </el-dialog>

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
  /* 店铺名比运营账号长（「鲜果园·麓山店」），不加 shrink:0 会被搜索框挤到换行 */
  flex-shrink: 0;
  max-width: 220px;
}

.admin .avatar {
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 50%;
  background: var(--green-100);
  color: var(--green-700);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

/* 名字 + 角色两行都必须单行省略：一旦换行，头像和箭头会跟着错位 */
.admin .info {
  min-width: 0;
  line-height: 1.25;
}

.admin .nm,
.admin .rl {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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

.search-body {
  min-height: 190px;
  max-height: 520px;
  overflow: auto;
}

.search-empty {
  text-align: center;
  margin-top: 4px;
}

.search-hot {
  font-size: 12px;
  color: var(--ink-3);
  line-height: 1.8;
}

.search-tip {
  margin-bottom: 6px;
  font-size: 12px;
  color: var(--amber-700);
}

.search-links {
  display: flex;
  justify-content: center;
  gap: 6px;
  margin-top: 10px;
  flex-wrap: wrap;
}

.search-group {
  margin-bottom: 12px;
}

.group-title {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 4px 0 6px;
  color: var(--ink-3);
  font-size: 12px;
}

.group-title span {
  min-width: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--bg);
  text-align: center;
}

.result {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 12px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--ink);
  text-align: left;
  cursor: pointer;
}

.result:hover {
  background: var(--green-100);
}

.result-title {
  font-size: 13px;
  font-weight: 600;
}

.result-sub {
  margin-top: 3px;
  color: var(--ink-3);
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
