<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { systemApi, type AdminItem, type RoleItem } from '@/api/system'
import { PERMISSION_TREE, PERM } from '@/config/constants'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import PermissionTree from '@/components/PermissionTree.vue'

const roles = ref<RoleItem[]>([])
const admins = ref<AdminItem[]>([])
const loading = ref(false)

const editVisible = ref(false)
const saving = ref(false)
const form = reactive({
  id: 0,
  roleCode: '',
  roleName: '',
  remark: '',
  status: 1,
  permissions: [] as string[],
})

const assignVisible = ref(false)
const assignSaving = ref(false)
const assignForm = reactive({ adminId: 0, roleCodes: [] as string[] })

async function load(): Promise<void> {
  loading.value = true
  try {
    const [r, a] = await Promise.all([systemApi.roleList(), systemApi.adminList()])
    roles.value = r.list
    admins.value = a.list
  } finally {
    loading.value = false
  }
}

function openEdit(row?: RoleItem): void {
  form.id = row?.id ?? 0
  form.roleCode = row?.roleCode ?? ''
  form.roleName = row?.roleName ?? ''
  form.remark = row?.remark ?? ''
  form.status = row?.status ?? 1
  form.permissions = row?.permissions.includes('*') ? [] : [...(row?.permissions ?? [])]
  editVisible.value = true
}

async function save(): Promise<void> {
  if (!form.roleName.trim()) {
    ElMessage.warning('请填写角色名称')
    return
  }
  if (!form.id && !form.roleCode.trim()) {
    ElMessage.warning('请填写角色标识，如 AUDITOR')
    return
  }
  if (!form.permissions.length) {
    ElMessage.warning('请至少勾选一项权限')
    return
  }
  saving.value = true
  try {
    await systemApi.roleSave({
      id: form.id,
      roleCode: form.roleCode,
      roleName: form.roleName,
      remark: form.remark,
      status: form.status,
      permissions: form.permissions,
    })
    ElMessage.success('已保存')
    editVisible.value = false
    load()
  } finally {
    saving.value = false
  }
}

function openAssign(row?: AdminItem): void {
  // 无账号时按钮已禁用并给 tooltip，这里不再回落到 admins[0]（会把角色分给错误的人）
  assignForm.adminId = row?.id ?? 0
  assignForm.roleCodes = [...(row?.roleCodes ?? [])]
  assignVisible.value = true
}

async function saveAssign(): Promise<void> {
  if (!assignForm.adminId) {
    ElMessage.warning('请选择账号')
    return
  }
  assignSaving.value = true
  try {
    await systemApi.roleAssign(assignForm.adminId, assignForm.roleCodes)
    ElMessage.success('角色分配已保存')
    assignVisible.value = false
    load()
  } finally {
    assignSaving.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="page">
    <PanelCard title="角色管理" subtitle="内置仅超级管理员；其余角色由超管自助创建并勾选三级权限树">
      <template #extra>
        <el-tooltip content="请先创建管理员账号" :disabled="admins.length > 0">
          <el-button v-perm="PERM.ROLE_ASSIGN" size="small" :disabled="!admins.length" @click="openAssign()">分配角色</el-button>
        </el-tooltip>
        <el-button v-perm="PERM.ROLE_SAVE" type="primary" size="small" @click="openEdit()">
          <el-icon style="margin-right: 4px"><Plus /></el-icon>新建角色
        </el-button>
      </template>

      <el-table v-loading="loading" :data="roles" empty-text="暂无角色" style="width: 100%">
        <el-table-column label="角色名称" min-width="140" prop="roleName" />
        <el-table-column label="角色标识" min-width="150" prop="roleCode" />
        <el-table-column label="类型" min-width="110">
          <template #default="{ row }">
            <el-tag size="small" :type="row.builtin ? 'info' : 'success'" effect="plain">
              {{ row.builtin ? '内置' : '自定义' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="权限数" min-width="100">
          <template #default="{ row }">
            {{ row.permissions.includes('*') ? '全部' : row.permissions.length }}
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="100">
          <template #default="{ row }">
            <StatusBadge :tone="row.status === 1 ? 'g' : 'n'" :text="row.status === 1 ? '启用' : '停用'" />
          </template>
        </el-table-column>
        <el-table-column label="备注" min-width="240" prop="remark" show-overflow-tooltip />
        <el-table-column label="操作" min-width="130" fixed="right">
          <template #default="{ row }">
            <el-button
              v-perm="PERM.ROLE_SAVE"
              link
              type="primary"
              :disabled="row.builtin"
              @click="openEdit(row)"
            >
              编辑
            </el-button>
            <el-tooltip content="请先创建管理员账号" :disabled="admins.length > 0">
              <el-button
                v-perm="PERM.ROLE_ASSIGN"
                link
                :disabled="!admins.length"
                @click="openAssign(admins.find((a) => a.roleCodes.includes(row.roleCode)))"
              >
                分配
              </el-button>
            </el-tooltip>
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <PanelCard title="账号角色总览">
      <el-table :data="admins" size="small" empty-text="暂无账号">
        <el-table-column label="账号" min-width="140" prop="account" />
        <el-table-column label="姓名" min-width="130" prop="name" />
        <el-table-column label="组织" min-width="160" prop="orgName" />
        <el-table-column label="角色" min-width="200">
          <template #default="{ row }">
            <el-tag v-for="c in row.roleCodes" :key="c" size="small" style="margin-right: 4px">{{ c }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="MFA" min-width="80">
          <template #default="{ row }">{{ row.mfaEnabled ? '已开启' : '—' }}</template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <!-- 角色编辑 -->
    <el-dialog v-model="editVisible" :title="form.id ? '编辑角色' : '新建角色'" width="620px">
      <el-form label-width="90px">
        <el-form-item label="角色名称" required>
          <el-input v-model="form.roleName" maxlength="40" placeholder="如：农户审核员" />
        </el-form-item>
        <el-form-item label="角色标识" required>
          <el-input
            v-model="form.roleCode"
            :disabled="!!form.id"
            maxlength="40"
            placeholder="如：AUDITOR"
          />
        </el-form-item>
        <el-form-item label="状态">
          <el-radio-group v-model="form.status">
            <el-radio :value="1">启用</el-radio>
            <el-radio :value="0">停用</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="form.remark" type="textarea" :rows="2" maxlength="200" />
        </el-form-item>
        <el-form-item label="权限配置">
          <div class="tree-wrap">
            <PermissionTree v-model="form.permissions" :data="PERMISSION_TREE" />
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>

    <!-- 分配角色 -->
    <el-dialog v-model="assignVisible" title="分配角色" width="480px">
      <el-form label-width="80px">
        <el-form-item label="账号">
          <el-select v-model="assignForm.adminId" style="width: 100%">
            <el-option
              v-for="a in admins"
              :key="a.id"
              :label="`${a.name}（${a.account}）`"
              :value="a.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="角色">
          <el-select v-model="assignForm.roleCodes" multiple style="width: 100%" placeholder="可多选，权限取并集">
            <el-option v-for="r in roles" :key="r.roleCode" :label="r.roleName" :value="r.roleCode" />
          </el-select>
        </el-form-item>
      </el-form>
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="超级管理员角色强制 MFA，且账号数 ≤ 2（主文档 Q8）"
      />
      <template #footer>
        <el-button @click="assignVisible = false">取消</el-button>
        <el-button type="primary" :loading="assignSaving" @click="saveAssign">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.tree-wrap {
  width: 100%;
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 8px 10px;
  background: #fdfcf8;
}
</style>
