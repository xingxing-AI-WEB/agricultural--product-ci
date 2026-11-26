<script setup lang="ts">
import { useRouter } from 'vue-router'
import { useUserStore } from '@/store/user'
import { PERM } from '@/config/constants'
import { homeOf } from '@/auth/portal'

const router = useRouter()
const user = useUserStore()

/** 返回自己身份对应的工作台；商家若缺 MERCHANT_VIEW，守卫会再次 403，这里改成引导联系管理员 */
function backHome(): void {
  if (user.isMerchant && !user.hasPerm(PERM.MERCHANT_VIEW)) {
    return // 连商家工作台都进不去，按钮点了只会 403 循环；页面下方已有提示
  }
  router.replace(homeOf(user))
}
</script>

<template>
  <div class="err">
    <div class="code">403</div>
    <div class="tip">抱歉，当前账号没有访问该页面的权限</div>
    <el-button v-if="!(user.isMerchant && !user.hasPerm(PERM.MERCHANT_VIEW))" type="primary" @click="backHome">返回工作台</el-button>
    <p class="hint">
      <template v-if="user.isMerchant && !user.hasPerm(PERM.MERCHANT_VIEW)">
        当前账号是商家身份，但还没有配置商家工作台权限。请退出后联系平台管理员，检查账号归属与角色权限。
      </template>
      <template v-else-if="user.isMerchant">
        当前账号是商家身份，若商家功能无法使用，请联系平台管理员核实账号归属。
      </template>
      <template v-else>
        若确认需要访问该功能，请联系平台管理员开通对应权限。
      </template>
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
