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
    <div class="m-title">乡助优选 · 运营管理</div>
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
  font-family: 'Noto Serif SC', serif;
  font-weight: 700;
  margin-bottom: 12px;
}

.m-group {
  font-size: 11px;
  color: var(--ink-3);
  padding: 10px 4px 4px;
}

.m-item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 38px;
  padding: 0 10px;
  border-radius: 10px;
  font-size: 13px;
  cursor: pointer;

  &.on {
    background: var(--green-100);
    color: var(--green-700);
    font-weight: 500;
  }
}
</style>
