<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { useUserStore } from '@/store/user'
import { get, isMockMode } from '@/utils/request'

const router = useRouter()
const route = useRoute()
const user = useUserStore()

const step = ref<'login' | 'mfa'>('login')
const mfaToken = ref('')
const loading = ref(false)
const formRef = ref<FormInstance>()

const form = reactive({ account: '', password: '' })
const mfaForm = reactive({ code: '' })

const rules: FormRules = {
  account: [{ required: true, message: '请输入账号', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
}

async function onLogin(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  loading.value = true
  try {
    const res = await user.login(form.account.trim(), form.password)
    if (res.mfaRequired) {
      mfaToken.value = res.mfaToken ?? ''
      step.value = 'mfa'
      ElMessage.info('超级管理员需二次校验（演示动态码 123456）')
      return
    }
    ElMessage.success('登录成功')
    router.replace((route.query.redirect as string) || '/dashboard')
  } catch {
    /* 错误提示已由 request 层处理 */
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
    ElMessage.success('登录成功')
    router.replace((route.query.redirect as string) || '/dashboard')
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

/* 品牌叙事区数据：公开接口取库内真实数量，取不到时回落到演示值 */
const brandStats = ref([
  { num: '8', label: '助残农户' },
  { num: '14', label: '社区门店' },
  { num: '26', label: '在售山货' },
])

onMounted(async () => {
  try {
    const s = await get<{ farmers: number; shops: number; goods: number }>('/mp/home/brand-stats')
    brandStats.value = [
      { num: String(s.farmers), label: '助残农户' },
      { num: String(s.shops), label: '社区门店' },
      { num: String(s.goods), label: '在售山货' },
    ]
  } catch {
    /* 公开接口失败不影响登录，保留演示值 */
  }
})

const brandPoints = ['全国快递 · 接单即发货', '分账参数三层可配 · 订单快照固化', '农户资质与合规审计']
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
        <p class="slogan-sub">残疾人农户的农副产品，从田间直达餐桌——产地直发全国快递，每笔订单都在支持助残事业。</p>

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
            <div class="t">欢迎回来</div>
            <div class="sub">登录运营管理平台，继续守护每一份助农订单</div>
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

          <div class="demo">
            <div class="demo-title">演示账号 <span>{{ isMockMode ? '本地 Mock 数据' : '真实后端' }} · 密码均为 123456</span></div>
            <div class="demo-list">
              <el-tag class="tag" @click="useDemo('superadmin')">superadmin · 超管（含 MFA）</el-tag>
              <el-tag class="tag" type="warning" @click="useDemo('operator')">operator · 运营专员</el-tag>
              <el-tag class="tag" type="info" @click="useDemo('auditor')">auditor · 农户审核员</el-tag>
              <!-- 商家端：登录后进「经营工作台」，数据域只剩这家店 -->
              <el-tag class="tag" type="success" @click="useDemo('merchant9')">merchant9 · 商家（鲜果园·麓山店）</el-tag>
              <!-- 助残农户：与门店商家同一角色，但归属 farmerId，多一个「爱心与荣誉」入口 -->
              <el-tag class="tag" type="success" @click="useDemo('nonghu')">nonghu · 助残农户（李大哥家庭农场）</el-tag>
            </div>
          </div>
        </template>

        <template v-else>
          <div class="mfa-tip">
            <el-icon><Lock /></el-icon>
            该账号已开启 MFA 二次校验，请输入 6 位动态码（演示码 <b>123456</b>）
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
