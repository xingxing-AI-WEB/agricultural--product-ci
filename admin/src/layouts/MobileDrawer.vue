<script setup lang="ts">
import { useRoute } from 'vue-router'
import { useAppStore } from '@/store/app'
import { usePermissionStore } from '@/store/permission'

const app = useAppStore()
const permission = usePermissionStore()
const route = useRoute()
</script>

<template>
  <el-drawer v-model="app.mobileDrawerOpen" direction="ltr" size="240px" :with-header="false">
    <div class="m-title">乡善集 · 运营管理</div>
    <template v-for="group in permission.menus" :key="group.title">
      <div class="m-group">{{ group.title }}</div>
      <div
        v-for="item in group.items"
        :key="item.path"
        class="m-item"
        :class="{ on: route.path === item.path }"
        @click="app.closeDrawer(); $router.push(item.path)"
      >
        <el-icon><component :is="item.icon" /></el-icon>
        <span>{{ item.title }}</span>
      </div>
    </template>
  </el-drawer>
</template>

<style scoped lang="scss">
.m-title {
  font-weight: 600;
  margin-bottom: 12px;
}

.m-group {
  font-size: 11px;
  color: hsl(var(--muted-foreground) / 0.8);
  padding: 10px 4px 4px;
}

.m-item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 36px;
  padding: 0 9px;
  border-radius: var(--radius-md);
  font-size: 13px;
  color: hsl(var(--muted-foreground));
  cursor: pointer;

  &.on {
    background: hsl(var(--muted));
    color: hsl(var(--foreground));
    font-weight: 500;
  }
}
</style>
