<script setup lang="ts">
import { useRouter } from 'vue-router'
import { useUserStore } from '@/store/user'

const router = useRouter()
const user = useUserStore()

/** 商家没有平台工作台，直接回 /dashboard 会再撞一次权限，落在 403 出不去 */
function backHome(): void {
  router.replace(user.isMerchant ? '/merchant/dashboard' : '/dashboard')
}
</script>

<template>
  <div class="err">
    <div class="code">403</div>
    <div class="tip">抱歉，当前账号没有访问该页面的权限</div>
    <el-button type="primary" @click="backHome">返回工作台</el-button>
    <p v-if="user.isMerchant" class="hint">
      商家账号请使用「商家登录」入口；若商家功能全部不可用，请联系运营检查该账号的商家角色与权限。
    </p>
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

.hint {
  max-width: 420px;
  text-align: center;
  font-size: 13px;
  line-height: 1.7;
  color: var(--ink-3, #8a8f8c);
}
</style>
