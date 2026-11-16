<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { usePermissionStore } from '@/store/permission'
import { useUserStore } from '@/store/user'
import { useAppStore } from '@/store/app'

const route = useRoute()
const permission = usePermissionStore()
const user = useUserStore()
const app = useAppStore()

const collapsed = computed(() => app.sidebarCollapsed)

/**
 * 底部副标题：
 * - 运营账号显示所属组织（orgName）
 * - 商家账号的 displayName 本身就是店铺名，再显示 orgName 会变成两行一样的字，
 *   所以换成身份文案，至少能一眼看出这是店铺商家还是助残农户
 */
const footSubtitle = computed(() => {
  if (!user.isMerchant) return user.orgName || '—'
  if (user.merchantUnbound) return '未绑定店铺'
  return user.merchantKind === 'farmer' ? '助残农户' : '店铺商家'
})

/**
 * 品牌副标题跟着身份走。
 * 商家看到「运营管理平台」会以为进错了后台 —— 一字之差，信任成本很高。
 */
const brandSub = computed(() => (user.isMerchant ? '商家管理后台' : '运营管理平台'))

function isActive(path: string): boolean {
  return route.path === path || route.path.startsWith(`${path}/`)
}
</script>

<template>
  <aside class="sidebar" :class="{ collapsed }">
    <div class="brand">
      <span class="logo">乡</span>
      <div v-show="!collapsed" class="brand-text">
        <div class="name">乡善集</div>
        <div class="sub">{{ brandSub }}</div>
      </div>
    </div>

    <nav class="menu">
      <template v-for="group in permission.menus" :key="group.title">
        <div v-show="!collapsed" class="group-title">{{ group.title }}</div>
        <router-link
          v-for="item in group.items"
          :key="item.path"
          :to="item.path"
          class="item"
          :class="{ on: isActive(item.path) }"
          :title="item.title"
        >
          <el-icon class="ic"><component :is="item.icon" /></el-icon>
          <span v-show="!collapsed" class="txt">{{ item.title }}</span>
        </router-link>
      </template>
    </nav>

    <div class="foot">
      <div class="avatar">
        <el-icon><User /></el-icon>
      </div>
      <div v-show="!collapsed" class="info">
        <div class="nm">{{ user.displayName }}</div>
        <div class="rl">{{ footSubtitle }}</div>
      </div>
    </div>
  </aside>
</template>

<style scoped lang="scss">
.sidebar {
  display: flex;
  flex-direction: column;
  height: 100vh;
  position: sticky;
  top: 0;
  background: linear-gradient(180deg, var(--green-900), var(--green-800));
  color: #eaf3ec;
  overflow: hidden;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 18px 16px 16px;
}

.logo {
  flex: 0 0 34px;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.14);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: 'Noto Serif SC', serif;
  font-size: 18px;
  font-weight: 700;
}

.brand-text .name {
  font-family: 'Noto Serif SC', serif;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.2;
}

.brand-text .sub {
  font-size: 11px;
  color: rgba(234, 243, 236, 0.62);
}

.menu {
  flex: 1;
  padding: 4px 10px 16px;
  overflow-y: auto;
}

.group-title {
  padding: 14px 8px 6px;
  font-size: 11px;
  color: rgba(234, 243, 236, 0.45);
  letter-spacing: 0.06em;
}

.item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 40px;
  padding: 0 10px;
  margin-bottom: 2px;
  border-radius: 10px;
  color: rgba(234, 243, 236, 0.78);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;

  &:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #fff;
  }

  &.on {
    background: rgba(255, 255, 255, 0.16);
    color: #fff;
    font-weight: 500;
  }
}

.ic {
  font-size: 17px;
}

.txt {
  font-size: 13px;
  white-space: nowrap;
}

.foot {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
}

.avatar {
  flex: 0 0 30px;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.14);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.foot .nm {
  font-size: 13px;
}

.foot .rl {
  font-size: 11px;
  color: rgba(234, 243, 236, 0.55);
}

.collapsed {
  .brand {
    justify-content: center;
    padding-left: 0;
    padding-right: 0;
  }
  .item {
    justify-content: center;
    padding: 0;
  }
  .foot {
    justify-content: center;
  }
}
</style>
