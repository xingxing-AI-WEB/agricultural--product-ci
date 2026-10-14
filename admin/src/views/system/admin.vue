<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { systemApi, type AdminItem, type RoleItem } from '@/api/system'
import { BIZ, PERM } from '@/config/constants'
import { formatDateTime } from '@/utils/date'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'

const admins = ref<AdminItem[]>([])
const roles = ref<RoleItem[]>([])
const loading = ref(false)
const saving = ref(false)

const visible = ref(false)
const form = reactive({
  id: 0,
  account: '',
  name: '',
  orgName: '乡村振兴项目组',
  password: '123456',
  status: 1,
  roleCodes: [] as string[],
})

async function load(): Promise<void> {
  loading.value = true
  try {
    const [a, r] = await Promise.all([systemApi.adminList(), systemApi.roleList()])
    admins.value = a.list
    roles.value = r.list
  } finally {
    loading.value = false
  }
}

function openEdit(row?: AdminItem): void {
  form.id = row?.id ?? 0
  form.account = row?.account ?? ''
  form.name = row?.name ?? ''
  form.orgName = row?.orgName ?? '乡村振兴项目组'
  form.password = '123456'
  form.status = row?.status ?? 1
  form.roleCodes = [...(row?.roleCodes ?? [])]
  visible.value = true
}

async function save(): Promise<void> {
  if (!form.id && !form.account.trim()) {
    ElMessage.warning('请填写登录账号')
    return
  }
  if (!form.name.trim()) {
    ElMessage.warning('请填写姓名')
    return
  }
  if (!form.roleCodes.length) {
    ElMessage.warning('请至少分配一个角色')
    return
  }
  saving.value = true
  try {
    await systemApi.adminSave({
      id: form.id,
      account: form.account,
      name: form.name,
      orgName: form.orgName,
      password: form.password,
      status: form.status,
      roleCodes: form.roleCodes,
    })
    ElMessage.success('已保存')
    visible.value = false
    load()
  } catch {
    /* 超管数量上限等由 request 层提示 */
  } finally {
    saving.value = false
  }
}

function roleName(code: string): string {
  return roles.value.find((r) => r.roleCode === code)?.roleName ?? code
}

onMounted(load)
</script>

<template>
  <div class="page">
    <PanelCard title="账号管理" :subtitle="`超级管理员账号数上限 ${BIZ.SUPER_ADMIN_LIMIT} 个，强制 MFA`">
      <template #extra>
        <el-button v-perm="PERM.ADMIN_SAVE" type="primary" size="small" @click="openEdit()">
          <el-icon style="margin-right: 4px"><Plus /></el-icon>新建账号
        </el-button>
      </template>

      <el-table v-loading="loading" :data="admins" empty-text="暂无账号" style="width: 100%">
        <el-table-column label="账号" min-width="140" prop="account" />
        <el-table-column label="姓名" min-width="130" prop="name" />
        <el-table-column label="所属组织" min-width="170" prop="orgName" />
        <el-table-column label="角色" min-width="200">
          <template #default="{ row }">
            <el-tag v-for="c in row.roleCodes" :key="c" size="small" effect="plain" style="margin-right: 4px">
              {{ roleName(c) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="MFA" min-width="90">
          <template #default="{ row }">
            <el-tag size="small" :type="row.mfaEnabled ? 'success' : 'info'" effect="plain">
              {{ row.mfaEnabled ? '强制' : '未开启' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="100">
          <template #default="{ row }">
            <StatusBadge :tone="row.status === 1 ? 'g' : 'n'" :text="row.status === 1 ? '启用' : '停用'" />
          </template>
        </el-table-column>
        <el-table-column label="最近登录" min-width="160">
          <template #default="{ row }">
            <span class="text-muted">{{ row.lastLoginTime ? formatDateTime(row.lastLoginTime) : '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="100" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.ADMIN_SAVE" link type="primary" @click="openEdit(row)">编辑</el-button>
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <el-dialog v-model="visible" :title="form.id ? '编辑账号' : '新建账号'" width="480px">
      <el-form label-width="90px">
        <el-form-item label="登录账号" required>
          <el-input v-model="form.account" :disabled="!!form.id" maxlength="40" placeholder="如：operator2" />
        </el-form-item>
        <el-form-item label="姓名" required>
          <el-input v-model="form.name" maxlength="40" />
        </el-form-item>
        <el-form-item label="所属组织">
          <el-input v-model="form.orgName" maxlength="60" />
        </el-form-item>
        <el-form-item v-if="!form.id" label="初始密码">
          <el-input v-model="form.password" maxlength="40" />
        </el-form-item>
        <el-form-item label="角色" required>
          <el-select v-model="form.roleCodes" multiple style="width: 100%">
            <el-option v-for="r in roles" :key="r.roleCode" :label="r.roleName" :value="r.roleCode" />
          </el-select>
        </el-form-item>
        <el-form-item label="状态">
          <el-radio-group v-model="form.status">
            <el-radio :value="1">启用</el-radio>
            <el-radio :value="0">停用</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>
