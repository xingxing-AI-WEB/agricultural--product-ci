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
// 合并结论：两个 import 都被文件实际使用，必须同时保留
// （runLoad → onMounted 加载未读数；portalOf → 计算当前身份所属入口）
import { runLoad } from '@/utils/pageLoad'
import { portalOf } from '@/auth/portal'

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
  // 记住当前身份，退出后回到对应入口：商家 → /merch，运营 → /adm
  const portal = portalOf(user)
  await user.logout()
  router.replace(portal)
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

onMounted(() => runLoad(loadUnread))
watch(() => route.path, loadUnread)
onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer)
})
</script>

<template>
  <header class="topbar">
    <el-icon class="burger" @click="app.openDrawer()"><Menu /></el-icon>

    <div class="crumb">
      <span class="root">乡善集</span>
      <el-icon class="sep"><ArrowRight /></el-icon>
      <b>{{ crumbTitle }}</b>
    </div>

    <div class="spacer" />

    <div class="search" @click="onSearchClick">
      <el-icon><Search /></el-icon>
      <span class="ph">搜索订单、商品或农户</span>
      <kbd>Ctrl K</kbd>
    </div>

    <el-badge v-if="showMessage" :value="unread" :hidden="unread === 0" class="bell">
      <button class="icon-btn" type="button" title="消息中心" @click="openDrawer">
        <el-icon><Bell /></el-icon>
      </button>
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
          <div class="gtitle">订单 <span>{{ searchGroups.orders.total }}</span></div>
          <button v-for="item in searchGroups.orders.items" :key="'o' + item.entityId" class="result" @click="openResult(item)">
            <div>
              <div class="result-title">{{ item.title }}</div>
              <div class="result-sub">{{ item.subtitle || '订单' }} · {{ item.statusText }}</div>
            </div>
            <b>{{ resultAmount(item) }}</b>
          </button>
        </section>
        <section v-if="searchGroups.goods?.items.length" class="search-group">
          <div class="gtitle">商品 <span>{{ searchGroups.goods.total }}</span></div>
          <button v-for="item in searchGroups.goods.items" :key="'g' + item.entityId" class="result" @click="openResult(item)">
            <div>
              <div class="result-title">{{ item.title }}</div>
              <div class="result-sub">{{ item.subtitle }} · {{ item.statusText }}</div>
            </div>
            <b>{{ resultAmount(item) }}</b>
          </button>
        </section>
        <section v-if="searchGroups.farmers?.items.length" class="search-group">
          <div class="gtitle">农户 <span>{{ searchGroups.farmers.total }}</span></div>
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
  gap: 12px;
  padding: 0 16px;
  background: hsl(var(--card));
  border-bottom: 1px solid hsl(var(--border));
}

.burger {
  display: none;
  font-size: 18px;
  cursor: pointer;
  color: hsl(var(--muted-foreground));
}

.crumb {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  min-width: 0;

  .root {
    color: hsl(var(--muted-foreground));
  }

  .sep {
    font-size: 10px;
    color: hsl(var(--muted-foreground) / 0.6);
  }

  b {
    color: hsl(var(--foreground));
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}

.spacer {
  flex: 1;
}

/* 搜索：做成「伪输入框」，与真实输入框同一套描边语言 */
.search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 8px 0 10px;
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius-md);
  background: hsl(var(--card));
  color: hsl(var(--muted-foreground));
  font-size: 12px;
  cursor: pointer;
  min-width: 240px;
  transition: background-color 0.15s ease, border-color 0.15s ease;

  &:hover {
    background: hsl(var(--muted) / 0.7);
  }

  .ph {
    flex: 1;
    text-align: left;
  }

  kbd {
    flex: none;
    font-family: inherit;
    font-size: 10px;
    line-height: 1;
    padding: 3px 5px;
    border: 1px solid hsl(var(--border));
    border-radius: 4px;
    background: hsl(var(--muted));
    color: hsl(var(--muted-foreground));
  }
}

/* 图标按钮：正方形描边按钮，替代裸图标 */
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius-md);
  background: hsl(var(--card));
  color: hsl(var(--muted-foreground));
  font-size: 15px;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;

  &:hover {
    background: hsl(var(--muted));
    color: hsl(var(--foreground));
  }
}

.bell {
  display: inline-flex;
  line-height: 1;
}

.admin {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  height: 32px;
  padding: 0 8px 0 4px;
  border-radius: var(--radius-md);
  /* 店铺名比运营账号长（「鲜果园·麓山店」），不加 shrink:0 会被搜索框挤到换行 */
  flex-shrink: 0;
  max-width: 220px;
  transition: background-color 0.15s ease;

  &:hover {
    background: hsl(var(--muted));
  }
}

.admin .avatar {
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: 50%;
  background: hsl(var(--primary) / 0.1);
  color: hsl(var(--primary));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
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
  font-size: 12px;
  font-weight: 500;
}

.admin .rl {
  font-size: 11px;
  color: hsl(var(--muted-foreground));
}

.arrow {
  font-size: 11px;
  color: hsl(var(--muted-foreground));
  flex: none;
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
  color: hsl(var(--muted-foreground));
  line-height: 1.8;
}

.search-tip {
  margin-bottom: 6px;
  font-size: 12px;
  color: var(--amber-600);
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

.gtitle {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 6px 0 6px;
  color: hsl(var(--muted-foreground));
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.04em;
}

.gtitle span {
  min-width: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: hsl(var(--muted));
  text-align: center;
  font-size: 10px;
  letter-spacing: 0;
}

.result {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: hsl(var(--foreground));
  text-align: left;
  cursor: pointer;
  font-family: inherit;

  &:hover {
    background: hsl(var(--muted));
  }
}

.result-title {
  font-size: 13px;
  font-weight: 500;
}

.result-sub {
  margin-top: 2px;
  color: hsl(var(--muted-foreground));
  font-size: 12px;
}

.msg-list {
  min-height: 120px;
}

.msg-item {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  border: 1px solid hsl(var(--border));
  margin-bottom: 8px;
  cursor: pointer;
  transition: background-color 0.15s ease;

  &:hover {
    background: hsl(var(--muted) / 0.5);
  }

  &.unread {
    background: hsl(var(--primary) / 0.05);
    border-color: hsl(var(--primary) / 0.2);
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
    color: hsl(var(--muted-foreground));
  }

  .time {
    margin-top: 4px;
    font-size: 11px;
    color: hsl(var(--muted-foreground) / 0.8);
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
