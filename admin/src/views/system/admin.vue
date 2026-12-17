<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { systemApi, type AdminItem, type RoleItem } from '@/api/system'
import { shopApi } from '@/api/shop'
import { farmerApi } from '@/api/farmer'
import { BIZ, PERM } from '@/config/constants'
import { formatDateTime } from '@/utils/date'
import type { MerchantAccountView } from '@/api/types'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import MerchantAccountNotice from '@/components/MerchantAccountNotice.vue'
import { useUserStore } from '@/store/user'
import { runLoad } from '@/utils/pageLoad'

const user = useUserStore()
const admins = ref<AdminItem[]>([])
const roles = ref<RoleItem[]>([])
const loading = ref(false)
const saving = ref(false)

/**
 * 归属候选（商家 = 店铺 = 助残农户）。
 * 拉取失败不阻断本页：运营可能只有账号管理权限而没有店铺/农户查看权限，
 * 那种情况下归属下拉置空并给出提示，而不是整页报错。
 */
const shops = ref<{ shopId: number; name: string }[]>([])
const farmers = ref<{ id: number; name: string }[]>([])
const scopeDenied = ref(false)

/** 工具条筛选（设计稿 A43）：接口 adminList 无筛选参数，前端按返回数据过滤，不改接口契约 */
const filters = reactive({ keyword: '', status: 'all', type: 'all' })
const statusOptions = [
  { value: 'all', label: '全部状态' },
  { value: 'enabled', label: '启用' },
  { value: 'disabled', label: '停用' },
  { value: 'locked', label: '锁定' },
  { value: 'unactivated', label: '未激活' },
]
const typeOptions = [
  { value: 'all', label: '全部类型' },
  { value: 'platform', label: '运营账号' },
  { value: 'merchant', label: '商家工号' },
]

const filteredAdmins = computed(() => {
  const kw = filters.keyword.trim().toLowerCase()
  return admins.value.filter((a) => {
    if (kw && !`${a.account} ${a.name}`.toLowerCase().includes(kw)) return false
    const isMerchant = a.roleCodes.includes('AU')
    if (filters.type === 'platform' && isMerchant) return false
    if (filters.type === 'merchant' && !isMerchant) return false
    if (filters.status === 'enabled' && (a.status !== 1 || a.locked || a.unactivated)) return false
    if (filters.status === 'disabled' && a.status !== 0) return false
    if (filters.status === 'locked' && !a.locked) return false
    if (filters.status === 'unactivated' && !a.unactivated) return false
    return true
  })
})

function applyFilters(): void {
  // 筛选是响应式的，列表即时过滤；此按钮保留设计稿形态并预算后续接后端分页参数
}

function resetFilters(): void {
  filters.keyword = ''
  filters.status = 'all'
  filters.type = 'all'
}

const visible = ref(false)
const form = reactive({
  id: 0,
  account: '',
  name: '',
  orgName: '乡村振兴项目组',
  password: '',
  status: 1,
  roleCodes: [] as string[],
  // 归属留空用 undefined：el-select 拿到 0 会当成有值，显示成「0」而不是占位文案
  shopId: undefined as number | undefined,
  farmerId: undefined as number | undefined,
})

/** 开通结果弹窗（激活码只显示这一次） */
const openedVisible = ref(false)
const openedAccount = ref<MerchantAccountView | null>(null)
const openedSubject = ref('')

const isMerchantRole = computed(() => form.roleCodes.includes('AU'))
/** 商家工号：有归属的 AU 账号，登录名与密码都由开通流程决定，运营不必手填 */
const isMerchantAccount = computed(() => isMerchantRole.value && !!(form.shopId || form.farmerId))

/** 归属主体名：弹窗要让运营确认开的是哪家店，而不是只看工号名 */
function subjectText(shopId: number, farmerId: number): string {
  const s = shops.value.find((x) => x.shopId === shopId)
  if (s) return s.name
  const f = farmers.value.find((x) => x.id === farmerId)
  return f ? f.name : ''
}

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

async function loadSubjects(): Promise<void> {
  try {
    const [s, f] = await Promise.all([
      shopApi.list({ pageNum: 1, pageSize: BIZ.MAX_PAGE_SIZE }),
      farmerApi.list({ certStatus: 'all', pageNum: 1, pageSize: BIZ.MAX_PAGE_SIZE }),
    ])
    shops.value = s.list.map((x) => ({ shopId: x.shopId, name: x.name }))
    farmers.value = f.list.map((x) => ({ id: x.id, name: x.name }))
    scopeDenied.value = false
  } catch {
    scopeDenied.value = true
  }
}

function openEdit(row?: AdminItem): void {
  form.id = row?.id ?? 0
  form.account = row?.account ?? ''
  form.name = row?.name ?? ''
  form.orgName = row?.orgName ?? '乡村振兴项目组'
  // 新建时留空 = 服务端下发一次性激活码；编辑时留空 = 不改密码
  form.password = ''
  form.status = row?.status ?? 1
  form.roleCodes = [...(row?.roleCodes ?? [])]
  form.shopId = row?.shopId || undefined
  form.farmerId = row?.farmerId || undefined
  visible.value = true
}

async function save(): Promise<void> {
  if (!form.name.trim()) {
    ElMessage.warning('请填写姓名')
    return
  }
  if (!form.roleCodes.length) {
    ElMessage.warning('请至少分配一个角色')
    return
  }
  // 商家角色必须有归属：没绑主体的 AU 账号一登录就撞 40304，等于开了个废号
  if (isMerchantRole.value && !form.shopId && !form.farmerId) {
    ElMessage.warning('商家角色需要归属到店铺或农户')
    return
  }
  const isMerchantAcct = isMerchantAccount.value
  // 有归属时服务端自动分配工号并下发激活码，账号名/密码都不必运营填
  if (!form.id && !isMerchantAcct) {
    if (!form.account.trim()) {
      ElMessage.warning('请填写登录账号')
      return
    }
    // 平台账号（无归属）必须给初始密码 —— 服务端不再兜底 123456
    if (!form.password.trim()) {
      ElMessage.warning('请填写初始密码（≥8 位且同时包含字母与数字）')
      return
    }
  }
  saving.value = true
  try {
    const res = await systemApi.adminSave({
      id: form.id,
      account: form.account.trim(),
      name: form.name,
      orgName: form.orgName,
      password: form.password || undefined,
      status: form.status,
      roleCodes: form.roleCodes,
      // 归属必须显式送数字：下拉清空后是 ''/undefined，服务端会把「没传」理解成不改绑定
      shopId: Number(form.shopId) || 0,
      farmerId: Number(form.farmerId) || 0,
    })
    ElMessage.success('已保存')
    visible.value = false
    if (res.activateCode) {
      openedAccount.value = {
        adminId: res.id, account: res.account, name: res.name,
        shopId: res.shopId, farmerId: res.farmerId,
        activateCode: res.activateCode, activateExpireAt: res.activateExpireAt,
      }
      openedSubject.value = res.merchantName || subjectText(res.shopId, res.farmerId)
      openedVisible.value = true
    } else if (res.reused) {
      ElMessage.info(`该主体已有工号「${res.account}」，本次只补齐归属`)
    }
    load()
  } catch {
    /* 超管数量上限、归属被占用等由 request 层提示 */
  } finally {
    saving.value = false
  }
}

/** 重发激活码：只对待激活账号开放，运营把新码转交商家 */
async function reissue(row: AdminItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `为「${row.account}」重发激活码？旧码立即失效。`,
      '重发激活码',
      { confirmButtonText: '重发', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return
  }
  try {
    const res = await systemApi.adminReissue(row.id)
    openedAccount.value = {
      adminId: row.id, account: res.account, name: row.name,
      shopId: row.shopId, farmerId: row.farmerId,
      activateCode: res.activateCode, activateExpireAt: res.activateExpireAt,
    }
    openedSubject.value = row.merchantName
    openedVisible.value = true
  } catch {
    /* request 层已提示 */
  }
}

async function unlock(row: AdminItem): Promise<void> {
  try {
    await storeApiUnlock(row)
  } catch {
    // request 层已提示
  }
}

async function storeApiUnlock(row: AdminItem): Promise<void> {
  await systemApi.adminUnlock(row.id)
  ElMessage.success(`账号「${row.account}」已解锁`)
  load()
}

async function resetPassword(row: AdminItem): Promise<void> {
  try {
    const { value } = await ElMessageBox.prompt(
      `为「${row.account}」设置新密码。重置后会同时解除登录锁定。`,
      '重置账号密码',
      {
        inputType: 'password',
        inputPlaceholder: '至少 8 位，且同时包含字母和数字',
        inputValidator: (v: string) => /^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(v || '') ||
          '密码至少 8 位，且同时包含字母和数字',
        confirmButtonText: '确认重置',
      },
    )
    await systemApi.adminResetPassword(row.id, value)
    ElMessage.success('密码已重置，账号锁定已解除')
    load()
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') throw e
  }
}

function roleName(code: string): string {
  return roles.value.find((r) => r.roleCode === code)?.roleName ?? code
}

function statusTone(row: AdminItem): 'g' | 'n' | 'r' | 'o' {
  if (row.status !== 1) return 'n'
  if (row.unactivated) return 'o'
  if (row.locked) return 'r'
  return 'g'
}

function statusText(row: AdminItem): string {
  if (row.status !== 1) return '停用'
  if (row.unactivated) return '未激活'
  if (row.locked) return '锁定'
  return '启用'
}

onMounted(() => {
  runLoad(load)
  runLoad(loadSubjects)
})
</script>

<template>
  <div class="page">
    <!-- 设计稿 A43：独立标题行 -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">账号管理</div>
        <div class="ph-sub">新建 / 编辑运营与商家工号 · 绑定店铺 / 农户 · 激活码下发 · 解锁与重置密码</div>
      </div>
      <div class="ph-actions">
        <el-button v-perm="PERM.ADMIN_SAVE" type="primary" @click="openEdit()">
          <el-icon class="btn-ic"><Plus /></el-icon>新建账号
        </el-button>
      </div>
    </div>

    <PanelCard
      title="账号列表"
      :subtitle="`共 ${filteredAdmins.length} 个账号 · 商家工号 AU 必须绑定店铺或农户（超管上限 ${BIZ.SUPER_ADMIN_LIMIT} 个）`"
      body-class="no-pad"
    >
      <!-- 工具条：搜索 / 状态 / 类型 / 查询 / 重置 -->
      <div class="toolbar" style="padding: 12px 16px; justify-content: flex-end">
        <el-input
          v-model="filters.keyword"
          placeholder="搜索账号 / 姓名"
          clearable
          class="w-search"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-select v-model="filters.status" class="w-status">
          <el-option v-for="s in statusOptions" :key="s.value" :label="s.label" :value="s.value" />
        </el-select>
        <el-select v-model="filters.type" class="w-type">
          <el-option v-for="t in typeOptions" :key="t.value" :label="t.label" :value="t.value" />
        </el-select>
        <el-button @click="applyFilters">查询</el-button>
        <el-button @click="resetFilters">重置</el-button>
      </div>

      <el-table v-loading="loading" :data="filteredAdmins" empty-text="暂无账号" style="width: 100%">
        <el-table-column label="账号" min-width="150">
          <template #default="{ row }">
            <span class="acct-cell">{{ row.account }}</span>
            <el-tag v-if="row.unactivated" size="small" type="warning" effect="plain" style="margin-left: 6px">
              待激活
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="姓名" min-width="120" prop="name" />
        <el-table-column label="归属主体" min-width="150">
          <template #default="{ row }">
            <span v-if="row.merchantName">{{ row.merchantName }}</span>
            <span v-else-if="row.roleCodes.includes('AU')" style="color: var(--red)">未绑定主体</span>
            <span v-else class="text-muted">平台主体</span>
          </template>
        </el-table-column>
        <el-table-column label="组织" min-width="160" prop="orgName" />
        <el-table-column label="角色" min-width="200">
          <template #default="{ row }">
            <el-tag v-for="c in row.roleCodes" :key="c" size="small" effect="plain" style="margin-right: 4px">
              {{ roleName(c) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="120">
          <template #default="{ row }">
            <StatusBadge :tone="statusTone(row)" :text="statusText(row)" />
            <div v-if="row.failCount > 0" class="form-tip">失败 {{ row.failCount }} 次</div>
          </template>
        </el-table-column>
        <el-table-column label="最近登录" min-width="160">
          <template #default="{ row }">
            <span class="text-muted">{{ row.lastLoginTime ? formatDateTime(row.lastLoginTime) : '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="300" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.ADMIN_SAVE" link type="primary" @click="openEdit(row)">编辑</el-button>
            <el-button v-if="row.locked" v-perm="PERM.ADMIN_SAVE" link type="warning" @click="unlock(row)">解锁</el-button>
            <el-button v-if="user.isSuperAdmin" v-perm="PERM.ADMIN_SAVE" link type="danger" @click="resetPassword(row)">重置密码</el-button>
            <el-button
              v-if="row.unactivated"
              v-perm="PERM.ADMIN_SAVE"
              link
              type="warning"
              @click="reissue(row)"
            >
              重发激活码
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <!-- 新建 / 编辑账号 -->
    <el-dialog v-model="visible" :title="form.id ? '编辑账号' : '新建账号'" width="520px">
      <el-form label-width="110px">
        <el-form-item label="登录账号" :required="!isMerchantAccount">
          <el-input
            v-model="form.account"
            :disabled="!!form.id"
            maxlength="40"
            :placeholder="isMerchantAccount ? '商家留空则自动分配工号' : '如：operator2'"
          />
        </el-form-item>
        <el-form-item label="姓名" required>
          <el-input v-model="form.name" maxlength="40" />
        </el-form-item>
        <el-form-item label="所属组织">
          <el-input v-model="form.orgName" maxlength="60" placeholder="仅运营账号填写，商家工号无需组织" />
        </el-form-item>
        <el-form-item label="角色（多选）" required>
          <el-select v-model="form.roleCodes" multiple style="width: 100%">
            <el-option v-for="r in roles" :key="r.roleCode" :label="r.roleName" :value="r.roleCode" />
          </el-select>
        </el-form-item>
        <template v-if="isMerchantRole">
          <el-form-item label="归属店铺">
            <el-select v-model="form.shopId" clearable filterable :disabled="scopeDenied"
              placeholder="选择这家工号代表哪家店铺" style="width: 100%">
              <el-option v-for="s in shops" :key="s.shopId" :label="s.name" :value="s.shopId" />
            </el-select>
          </el-form-item>
          <el-form-item label="归属农户">
            <el-select v-model="form.farmerId" clearable filterable :disabled="scopeDenied"
              placeholder="助残农户（商家＝店铺＝农户，同一主体）" style="width: 100%">
              <el-option v-for="f in farmers" :key="f.id" :label="f.name" :value="f.id" />
            </el-select>
            <p v-if="scopeDenied" class="form-tip">
              当前账号没有店铺/农户查看权限，无法在此选择归属；请让有权限的运营在店铺/农户页审核开通。
            </p>
            <p v-else class="form-tip">
              店铺与农户至少填一个（AU 必须绑定店铺或农户）；一家主体只保留一个工号。
            </p>
          </el-form-item>
        </template>
        <el-form-item v-if="!form.id" label="初始密码">
          <el-input
            v-model="form.password"
            maxlength="40"
            show-password
            :placeholder="isMerchantAccount ? '留空即下发一次性激活码，商家自助设密码' : '≥8 位且同时包含字母与数字'"
          />
        </el-form-item>
        <el-form-item v-else label="重置密码">
          <el-input v-model="form.password" maxlength="40" show-password placeholder="留空 = 不修改密码" />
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
        <el-button type="primary" :loading="saving" @click="save">
          {{ form.id ? '保存' : '保存并下发激活码' }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 激活码提示弹窗：归属主体 / 登录账号 / 激活码 / 有效期，仅显示一次 -->
    <MerchantAccountNotice v-model="openedVisible" :account="openedAccount" :subject-name="openedSubject" />
  </div>
</template>

<style scoped>
.btn-ic {
  margin-right: 4px;
}

.w-search { width: 220px; }
.w-status { width: 130px; }
.w-type { width: 130px; }

.acct-cell {
  font-family: 'JetBrains Mono', 'SFMono-Regular', Consolas, monospace;
  font-size: var(--fs-xs);
}

.form-tip {
  margin: 4px 0 0;
  font-size: var(--fs-xs);
  line-height: 1.6;
  color: var(--ink-2);
}
</style>
