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
/*
 * 浅色侧栏：白底 + 1px 右描边。
 * 深绿渐变的侧栏是旧设计语言（暖纸 + 品牌绿大面积铺色），
 * 与 shadcn 的「中性灰 + 局部品牌色」冲突，且大面积深色会压掉内容区的层次。
 */
.sidebar {
  display: flex;
  flex-direction: column;
  height: 100vh;
  position: sticky;
  top: 0;
  background: hsl(var(--card));
  border-right: 1px solid hsl(var(--border));
  color: hsl(var(--foreground));
  overflow: hidden;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 56px;
  padding: 0 14px;
  border-bottom: 1px solid hsl(var(--border));
}

.logo {
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: hsl(var(--primary));
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-serif);
  font-size: 15px;
  font-weight: 700;
}

.brand-text {
  min-width: 0;
  line-height: 1.2;
}

.brand-text .name {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0;
}

.brand-text .sub {
  font-size: 11px;
  color: hsl(var(--muted-foreground));
}

.menu {
  flex: 1;
  padding: 8px 8px 16px;
  overflow-y: auto;
  overflow-x: hidden;
}

.group-title {
  padding: 14px 8px 6px;
  font-size: 11px;
  font-weight: 500;
  color: hsl(var(--muted-foreground) / 0.8);
  letter-spacing: 0.04em;
}

.item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 9px;
  height: 34px;
  padding: 0 9px;
  margin-bottom: 1px;
  border-radius: var(--radius-md);
  color: hsl(var(--muted-foreground));
  font-size: 13px;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;

  &:hover {
    background: hsl(var(--muted));
    color: hsl(var(--foreground));
  }

  /* 选中态：中性底 + 前景色加重 + 左侧 2px 品牌色指示条 */
  &.on {
    background: hsl(var(--muted));
    color: hsl(var(--foreground));
    font-weight: 500;

    &::before {
      content: '';
      position: absolute;
      left: -8px;
      top: 50%;
      transform: translateY(-50%);
      width: 2px;
      height: 18px;
      border-radius: 0 2px 2px 0;
      background: hsl(var(--primary));
    }

    .ic {
      color: hsl(var(--primary));
    }
  }
}

.ic {
  font-size: 16px;
  flex: none;
}

.txt {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.foot {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px 12px;
  border-top: 1px solid hsl(var(--border));
}

.avatar {
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: hsl(var(--muted));
  color: hsl(var(--muted-foreground));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
}

.foot .info {
  min-width: 0;
  line-height: 1.25;
}

.foot .nm {
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.foot .rl {
  font-size: 11px;
  color: hsl(var(--muted-foreground));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.collapsed {
  .brand {
    justify-content: center;
    padding: 0;
  }
  .item {
    justify-content: center;
    padding: 0;

    &.on::before {
      left: 0;
    }
  }
  .foot {
    justify-content: center;
    padding: 10px 0;
  }
}
</style>
