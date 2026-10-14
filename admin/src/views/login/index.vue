<script setup lang="ts">
import { reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { useUserStore } from '@/store/user'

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
</script>

<template>
  <div class="login">
    <div class="bg-deco" />
    <div class="card">
      <div class="brand">
        <span class="logo">乡</span>
        <div>
          <div class="name">乡助优选</div>
          <div class="sub">运营管理平台 · Operations Console</div>
        </div>
      </div>

      <template v-if="step === 'login'">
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
          <div class="demo-title">演示账号（Mock 模式，密码均为 123456）</div>
          <div class="demo-list">
            <el-tag class="tag" @click="useDemo('superadmin')">superadmin · 超管（含 MFA）</el-tag>
            <el-tag class="tag" type="warning" @click="useDemo('operator')">operator · 运营专员</el-tag>
            <el-tag class="tag" type="info" @click="useDemo('auditor')">auditor · 农户审核员</el-tag>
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
  </div>
</template>

<style scoped lang="scss">
.login {
  position: relative;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(160deg, #143a28 0%, #1d4f36 46%, #2e6b4a 100%);
  overflow: hidden;
}

.bg-deco {
  position: absolute;
  width: 620px;
  height: 620px;
  right: -180px;
  top: -160px;
  border-radius: 50%;
  background: rgba(232, 147, 63, 0.16);
  filter: blur(6px);
}

.card {
  position: relative;
  width: 400px;
  max-width: calc(100vw - 32px);
  padding: 28px 28px 22px;
  background: var(--paper);
  border-radius: 18px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.24);
}

.brand {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 22px;
}

.logo {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  background: linear-gradient(160deg, var(--green-700), var(--green-500));
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: 'Noto Serif SC', serif;
  font-size: 20px;
  font-weight: 700;
}

.brand .name {
  font-family: 'Noto Serif SC', serif;
  font-size: 18px;
  font-weight: 700;
}

.brand .sub {
  font-size: 11px;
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
  margin-top: 20px;
  padding-top: 14px;
  border-top: 1px dashed var(--line);
}

.demo-title {
  font-size: 11px;
  color: var(--ink-3);
  margin-bottom: 8px;
}

.demo-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tag {
  cursor: pointer;
}
</style>
