<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { systemApi, type AdminItem, type RoleItem } from '@/api/system'
import { PERMISSION_TREE, PERM, flattenPermCodes } from '@/config/constants'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import PermissionTree from '@/components/PermissionTree.vue'
import { runLoad } from '@/utils/pageLoad'

const user = useUserStore()
const roles = ref<RoleItem[]>([])
const admins = ref<AdminItem[]>([])
const loading = ref(false)

/** 工具条筛选：interface 无筛选参数，前端按返回数据过滤 */
const filters = reactive({ keyword: '', type: 'all', status: 'all' })
const filteredRoles = computed(() => {
  const kw = filters.keyword.trim().toLowerCase()
  return roles.value.filter((r) => {
    if (kw && !`${r.roleName} ${r.roleCode}`.toLowerCase().includes(kw)) return false
    if (filters.type === 'builtin' && !r.builtin) return false
    if (filters.type === 'custom' && r.builtin) return false
    if (filters.status === 'enabled' && r.status !== 1) return false
    if (filters.status === 'disabled' && r.status !== 0) return false
    return true
  })
})
function resetFilters(): void {
  filters.keyword = ''
  filters.type = 'all'
  filters.status = 'all'
}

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

/** 编辑内置 / `*` 角色：权限树置空（设计稿 A23 约束） */
const isBuiltinEdit = computed(() => !!form.id && roles.value.find((r) => r.id === form.id)?.builtin === true)

/** 全选：非超管只能选自己已持有的权限（权限最小化铁律，与后端 40308 一致） */
const allSelectable = computed(() => {
  const codes = flattenPermCodes(PERMISSION_TREE)
  return user.isSuperAdmin ? codes : codes.filter((c) => user.hasPerm(c))
})
const allChecked = computed(() =>
  allSelectable.value.length > 0 && allSelectable.value.every((c) => form.permissions.includes(c)),
)

function toggleAll(val: boolean): void {
  if (val) {
    form.permissions = Array.from(new Set([...form.permissions, ...allSelectable.value]))
  } else {
    const set = new Set(allSelectable.value)
    form.permissions = form.permissions.filter((c) => !set.has(c))
  }
}

const assignVisible = ref(false)
const assignSaving = ref(false)
const assignForm = reactive({ adminId: 0, roleCodes: [] as string[] })
/** 超管角色为超管专属，不在「分配角色」弹窗内授予（后端仍保留超管专属判断） */
const assignRoles = computed(() => roles.value.filter((r) => r.roleCode !== 'SUPER_ADMIN'))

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

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <!-- 设计稿 A23：独立标题行 -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">角色管理</div>
        <div class="ph-sub">创建 / 编辑角色、配置三级权限树，并为管理员分配角色（多角色权限取并集）</div>
      </div>
      <div class="ph-actions">
        <el-tooltip content="请先创建管理员账号" :disabled="admins.length > 0">
          <el-button v-perm="PERM.ROLE_ASSIGN" :disabled="!admins.length" @click="openAssign()">分配角色</el-button>
        </el-tooltip>
        <el-button v-perm="PERM.ROLE_SAVE" type="primary" @click="openEdit()">
          <el-icon class="btn-ic"><Plus /></el-icon>新建角色
        </el-button>
      </div>
    </div>

    <!-- 角色列表 -->
    <PanelCard
      title="角色列表"
      :subtitle="`共 ${filteredRoles.length} 个角色 · 内置角色不可编辑`"
      body-class="no-pad"
    >
      <div class="toolbar" style="padding: 12px 16px; justify-content: flex-end">
        <el-input v-model="filters.keyword" placeholder="搜索角色名称 / 标识" clearable class="w-search">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-select v-model="filters.type" class="w-type">
          <el-option label="全部类型" value="all" />
          <el-option label="内置" value="builtin" />
          <el-option label="自定义" value="custom" />
        </el-select>
        <el-select v-model="filters.status" class="w-status">
          <el-option label="全部状态" value="all" />
          <el-option label="启用" value="enabled" />
          <el-option label="停用" value="disabled" />
        </el-select>
        <el-button>查询</el-button>
        <el-button @click="resetFilters">重置</el-button>
      </div>

      <el-table v-loading="loading" :data="filteredRoles" empty-text="暂无角色" style="width: 100%">
        <el-table-column label="名称" min-width="140" prop="roleName" />
        <el-table-column label="标识" min-width="150">
          <template #default="{ row }"><span class="cell-mono">{{ row.roleCode }}</span></template>
        </el-table-column>
        <el-table-column label="类型" min-width="110">
          <template #default="{ row }">
            <el-tag size="small" :type="row.builtin ? 'info' : 'success'" effect="plain">
              {{ row.builtin ? '内置' : '自定义' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="权限数" min-width="100">
          <template #default="{ row }">
            {{ row.permissions.includes('*') ? '全部（*）' : row.permissions.length }}
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="100">
          <template #default="{ row }">
            <StatusBadge :tone="row.status === 1 ? 'g' : 'n'" :text="row.status === 1 ? '启用' : '停用'" />
          </template>
        </el-table-column>
        <el-table-column label="备注" min-width="240" prop="remark" show-overflow-tooltip />
        <el-table-column label="操作" min-width="150" fixed="right">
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

    <!-- 账号角色总览 -->
    <PanelCard title="账号角色总览" :subtitle="`运营管理员账号与角色标签一览（共 ${admins.length} 个账号）`" body-class="no-pad">
      <el-table :data="admins" empty-text="暂无账号" style="width: 100%">
        <el-table-column label="账号" min-width="140">
          <template #default="{ row }"><span class="cell-mono">{{ row.account }}</span></template>
        </el-table-column>
        <el-table-column label="姓名" min-width="130" prop="name" />
        <el-table-column label="组织" min-width="160" prop="orgName" />
        <el-table-column label="角色" min-width="220">
          <template #default="{ row }">
            <div class="role-tag-list">
              <el-tag v-for="c in row.roleCodes" :key="c" size="small" style="margin-right: 4px">
                {{ roles.find((r) => r.roleCode === c)?.roleName ?? c }}
              </el-tag>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="100">
          <template #default="{ row }">
            <StatusBadge
              :tone="row.status !== 1 ? 'n' : row.locked ? 'r' : 'g'"
              :text="row.status !== 1 ? '停用' : row.locked ? '锁定' : '启用'"
            />
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <!-- 角色编辑（三级权限树） -->
    <el-dialog v-model="editVisible" :title="form.id ? '编辑角色' : '新建角色'" width="640px">
      <el-form label-width="100px">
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
          <div class="perm-head">
            <el-checkbox :model-value="allChecked" :disabled="isBuiltinEdit" @change="toggleAll">全选</el-checkbox>
            <span class="text-dim">三级树形复选 · 内置 / `*` 角色权限树置空</span>
          </div>
          <div class="tree-wrap">
            <PermissionTree v-model="form.permissions" :data="PERMISSION_TREE" />
          </div>
        </el-form-item>
      </el-form>
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="权限最小化：非超级管理员只能授予自己已持有的权限；多角色权限取并集。"
      />
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存角色</el-button>
      </template>
    </el-dialog>

    <!-- 分配角色 -->
    <el-dialog v-model="assignVisible" title="分配角色" width="520px">
      <el-form label-width="100px">
        <el-form-item label="选择账号" required>
          <el-select v-model="assignForm.adminId" style="width: 100%">
            <el-option
              v-for="a in admins"
              :key="a.id"
              :label="`${a.account} · ${a.name}（${a.orgName || '—'}）`"
              :value="a.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="分配角色（多选）" required>
          <el-select v-model="assignForm.roleCodes" multiple style="width: 100%" placeholder="可多选，权限取并集">
            <el-option v-for="r in assignRoles" :key="r.roleCode" :label="r.roleName" :value="r.roleCode" />
          </el-select>
        </el-form-item>
      </el-form>
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="多角色的权限取并集；「超级管理员」为超管专属，不可在此分配。"
      />
      <template #footer>
        <el-button @click="assignVisible = false">取消</el-button>
        <el-button type="primary" :loading="assignSaving" @click="saveAssign">确认分配</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.btn-ic {
  margin-right: 4px;
}

.w-search { width: 220px; }
.w-type { width: 130px; }
.w-status { width: 130px; }

.cell-mono {
  font-family: 'JetBrains Mono', 'SFMono-Regular', Consolas, monospace;
  font-size: var(--fs-xs);
}

.role-tag-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.perm-head {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 8px;
  font-size: var(--fs-xs);
}

.tree-wrap {
  width: 100%;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  padding: 8px 10px;
  max-height: 420px;
  overflow: auto;
  background: var(--paper);
}
</style>
