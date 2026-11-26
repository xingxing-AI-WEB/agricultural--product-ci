<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { useUserStore } from '@/store/user'
import { authApi } from '@/api/auth'
import { BizError, get, isMockMode } from '@/utils/request'

const router = useRouter()
const route = useRoute()
const user = useUserStore()

/** 由路由 meta 决定当前是运营端（/adm）还是商家端（/merch） */
const portal = computed(() => (route.meta.portal === 'merchant' ? 'merchant' : 'admin'))
const isMerchantPortal = computed(() => portal.value === 'merchant')

const step = ref<'login' | 'activate'>('login')
const loading = ref(false)
const formRef = ref<FormInstance>()

const form = reactive({ account: '', password: '' })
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
 * 登录后按账号身份分流。
 *
 * 原先页面上有「运营人员登录 / 商家登录」两个 Tab：商家版已经在微信小程序里，
 * 网页端再放一个商家入口，等于把内部工具暴露给外部用户，还要解释激活码、开放平台授权
 * 这些他们不该关心的事。现在统一一个入口，是谁的账号就进哪里的工作台。
 */
function goAfterLogin(): void {
  const redirect = route.query.redirect as string | undefined
  // 从商家端入口登录的必须是商家账号，反之亦然；避免拿错入口登进对方工作台
  const expectedPortal = portal.value
  const actualPortal = user.isMerchant ? 'merchant' : 'admin'
  if (expectedPortal !== actualPortal) {
    ElMessage.warning(actualPortal === 'merchant'
      ? '这是商家账号，请从商家入口登录'
      : '这是运营账号，请从运营入口登录')
    user.clearSession()
    return
  }
  router.replace(redirect || defaultHome())
}

async function onLogin(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  loading.value = true
  try {
    await user.login(form.account.trim(), form.password)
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

/** 商家端「设置登录密码」入口：带上已填账号，省一次手输 */
function startActivate(): void {
  actForm.account = form.account.trim()
  step.value = 'activate'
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


/** 演示账号一键填充：密码来自构建期环境变量（VITE_DEMO_PASSWORD）。
 * 生产构建不加载 .env.development，该值为空——避免把真实密码
 * 硬编码进前端产物（审计 2026-11-23：产物可被下载后 grep 到）。 */
const DEMO_PASSWORD = String(import.meta.env.VITE_DEMO_PASSWORD || '')
/** 密码没配到时，演示入口既不能显示、也不能静默填入空值 */
const canUseDemo = DEMO_PASSWORD.length > 0

function useDemo(account: string): void {
  if (!canUseDemo) {
    ElMessage.warning('演示密码未配置，请查看交付说明')
    return
  }
  form.account = account
  form.password = DEMO_PASSWORD
}

/**
 * 已登录但入口与身份不符（运营账号点开了 /merch、商家账号点开了 /adm）：
 * 说明用户想换账号。这里给一个明确的「退出后重登」入口，而不是让表单默默失败。
 */
const portalMismatch = computed(() => {
  if (!user.isLogin) return false
  const actual = user.isMerchant ? 'merchant' : 'admin'
  return portal.value !== actual
})

async function switchAccount(): Promise<void> {
  await user.logout()
  ElMessage.info('已退出，请用另一个账号登录')
}

/** P0 修复（2026-11-05）：演示账号/动态码提示只在本机出现。
 * isMockMode（VITE_USE_MOCK）或开发服务器（npm run dev）时可见；
 * 生产构建（vite build + 真实后端）彻底隐藏，不再公开「密码均为 123456」。
 * 2026-11-23：再叠加「密码可用」条件，避免 mock 生产构建显示入口却填入空密码。 */
const isDemoHintVisible = (isMockMode || import.meta.env.DEV) && canUseDemo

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

/* 品牌承诺：说给运营看的话，不提技术实现 */
const brandPoints = ['产地直发，商家自主发货', '助残农户实名认证与资质审核', '每笔订单收益可追溯到农户']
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
        <!-- 与小程序启动页同一枚 logo（构建时复制到 dist 根目录） -->
        <img class="logo" src="/logo.png" alt="乡善集" />
        <div>
          <div class="name">乡善集</div>
          <div class="en">XIANGSHANJI</div>
        </div>
      </div>

      <div class="hero-body">
        <h1 class="slogan">让每一份山货<br />都被看见</h1>
        <p class="slogan-sub">助残农户的时令生鲜与手作，从田间、工坊直达家门——产地直发，每笔订单都在支持一份自食其力的生活。</p>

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

      <div class="hero-foot">© 2026 乡善集 · {{ isMerchantPortal ? '商家中心' : '运营管理平台' }}</div>
    </aside>

    <!-- 右：表单区 -->
    <main class="side">
      <div class="card">
        <!-- 已登录但入口与身份不符：给「切换账号」的明确出口，而不是默默失败 -->
        <el-alert
          v-if="portalMismatch"
          class="portal-mismatch"
          type="warning"
          :closable="false"
          show-icon
        >
          <template #title>
            当前已登录「{{ user.displayName }}」（{{ user.isMerchant ? '商家账号' : '运营账号' }}），
            当前是{{ isMerchantPortal ? '商家' : '运营' }}入口。
            <el-button link type="primary" :loading="loading" @click="switchAccount">退出后切换账号</el-button>
          </template>
        </el-alert>

        <template v-if="step === 'login'">
          <div class="welcome">
            <div class="t">{{ isMerchantPortal ? '商家登录' : '运营人员登录' }}</div>
            <div class="sub">
              {{ isMerchantPortal
                ? '管理你的店铺、商品和订单，每一笔生意都清清楚楚'
                : '登录运营管理平台，继续守护每一份助农订单' }}
            </div>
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

          <!-- 商家首设密码：平台转交的一次性激活码在这里用 -->
          <div v-if="isMerchantPortal" class="activate-entry">
            首次使用？拿到平台给的激活码后，
            <el-button link type="primary" @click="startActivate">设置登录密码</el-button>
          </div>

          <div v-if="isDemoHintVisible" class="demo">
            <div class="demo-title">演示账号 <span>{{ isMockMode ? '本地 Mock 数据' : '真实后端' }} · 密码均为 {{ DEMO_PASSWORD || '见交付说明' }}</span></div>
            <div class="demo-list">
              <!-- 运营入口只展示运营账号，商家入口只展示商家账号，避免点错入口再被拦 -->
              <el-tag v-if="!isMerchantPortal" class="tag" @click="useDemo('superadmin')">superadmin · 超管</el-tag>
              <el-tag v-if="isMerchantPortal" class="tag" type="success" @click="useDemo('merchant1')">merchant1 · 商家（李大哥家庭农场·社区直供点）</el-tag>
            </div>
          </div>
        </template>

        <template v-else-if="step === 'activate'">
          <div class="welcome">
            <div class="t">首次登录 · 设置密码</div>
            <div class="sub">你的账号已开通，用收到的激活码设置一个自己的密码</div>
          </div>

          <div class="activate-tip">
            <el-icon><Key /></el-icon>
            激活码只能用一次，且有过期时间。设置成功后请用新密码登录；忘记密码请联系平台管理员重置。
          </div>

          <el-form :model="actForm" label-position="top" @keyup.enter="onActivate">
            <el-form-item label="登录账号">
              <el-input v-model="actForm.account" size="large" clearable placeholder="请输入收到的账号">
                <template #prefix><el-icon><User /></el-icon></template>
              </el-input>
            </el-form-item>
            <el-form-item label="激活码">
              <el-input v-model="actForm.code" size="large" clearable placeholder="请输入收到的激活码">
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
  background:
    radial-gradient(900px 520px at 96% 104%, rgba(46, 107, 74, 0.5), transparent 62%),
    linear-gradient(160deg, #09090b 0%, #18181b 58%, #1c1c20 100%);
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
  background: rgba(46, 107, 74, 0.3);
}

.hero-deco-2 {
  width: 300px;
  height: 300px;
  left: -110px;
  bottom: 60px;
  background: rgba(255, 255, 255, 0.05);
}

.hero-hills {
  opacity: 0.28;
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

/* 品牌 logo：直接复用小程序启动页那枚图（透明底），不再用「乡」字方块拼一个近似标识 */
.logo {
  width: 46px;
  height: 46px;
  border-radius: 10px;
  object-fit: contain;
  display: block;
  flex: 0 0 auto;
  box-shadow: none;
}

.hero-brand .name {
  font-size: 17px;
  font-weight: 600;
  letter-spacing: 0.01em;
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
  font-size: clamp(28px, 3.2vw, 40px);
  font-weight: 600;
  line-height: 1.22;
  letter-spacing: 0;
}

.slogan-sub {
  margin: 18px 0 0;
  font-size: 13px;
  line-height: 1.8;
  color: rgba(255, 255, 255, 0.62);
  max-width: 440px;
}

.hero-stats {
  display: flex;
  gap: 44px;
  margin-top: 40px;
  padding: 16px 20px;
  border-radius: var(--radius-lg);
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.1);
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
  background: hsl(var(--background));
  padding: 40px 32px;
}

.card {
  width: 400px;
  max-width: 100%;
  padding: 28px;
  background: hsl(var(--card));
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius-lg);
  box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.04);
}

/* 已登录但入口与身份不符时的提示条 */
.portal-mismatch {
  margin-bottom: 16px;
}

.welcome {
  margin-bottom: 24px;
}

.welcome .t {
  font-size: 20px;
  font-weight: 600;
  letter-spacing: 0;
}

.welcome .sub {
  margin-top: 6px;
  font-size: 13px;
  color: var(--ink-3);
}

.submit {
  width: 100%;
  margin-top: 4px;
}

.back {
  width: 100%;
  margin-top: 8px;
}

.activate-entry {
  margin-top: 14px;
  font-size: 12px;
  color: var(--ink-3);
  text-align: center;
}

.activate-tip {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 10px 12px;
  margin-bottom: 14px;
  border-radius: var(--radius-md);
  background: var(--green-100);
  color: var(--green-700);
  font-size: 12px;
  line-height: 1.7;
}

.demo {
  margin-top: 22px;
  padding-top: 16px;
  border-top: 1px solid hsl(var(--border));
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
