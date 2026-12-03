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
  { num: '8', unit: '位', label: '助残农户' },
  { num: '14', unit: '家', label: '社区店铺' },
  { num: '26', unit: '件', label: '在售山货' },
])

/**
 * 页脚主体与备案：走平台设置下发（该接口无鉴权，登录前即可读）。
 * 原先这里写死「会泽县瓦窑农产品有限公司 · 滇 ICP 备 ××××××× 号」——
 * 运营换主体后登录页还是旧公司名，而 `×` 号是典型开发占位，
 * 且这是未登录用户能看到的唯一品牌信息。
 * 取不到就不渲染整行，不显示占位符。
 */
const heroFoot = ref('')

onMounted(async () => {
  try {
    const s = await get<{ farmers: number; shops: number; goods: number }>('/mp/home/brand-stats')
    brandStats.value = [
      { num: String(s.farmers), unit: '位', label: '助残农户' },
      { num: String(s.shops), unit: '家', label: '社区店铺' },
      { num: String(s.goods), unit: '件', label: '在售山货' },
    ]
  } catch {
    /* 公开接口失败不影响登录，保留演示值 */
  }
  try {
    const c = await get<{ operatorSubject?: string; icpNo?: string }>('/mp/content/config')
    heroFoot.value = [c.operatorSubject, c.icpNo].filter(Boolean).join(' · ')
  } catch {
    /* 取不到就不显示页脚主体，不留占位文案 */
  }
})

/* 品牌承诺：说给运营看的话，不提技术实现（文案对齐 A30 设计稿） */
const brandPoints = [
  '认证材料审核通过后 24 小时内删除或匿名化',
  '每一次查看都留痕，农户可自查',
  '平台服务费 5%，不从中额外扣费',
]
</script>

<template>
  <div class="login">
    <!-- 左：品牌叙事区（A30：整块深绿 #17422f，纯色不叠加装饰） -->
    <aside class="hero">
      <div class="hero-brand">
        <!-- 品牌标记：白底圆形 + 深绿秧苗，与设计稿同一形态 -->
        <span class="mark" aria-hidden="true">
          <svg viewBox="0 0 32 32">
            <path d="M16 27.5V16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
            <path d="M15.4 17.4C10.2 17.8 6.6 14.3 6.4 8.6c5.4-.6 8.8 2.9 9 8.8Z" fill="currentColor" />
            <path d="M16.8 14.6C16.9 9.6 20.3 6.3 26 6.3c.4 5.2-2.9 8.4-9.2 8.3Z" fill="currentColor" />
          </svg>
        </span>
        <div class="brand-text">
          <div class="name">乡善集</div>
          <div class="en">XIANGSHANJI</div>
        </div>
      </div>

      <div class="hero-body">
        <h1 class="slogan">让每一份山货<br />都被看见</h1>
        <p class="slogan-sub">平台帮你拍故事、代运营视频，<br />农户只管做好东西、按时发货。</p>

        <div class="hero-stats">
          <div v-for="s in brandStats" :key="s.label" class="stat">
            <div class="lb">{{ s.label }}</div>
            <div class="num num-font">{{ s.num }}<small>{{ s.unit }}</small></div>
          </div>
        </div>

        <ul class="hero-points">
          <li v-for="p in brandPoints" :key="p">
            <span class="tick" aria-hidden="true">
              <svg viewBox="0 0 16 16">
                <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="1.2" />
                <path d="M4.8 8.3 7 10.4l4.2-4.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
            {{ p }}
          </li>
        </ul>
      </div>

      <div v-if="heroFoot" class="hero-foot">{{ heroFoot }}</div>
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
            <div class="t">{{ isMerchantPortal ? '商家登录' : '运营登录' }}</div>
            <div class="sub">请使用工号登录，商家请走商家入口</div>
          </div>

          <el-form
            ref="formRef"
            :model="form"
            :rules="rules"
            label-position="top"
            hide-required-asterisk
            @keyup.enter="onLogin"
          >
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

          <div class="forgot">忘记密码？联系超级管理员重置</div>

          <!-- 商家首设密码：平台转交的一次性激活码在这里用 -->
          <div v-if="isMerchantPortal" class="activate-entry">
            首次使用？拿到平台给的激活码后，
            <el-button link type="primary" @click="startActivate">设置登录密码</el-button>
          </div>

          <div v-if="isDemoHintVisible" class="demo">
            <div class="demo-title">演示账号（仅本机可见）</div>
            <div class="demo-list">
              <!-- 设计稿是两行都列出来：运营账号填运营入口、商家账号填商家入口，
                   点错入口登录会被登录流程拦下并提示该走哪个入口，不会静默失败 -->
              <div v-if="!isMerchantPortal" class="demo-row">
                <span class="acc">superadmin</span>
                <span class="sep">/</span>
                <span class="who">超级管理员</span>
                <el-button link type="primary" class="fill" @click="useDemo('superadmin')">一键填充</el-button>
              </div>
              <div class="demo-row">
                <span class="acc">merchant1</span>
                <span class="sep">/</span>
                <span class="who">{{ isMerchantPortal ? '商家账号' : '商家账号 · 请从 /merch 登录' }}</span>
                <el-button link type="primary" class="fill" @click="useDemo('merchant1')">一键填充</el-button>
              </div>
            </div>
          </div>

          <div class="portals-note">
            商家入口：/merch · 同一表单，欢迎语与落地页不同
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

          <el-form :model="actForm" label-position="top" hide-required-asterisk @keyup.enter="onActivate">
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

/* ------------------------------ 左：品牌叙事（A30 深绿整块） ------------------------------ */
.hero {
  position: relative;
  /* 设计稿为左右各半：左品牌区 720 / 右表单区 720 */
  flex: 0 0 50%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  padding: 50px 76px 36px;
  color: #fff;
  background: var(--green-800);
}

.hero-brand {
  display: flex;
  align-items: center;
  gap: 14px;
}

/* 品牌标记：白色圆底 + 深绿秧苗（设计稿为单色标，不用彩色启动图） */
.mark {
  flex: 0 0 52px;
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: #fff;
  color: var(--green-800);
  display: inline-flex;
  align-items: center;
  justify-content: center;

  svg {
    width: 30px;
    height: 30px;
    display: block;
  }
}

.brand-text .name {
  font-size: 26px;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: 0.02em;
}

.brand-text .en {
  font-size: 10px;
  line-height: 1.4;
  letter-spacing: 0.28em;
  color: rgba(255, 255, 255, 0.6);
}

.hero-body {
  margin-top: auto;
  margin-bottom: auto;
  padding: 0;
  max-width: 540px;
}

.slogan {
  margin: 0;
  font-family: var(--font-serif);
  font-size: 48px;
  font-weight: 700;
  line-height: 1.26;
  letter-spacing: 0.01em;
}

.slogan-sub {
  margin: 30px 0 0;
  font-size: 15px;
  line-height: 1.9;
  color: rgba(255, 255, 255, 0.78);
}

/* 三个经营数据：竖线分隔，无卡片底 */
.hero-stats {
  display: flex;
  margin-top: 38px;
}

.hero-stats .stat {
  flex: 1;
  min-width: 0;
  padding-left: 24px;
  border-left: 1px solid rgba(255, 255, 255, 0.16);

  &:first-child {
    padding-left: 0;
    border-left: 0;
  }
}

.hero-stats .lb {
  font-size: 13px;
  line-height: 1.5;
  color: rgba(255, 255, 255, 0.74);
}

.hero-stats .num {
  margin-top: 8px;
  font-size: 30px;
  font-weight: 700;
  line-height: 1.2;
  font-variant-numeric: tabular-nums lining-nums;

  small {
    margin-left: 4px;
    font-family: var(--font-sans);
    font-size: 13px;
    font-weight: 400;
    color: rgba(255, 255, 255, 0.74);
  }
}

/* 三条承诺：圆圈勾选 */
.hero-points {
  margin: 40px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.hero-points li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  font-size: 13px;
  line-height: 1.6;
  color: rgba(255, 255, 255, 0.82);
}

.hero-points .tick {
  flex: 0 0 18px;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  color: rgba(255, 255, 255, 0.9);

  svg {
    width: 18px;
    height: 18px;
    display: block;
  }
}

.hero-foot {
  font-size: 12px;
  line-height: 1.6;
  letter-spacing: 0.02em;
  color: rgba(255, 255, 255, 0.45);
}

/* ------------------------------ 右：表单区 ------------------------------ */
.side {
  flex: 0 0 50%;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg);
  padding: 40px 32px;
}

.card {
  /* 设计稿卡宽约 502（内宽 438 + 左右 padding 32），表单是单列，取 460 档位 */
  width: 460px;
  max-width: 100%;
  padding: 32px;
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  box-shadow: none;
}

/* 已登录但入口与身份不符时的提示条 */
.portal-mismatch {
  margin-bottom: 16px;
}

.welcome {
  margin-bottom: 22px;
}

.welcome .t {
  font-size: 20px;
  font-weight: 600;
  letter-spacing: 0;
}

.welcome .sub {
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--ink-2);
}

/* 表单行距按设计稿收紧：label 13，输入框 40 高 */
:deep(.el-form-item) {
  margin-bottom: 16px;
}

:deep(.el-form-item__label) {
  padding-bottom: 6px;
  font-size: 13px;
  font-weight: 400;
  color: var(--ink-2);
}

:deep(.el-input__wrapper) {
  height: 40px;
  border-radius: var(--radius-md);
}

:deep(.el-input__inner) {
  height: 38px;
}

.submit {
  width: 100%;
  height: 40px;
  margin-top: 6px;
  font-size: 15px;
  letter-spacing: 0.08em;
}

.back {
  width: 100%;
  margin-top: 8px;
}

.forgot {
  margin-top: 14px;
  font-size: 13px;
  color: var(--ink-2);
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

/* 演示账号：浅灰圆角块 + 两行 + 右侧一键填充 */
.demo {
  margin-top: 20px;
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: #f4f4f5;
}

.demo-title {
  font-size: 12px;
  color: var(--ink-2);
}

.demo-list {
  margin-top: 4px;
}

.demo-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 0;
  font-size: 13px;
  color: var(--ink);
  border-top: 1px solid var(--line);

  &:first-child {
    border-top: 0;
  }

  .sep {
    color: var(--ink-3);
  }

  .who {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--ink-2);
  }

  .fill {
    margin-left: auto;
    flex: none;
    font-size: 13px;
  }
}

.portals-note {
  margin-top: 18px;
  font-size: 12px;
  text-align: center;
  color: var(--ink-3);
}

/* ------------------------------ 响应式 ------------------------------ */
@media (max-width: 900px) {
  .hero {
    display: none;
  }
}
</style>
