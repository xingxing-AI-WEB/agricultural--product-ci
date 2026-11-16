<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { useUserStore } from '@/store/user'
import { authApi } from '@/api/auth'
import { BizError, get, isMockMode } from '@/utils/request'

const router = useRouter()
const route = useRoute()
const user = useUserStore()

const step = ref<'login' | 'mfa' | 'activate'>('login')
type LoginMode = 'platform' | 'merchant'
const loginMode = ref<LoginMode>('platform')
const mfaToken = ref('')
const mfaDemoEnabled = ref(false)
const loading = ref(false)
const formRef = ref<FormInstance>()

const form = reactive({ account: '', password: '' })
const mfaForm = reactive({ code: '' })
/** 商家首设密码：账号 + 运营转交的激活码 + 新密码（输两遍防手滑，码一旦被消费就只能找运营重发） */
const actForm = reactive({ account: '', code: '', password: '', password2: '' })

const rules: FormRules = {
  account: [{ required: true, message: '请输入账号', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
}

function defaultHome(): string {
  return user.isMerchant ? '/merchant/dashboard' : '/dashboard'
}

/**
 * 账号密码接口由运营端和商家端复用。登录前先明确入口身份，
 * 登录后再按服务端下发的 merchant 上下文校验，避免商家误入运营工作台或运营误入商家端。
 */
function assertLoginMode(): boolean {
  const actualMerchant = !!user.userInfo?.merchant?.isMerchant
  if ((loginMode.value === 'merchant') !== actualMerchant) {
    user.clearSession()
    ElMessage.error(actualMerchant
      ? '这是商家账号，请选择「商家登录」'
      : '这是运营账号，请选择「运营人员登录」')
    return false
  }
  return true
}

function goAfterLogin(): void {
  if (!assertLoginMode()) return
  const redirect = route.query.redirect as string | undefined
  router.replace(redirect || defaultHome())
}

async function onLogin(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  loading.value = true
  try {
    const res = await user.login(form.account.trim(), form.password)
    if (res.mfaRequired) {
      mfaToken.value = res.mfaToken ?? ''
      // 生产构建绝不把演示码渲染到 DOM：即使服务端误配了演示码，页面也只提示输入真实动态码
      mfaDemoEnabled.value = res.demoCodeEnabled === true && isDemoHintVisible
      step.value = 'mfa'
      // P0 修复（2026-11-05）：演示动态码提示只在本机开发/Mock 环境出现，
      // 生产构建不再向所有访问者公告「超管二次验证可被固定码绕过」
      if (mfaDemoEnabled.value) ElMessage.info('超级管理员需二次校验（当前启用演示动态码 123456）')
      else ElMessage.info('超级管理员需二次校验，请输入动态令牌')
      return
    }
    ElMessage.success('登录成功')
    goAfterLogin()
  } catch (err) {
    /* 其余错误提示已由 request 层处理 */
    // 审核自动开通的工号还没有密码 → 40106：直接把商家送到激活页，别让他对着「未激活」自己猜
    if (err instanceof BizError && err.code === 40106) {
      actForm.account = form.account.trim()
      step.value = 'activate'
    }
  } finally {
    loading.value = false
  }
}

async function onActivate(): Promise<void> {
  if (!actForm.account.trim() || !actForm.code.trim()) {
    ElMessage.warning('请填写登录账号与激活码')
    return
  }
  if (actForm.password !== actForm.password2) {
    ElMessage.warning('两次输入的密码不一致')
    return
  }
  // 与后端 40015 密码强度规则对齐：≥8 位且同时包含字母与数字，前端先拦一遍
  if (actForm.password.length < 8 || !/[a-zA-Z]/.test(actForm.password) || !/\d/.test(actForm.password)) {
    ElMessage.warning('密码至少 8 位，需包含字母和数字')
    return
  }
  loading.value = true
  try {
    const res = await authApi.activate({
      account: actForm.account.trim(),
      code: actForm.code.trim(),
      password: actForm.password,
    })
    ElMessage.success('激活成功，请用新密码登录')
    // 回填账号与刚设的密码，商家只需再点一次登录
    form.account = res.account
    form.password = actForm.password
    actForm.code = ''
    actForm.password = ''
    actForm.password2 = ''
    step.value = 'login'
    if (!res.merchantBound) ElMessage.warning('该账号还没绑定店铺或农户，请联系运营补齐归属')
  } catch {
    /* 40107 码不对 / 40108 已过期 / 40015 密码太弱，提示由 request 层给出 */
  } finally {
    loading.value = false
  }
}

async function onMfa(): Promise<void> {
  if (!mfaForm.code.trim()) {
    ElMessage.warning('请输入动态码')
    return
  }
  loading.value = true
  try {
    await user.mfaLogin(mfaToken.value, mfaForm.code.trim())
    if (!assertLoginMode()) {
      step.value = 'login'
      return
    }
    ElMessage.success('登录成功')
    goAfterLogin()
  } catch {
    /* ignore */
  } finally {
    loading.value = false
  }
}

function useDemo(account: string): void {
  form.account = account
  form.password = '123456'
}

/** P0 修复（2026-11-05）：演示账号/动态码提示只在本机出现。
 * isMockMode（VITE_USE_MOCK）或开发服务器（npm run dev）时可见；
 * 生产构建（vite build + 真实后端）彻底隐藏，不再公开「密码均为 123456」。 */
const isDemoHintVisible = isMockMode || import.meta.env.DEV

/* 品牌叙事区数据：公开接口取库内真实数量，取不到时回落到演示值 */
const brandStats = ref([
  { num: '8', label: '助残农户' },
  { num: '14', label: '社区店铺' },
  { num: '26', label: '在售山货' },
])

onMounted(async () => {
  try {
    const s = await get<{ farmers: number; shops: number; goods: number }>('/mp/home/brand-stats')
    brandStats.value = [
      { num: String(s.farmers), label: '助残农户' },
      { num: String(s.shops), label: '社区店铺' },
      { num: String(s.goods), label: '在售山货' },
    ]
  } catch {
    /* 公开接口失败不影响登录，保留演示值 */
  }
})

const brandPoints = ['快递配送 · 商家自主发货', '分账参数三层可配 · 订单快照固化', '农户资质与合规审计']
</script>

<template>
  <div class="login">
    <!-- 左：品牌叙事区 -->
    <aside class="hero">
      <div class="hero-deco hero-deco-1" />
      <div class="hero-deco hero-deco-2" />
      <svg class="hero-hills" viewBox="0 0 720 240" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 200 C 160 120 300 190 430 150 C 560 110 650 170 720 130 L720 240 L0 240 Z" fill="rgba(20,58,40,0.55)" />
        <path d="M0 225 C 180 160 340 220 480 185 C 600 155 670 200 720 180 L720 240 L0 240 Z" fill="rgba(15,42,29,0.6)" />
      </svg>

      <div class="hero-brand">
        <span class="logo">乡</span>
        <div>
          <div class="name">乡善集</div>
          <div class="en">XIANGSHANJI</div>
        </div>
      </div>

      <div class="hero-body">
        <h1 class="slogan">让每一份山货<br />都被看见</h1>
        <p class="slogan-sub">残疾人农户的农副产品，从田间直达餐桌——产地直发，每笔订单都在支持助残事业。</p>

        <div class="hero-stats">
          <div v-for="s in brandStats" :key="s.label" class="stat">
            <div class="num num-font">{{ s.num }}</div>
            <div class="lb">{{ s.label }}</div>
          </div>
        </div>

        <ul class="hero-points">
          <li v-for="p in brandPoints" :key="p"><span class="dot" />{{ p }}</li>
        </ul>
      </div>

      <div class="hero-foot">© 2026 乡善集 · 运营管理平台</div>
    </aside>

    <!-- 右：表单区 -->
    <main class="side">
      <div class="card">
        <template v-if="step === 'login'">
          <div class="welcome">
            <div class="t">{{ loginMode === 'merchant' ? '商家登录' : '运营人员登录' }}</div>
            <div class="sub">
              {{ loginMode === 'merchant'
                ? '查看自己的店铺、商品、订单与到账记录'
                : '登录运营管理平台，继续守护每一份助农订单' }}
            </div>
          </div>

          <el-radio-group v-model="loginMode" class="login-mode" size="large">
            <el-radio-button value="platform">运营人员登录</el-radio-button>
            <el-radio-button value="merchant">商家登录</el-radio-button>
          </el-radio-group>

          <div v-if="loginMode === 'merchant'" class="mode-tip">
            商家账号由农户认证或店铺审核通过后自动开通。商家也可直接使用微信小程序商家版。
            网页扫码登录需接入微信开放平台网页授权，本版仍使用账号加激活码。
          </div>

          <el-form ref="formRef" :model="form" :rules="rules" label-position="top" @keyup.enter="onLogin">
            <el-form-item label="账号" prop="account">
              <el-input v-model="form.account" placeholder="请输入登录账号" size="large" clearable>
                <template #prefix><el-icon><User /></el-icon></template>
              </el-input>
            </el-form-item>
            <el-form-item label="密码" prop="password">
              <el-input
                v-model="form.password"
                type="password"
                placeholder="请输入密码"
                size="large"
                show-password
              >
                <template #prefix><el-icon><Lock /></el-icon></template>
              </el-input>
            </el-form-item>
            <el-button type="primary" size="large" class="submit" :loading="loading" @click="onLogin">
              登 录
            </el-button>
          </el-form>

          <div v-if="loginMode === 'merchant'" class="activate-entry">
            第一次使用？拿到运营转交的激活码后，
            <el-button link type="primary" @click="step = 'activate'">在这里激活账号</el-button>
          </div>

          <div v-if="isDemoHintVisible" class="demo">
            <div class="demo-title">演示账号 <span>{{ isMockMode ? '本地 Mock 数据' : '真实后端' }} · 密码均为 123456</span></div>
            <div class="demo-list">
              <el-tag class="tag" @click="useDemo('superadmin')">superadmin · 超管（含 MFA）</el-tag>
              <!-- 商家端：登录后进「经营工作台」，数据域只剩这家店 -->
              <el-tag class="tag" type="success" @click="useDemo('merchant1')">merchant1 · 商家（李大哥家庭农场·社区直供点）</el-tag>
            </div>
          </div>
        </template>

        <template v-else-if="step === 'activate'">
          <div class="welcome">
            <div class="t">激活账号</div>
            <div class="sub">审核通过后系统已为这家店开通工号，凭运营转交的激活码设置密码</div>
          </div>

          <div class="activate-tip">
            <el-icon><Key /></el-icon>
            激活码只能用一次且有过期时间；设置成功后请用新密码登录，忘记口令请找运营重置
          </div>

          <el-form :model="actForm" label-position="top" @keyup.enter="onActivate">
            <el-form-item label="登录账号">
              <el-input v-model="actForm.account" size="large" clearable placeholder="运营告知的工号">
                <template #prefix><el-icon><User /></el-icon></template>
              </el-input>
            </el-form-item>
            <el-form-item label="激活码">
              <el-input v-model="actForm.code" size="large" clearable placeholder="如：a1b2c3d4e5f6g7h8i9j0k1l2">
                <template #prefix><el-icon><Key /></el-icon></template>
              </el-input>
            </el-form-item>
            <el-form-item label="新密码">
              <el-input
                v-model="actForm.password"
                type="password"
                size="large"
                show-password
                placeholder="≥8 位，同时包含字母与数字"
              >
                <template #prefix><el-icon><Lock /></el-icon></template>
              </el-input>
            </el-form-item>
            <el-form-item label="确认新密码">
              <el-input v-model="actForm.password2" type="password" size="large" show-password placeholder="再输一遍，避免手滑">
                <template #prefix><el-icon><Lock /></el-icon></template>
              </el-input>
            </el-form-item>
            <el-button type="primary" size="large" class="submit" :loading="loading" @click="onActivate">
              激活并设密码
            </el-button>
            <el-button text class="back" @click="step = 'login'">返回账号登录</el-button>
          </el-form>
        </template>

        <template v-else>
          <div class="mfa-tip">
            <el-icon><Lock /></el-icon>
            <template v-if="mfaDemoEnabled">
              该账号已开启 MFA 二次校验，当前环境可输入演示动态码 <b>123456</b>
            </template>
            <template v-else>
              该账号已开启 MFA 二次校验，请输入身份验证器中的 6 位动态码
            </template>
          </div>
          <el-form :model="mfaForm" label-position="top" @keyup.enter="onMfa">
            <el-form-item label="动态码">
              <el-input v-model="mfaForm.code" maxlength="6" placeholder="6 位动态码" size="large" />
            </el-form-item>
            <el-button type="primary" size="large" class="submit" :loading="loading" @click="onMfa">
              验证并登录
            </el-button>
            <el-button text class="back" @click="step = 'login'">返回账号登录</el-button>
          </el-form>
        </template>
      </div>
    </main>
  </div>
</template>

<style scoped lang="scss">
.login {
  min-height: 100vh;
  display: flex;
}

/* ------------------------------ 左：品牌叙事 ------------------------------ */
.hero {
  position: relative;
  flex: 1.15;
  min-width: 0;
  display: flex;
  flex-direction: column;
  padding: 48px 56px 28px;
  color: #fff;
  background: linear-gradient(155deg, #143a28 0%, #1d4f36 52%, #2e6b4a 100%);
  overflow: hidden;
}

.hero-deco {
  position: absolute;
  border-radius: 50%;
  filter: blur(2px);
  pointer-events: none;
}

.hero-deco-1 {
  width: 520px;
  height: 520px;
  right: -160px;
  top: -180px;
  background: rgba(232, 147, 63, 0.14);
}

.hero-deco-2 {
  width: 300px;
  height: 300px;
  left: -110px;
  bottom: 60px;
  background: rgba(125, 187, 153, 0.12);
}

.hero-hills {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  width: 100%;
  height: 240px;
  pointer-events: none;
}

.hero-brand {
  position: relative;
  display: flex;
  align-items: center;
  gap: 14px;
}

.logo {
  width: 46px;
  height: 46px;
  border-radius: 13px;
  background: linear-gradient(160deg, rgba(232, 147, 63, 0.95), rgba(201, 106, 32, 0.95));
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-serif);
  font-size: 22px;
  font-weight: 700;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
}

.hero-brand .name {
  font-family: var(--font-serif);
  font-size: 21px;
  font-weight: 700;
  letter-spacing: 0.12em;
}

.hero-brand .en {
  font-size: 10px;
  letter-spacing: 0.28em;
  color: rgba(255, 255, 255, 0.55);
  margin-top: 2px;
}

.hero-body {
  position: relative;
  margin-top: clamp(48px, 12vh, 120px);
  max-width: 520px;
}

.slogan {
  margin: 0;
  font-family: var(--font-serif);
  font-size: clamp(34px, 4.2vw, 52px);
  font-weight: 700;
  line-height: 1.28;
  letter-spacing: 0.06em;
}

.slogan-sub {
  margin: 18px 0 0;
  font-size: 14px;
  line-height: 1.9;
  color: rgba(255, 255, 255, 0.78);
  max-width: 440px;
}

.hero-stats {
  display: flex;
  gap: 44px;
  margin-top: 40px;
  padding: 20px 24px;
  border-radius: 16px;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.12);
  backdrop-filter: blur(4px);
}

.hero-stats .num {
  font-family: var(--font-serif);
  font-size: 30px;
  font-weight: 700;
  line-height: 1.1;
}

.hero-stats .lb {
  margin-top: 4px;
  font-size: 12px;
  letter-spacing: 0.08em;
  color: rgba(255, 255, 255, 0.62);
}

.hero-points {
  margin: 28px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.hero-points li {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.75);
}

.hero-points .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--amber-500);
  flex: none;
}

.hero-foot {
  position: relative;
  margin-top: auto;
  padding-top: 24px;
  font-size: 11px;
  letter-spacing: 0.06em;
  color: rgba(255, 255, 255, 0.4);
}

/* ------------------------------ 右：表单区 ------------------------------ */
.side {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background:
    radial-gradient(720px 320px at 82% -8%, rgba(232, 147, 63, 0.08), transparent 60%),
    var(--bg);
  padding: 40px 32px;
}

.card {
  width: 420px;
  max-width: 100%;
  padding: 34px 34px 26px;
  background: var(--paper);
  border-radius: 20px;
  box-shadow: 0 24px 60px rgba(52, 60, 44, 0.14), 0 2px 8px rgba(52, 60, 44, 0.06);
}

.welcome {
  margin-bottom: 24px;
}

.login-mode {
  width: 100%;
  margin-bottom: 18px;

  :deep(.el-radio-button) {
    flex: 1;
  }

  :deep(.el-radio-button__inner) {
    width: 100%;
  }
}

.mode-tip {
  margin: -6px 0 18px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--green-100);
  color: var(--green-700);
  font-size: 12px;
  line-height: 1.7;
}

.welcome .t {
  font-family: var(--font-serif);
  font-size: 26px;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.welcome .sub {
  margin-top: 6px;
  font-size: 13px;
  color: var(--ink-3);
}

.submit {
  width: 100%;
  margin-top: 4px;
  letter-spacing: 0.3em;
  text-indent: 0.3em;
}

.back {
  width: 100%;
  margin-top: 8px;
}

.mfa-tip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px;
  margin-bottom: 14px;
  border-radius: 10px;
  background: var(--amber-100);
  color: var(--amber-700);
  font-size: 12px;
}

.activate-tip {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 10px 12px;
  margin-bottom: 14px;
  border-radius: 10px;
  background: var(--green-100);
  color: var(--green-700);
  font-size: 12px;
  line-height: 1.7;
}

.activate-entry {
  margin-top: 14px;
  font-size: 12px;
  color: var(--ink-3);
  text-align: center;
}

.demo {
  margin-top: 22px;
  padding-top: 16px;
  border-top: 1px dashed var(--line);
}

.demo-title {
  font-size: 12px;
  font-weight: var(--fw-medium);
  color: var(--ink-2);
  margin-bottom: 10px;
}

.demo-title span {
  font-weight: var(--fw-regular);
  color: var(--ink-3);
  margin-left: 6px;
}

.demo-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tag {
  cursor: pointer;
}

/* ------------------------------ 响应式 ------------------------------ */
@media (max-width: 900px) {
  .hero {
    display: none;
  }
}
</style>
