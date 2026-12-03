<script setup lang="ts">
import { useRouter } from 'vue-router'

const router = useRouter()
</script>

<template>
  <div class="err">
    <div class="code">404</div>
    <h1 class="tip">页面不存在或已被移除</h1>
    <p class="sub">请检查链接是否正确，或返回工作台重新进入</p>
    <el-button type="primary" class="back" @click="router.replace('/dashboard')">
      返回工作台
    </el-button>
  </div>
</template>

<style scoped lang="scss">
/* A29：内容区垂直居中，超大浅色数字 + 深色标题 + 说明 + 主按钮 */
.err {
  min-height: 70vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px 24px;
  text-align: center;
}

.code {
  font-family: var(--font-serif);
  font-size: 72px;
  font-weight: 700;
  line-height: 1.1;
  letter-spacing: 0.02em;
  font-variant-numeric: lining-nums;
  color: var(--line);
  user-select: none;
}

.tip {
  margin: 18px 0 0;
  font-size: 20px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--ink);
}

.sub {
  margin: 10px 0 0;
  font-size: 14px;
  line-height: 1.6;
  color: var(--ink-2);
}

.back {
  margin-top: 26px;
  min-width: 132px;
  height: 40px;
  font-size: 14px;
}
</style>
