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
    <h1 class="tip">当前账号没有访问该页面的权限</h1>
    <p class="sub">如需访问，请联系平台管理员检查账号归属与角色权限</p>
    <el-button
      v-if="!(user.isMerchant && !user.hasPerm(PERM.MERCHANT_VIEW))"
      type="primary"
      class="back"
      @click="backHome"
    >
      返回工作台
    </el-button>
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
  /* 设计稿实测：数字是超大浅灰水印（字号约 144px、色值即 --line），
     不是正文级字号，也不抢标题的主视觉 */
  font-size: 144px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.01em;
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

.hint {
  max-width: 460px;
  margin: 18px 0 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--ink-3);
}
</style>
