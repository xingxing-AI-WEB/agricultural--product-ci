<script setup lang="ts">
import { watch } from 'vue'
import { useRoute } from 'vue-router'
import { useAppStore } from '@/store/app'
import { pageLoadState, clearLoadError } from '@/utils/pageLoad'
import Sidebar from './Sidebar.vue'
import Topbar from './Topbar.vue'
import MobileDrawer from './MobileDrawer.vue'

const app = useAppStore()
const route = useRoute()

// 切页时清掉上一页的加载错误，避免串页显示
watch(
  () => route.fullPath,
  () => clearLoadError(),
)
</script>

<template>
  <div class="layout" :class="{ 'is-collapsed': app.sidebarCollapsed }">
    <Sidebar class="layout-side" />
    <div class="layout-main">
      <Topbar />
      <main class="layout-content">
        <!-- 页面加载统一兜底：各页 onMounted 的加载失败在这里汇总，避免异常冒成未捕获错误 -->
        <el-alert
          v-if="pageLoadState.message"
          class="page-load-alert"
          type="error"
          show-icon
          :closable="true"
          title="页面数据加载失败"
          :description="pageLoadState.message"
          @close="clearLoadError"
        />
        <router-view />
      </main>
    </div>
    <MobileDrawer />
  </div>
</template>

<style scoped lang="scss">
.layout {
  display: flex;
  min-height: 100vh;
  background: hsl(var(--background));
}

.layout-side {
  flex: 0 0 220px;
  width: 220px;
  transition: width 0.18s ease, flex-basis 0.18s ease;
}

.layout.is-collapsed .layout-side {
  flex-basis: 60px;
  width: 60px;
}

.layout-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.layout-content {
  flex: 1;
  padding: 20px 20px 32px;
  min-width: 0;
}

.page-load-alert {
  margin-bottom: 16px;
}

@media (max-width: 900px) {
  .layout-side {
    flex-basis: 60px;
    width: 60px;
  }
}

@media (max-width: 640px) {
  .layout-side {
    display: none;
  }
  .layout-content {
    padding: 12px 12px 24px;
  }
}
</style>
