<script setup lang="ts">
import { useAppStore } from '@/store/app'
import Sidebar from './Sidebar.vue'
import Topbar from './Topbar.vue'
import MobileDrawer from './MobileDrawer.vue'

const app = useAppStore()
</script>

<template>
  <div class="layout" :class="{ 'is-collapsed': app.sidebarCollapsed }">
    <Sidebar class="layout-side" />
    <div class="layout-main">
      <Topbar />
      <main class="layout-content">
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
  background: var(--bg);
}

.layout-side {
  flex: 0 0 224px;
  width: 224px;
  transition: width 0.18s ease, flex-basis 0.18s ease;
}

.layout.is-collapsed .layout-side {
  flex-basis: 66px;
  width: 66px;
}

.layout-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.layout-content {
  flex: 1;
  padding: 20px;
  min-width: 0;
}

@media (max-width: 900px) {
  .layout-side {
    flex-basis: 66px;
    width: 66px;
  }
}

@media (max-width: 640px) {
  .layout-side {
    display: none;
  }
  .layout-content {
    padding: 12px;
  }
}
</style>
