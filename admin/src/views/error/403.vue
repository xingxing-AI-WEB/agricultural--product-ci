<script setup lang="ts">
import { useRouter } from 'vue-router'

const router = useRouter()
</script>

<template>
  <div class="err">
    <div class="code">403</div>
    <div class="tip">抱歉，当前账号没有访问该页面的权限</div>
    <el-button type="primary" @click="router.replace('/dashboard')">返回工作台</el-button>
  </div>
</template>

<style scoped lang="scss">
.err {
  min-height: 70vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
}

.code {
  font-family: 'Noto Serif SC', serif;
  font-size: 56px;
  font-weight: 700;
  color: var(--green-700);
}

.tip {
  color: var(--ink-2);
  margin-bottom: 8px;
}
</style>
