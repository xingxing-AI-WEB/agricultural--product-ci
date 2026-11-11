<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { farmerApi, type FarmerListItem, type FarmerSummary } from '@/api/farmer'
import { BIZ, CERT_STATUS, DISABILITY_LEVELS, DISABILITY_TYPES, FARMER_MATERIAL_TYPES, PERM } from '@/config/constants'
import { formatWan } from '@/utils/money'
import type { MerchantAccountView } from '@/api/types'
import PanelCard from '@/components/PanelCard.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import ExportButton from '@/components/ExportButton.vue'
import MerchantAccountNotice from '@/components/MerchantAccountNotice.vue'

const route = useRoute()
const router = useRouter()

const tabs = [
  { key: 'all', name: '全部' },
  { key: '1', name: '已认证' },
  { key: '0', name: '待审核' },
  { key: '2', name: '已驳回' },
]

const query = reactive({ certStatus: String(route.query.certStatus ?? 'all'), keyword: '', pageNum: 1, pageSize: BIZ.PAGE_SIZE })
const list = ref<FarmerListItem[]>([])
const total = ref(0)
const loading = ref(false)
const summary = ref<FarmerSummary | null>(null)

/* ---- 代建商家（二期） ---- */
const createVisible = ref(false)
const creating = ref(false)
const resetting = ref(false)
const createForm = reactive({ name: '', contactName: '', phone: '', regionText: '', disabilityType: '肢体残疾', disabilityLevel: 0, story: '' })
const enrollResult = reactive({ show: false, name: '', code: '', account: '', activateCode: '' })

/** 认证通过后自动开通的商家工号（激活码只显示这一次） */
const openedVisible = ref(false)
const openedAccount = ref<MerchantAccountView | null>(null)
const openedSubject = ref('')

function openCreate() {
  Object.assign(createForm, { name: '', contactName: '', phone: '', regionText: '', disabilityType: '肢体残疾', disabilityLevel: 0, story: '' })
  enrollResult.show = false
  createVisible.value = true
}

async function submitCreate() {
  if (!createForm.name.trim() || !createForm.contactName.trim()) { ElMessage.warning('请填写商家名称与联系人'); return }
  if (!/^1[3-9]\d{9}$/.test(createForm.phone.trim())) { ElMessage.warning('请填写正确的联系手机号'); return }
  creating.value = true
  try {
    const res = await farmerApi.create({
      name: createForm.name.trim(), contactName: createForm.contactName.trim(),
      phone: createForm.phone.trim(), regionText: createForm.regionText.trim(),
      disabilityType: createForm.disabilityType, disabilityLevel: createForm.disabilityLevel,
      story: createForm.story.trim(),
    })
    enrollResult.show = true
    enrollResult.name = res.name
    enrollResult.code = res.enrollCode
    // 代建即运营确认（免材料审核），所以后台工号也一并开通，激活码要一起转交商家
    enrollResult.account = res.merchantAccount?.account || ''
    enrollResult.activateCode = res.merchantAccount?.activateCode || ''
    ElMessage.success('商家已创建')
    await load()
  } finally { creating.value = false }
}

/** P0 修复（2026-11-05）：重置入驻码会使原码立即失效、传入 userId 时还会解绑
 * 认领人（影响商家登录），必须先确认后果；补 loading 防连点。 */
async function resetEnroll(row: FarmerListItem) {
  const clearOwner = Number(row.userId || 0) ? 1 : 0
  try {
    await ElMessageBox.confirm(
      clearOwner
        ? `重置「${row.name}」的入驻码：原码立即失效，且将解绑当前认领人（该商家将无法用旧码登录），确定继续？`
        : `重置「${row.name}」的入驻码：原码立即失效，确定继续？`,
      '重置入驻码',
      { type: 'warning', confirmButtonText: '确定重置', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  resetting.value = true
  try {
    const res = await farmerApi.enrollReset({ farmerId: row.id, clearOwner })
    enrollResult.show = true
    enrollResult.name = row.name
    enrollResult.code = res.enrollCode
    ElMessage.success(res.unbound ? '已重置并解绑原认领人' : '入驻码已重置')
  } finally {
    resetting.value = false
  }
}

const rejectVisible = ref(false)
const rejectReason = ref('')
const rejectTarget = ref<FarmerListItem | null>(null)

function certMeta(status: number) {
  return CERT_STATUS[status] ?? { text: '未知', tone: 'n' as const }
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const [res, sum] = await Promise.all([farmerApi.list({ ...query }), farmerApi.summary()])
    list.value = res.list
    total.value = res.total
    summary.value = sum
  } finally {
    loading.value = false
  }
}

function search(): void {
  query.pageNum = 1
  load()
}

async function approve(row: FarmerListItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确认通过「${row.name}」的农户认证？通过后认证材料将在 24 小时内删除或匿名化，并自动开通这位农户的商家后台工号。`,
      '认证审核',
      { type: 'warning', confirmButtonText: '确认通过' },
    )
  } catch {
    return
  }
  try {
    const res = await farmerApi.audit({ farmerId: row.id, result: 1, reason: '' })
    ElMessage.success('已通过认证')
    openedAccount.value = res.merchantAccount || null
    openedSubject.value = row.name
    openedVisible.value = !!res.merchantAccount
    load()
  } catch {
    /* ignore */
  }
}

function openReject(row: FarmerListItem): void {
  rejectTarget.value = row
  rejectReason.value = ''
  rejectVisible.value = true
}

/* ---------------- 认证材料查看（P0-6 配套） ---------------- */
const materialsVisible = ref(false)
const materialsLoading = ref(false)
const materialsTarget = ref<FarmerListItem | null>(null)
interface MaterialRow { type: string; typeText: string; url: string; timeText: string; note: string }
const materialsRows = ref<MaterialRow[]>([])

async function openMaterials(row: FarmerListItem): Promise<void> {
  materialsTarget.value = row
  materialsRows.value = []
  materialsVisible.value = true
  materialsLoading.value = true
  try {
    // 材料类型必须与 server/src/rules.js 的 key 完全一致，否则后端按类型精确报缺
    const types: Array<{ key: string; name: string }> =
      (row as FarmerListItem & { materialTypes?: Array<{ key: string; name: string }> }).materialTypes ||
      FARMER_MATERIAL_TYPES
    const results = await Promise.all(
      types.map(async (t) => {
        try {
          const r = await farmerApi.material(row.id, t.key)
          return {
            type: t.key,
            typeText: t.name,
            url: r.url || '',
            timeText: '',
            note: (r as { legacy?: boolean; note?: string }).legacy
              ? '该材料提交于旧版（仅存档名称），无图片'
              : '',
          } as MaterialRow
        } catch {
          return { type: t.key, typeText: t.name, url: '', timeText: '', note: '未上传该类型材料' } as MaterialRow
        }
      })
    )
    materialsRows.value = results
  } finally {
    materialsLoading.value = false
  }
}

async function submitReject(): Promise<void> {
  if (!rejectReason.value.trim()) {
    ElMessage.warning('驳回原因必填')
    return
  }
  if (!rejectTarget.value) return
  try {
    await farmerApi.audit({ farmerId: rejectTarget.value.id, result: 2, reason: rejectReason.value.trim() })
    ElMessage.success('已驳回并短信通知农户')
    rejectVisible.value = false
    load()
  } catch {
    /* ignore */
  }
}

onMounted(load)
</script>

<template>
  <div class="page">
    <div class="kpi-grid three">
      <div class="stat">
        <div class="lb">入驻农户总数</div>
        <div class="num num-font">{{ summary?.total ?? 0 }}<small> 户</small></div>
        <div class="ds">覆盖 {{ summary?.villageCount ?? 0 }} 个乡村</div>
      </div>
      <div class="stat">
        <div class="lb">已认证农户</div>
        <div class="num num-font">{{ summary?.certified ?? 0 }}<small> 户</small></div>
        <div class="ds">认证率 {{ summary?.certRate ?? 0 }}%</div>
      </div>
      <div class="stat">
        <div class="lb">累计带动增收</div>
        <div class="num num-font">{{ formatWan(summary?.incomeTotalFen ?? 0) }}</div>
        <div class="ds">户均增收 <span class="up">{{ formatWan(summary?.avgIncomeFen ?? 0) }}</span></div>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs
          :model-value="query.certStatus"
          :options="tabs"
          @update:model-value="(v) => { query.certStatus = String(v); search() }"
        />
        <div class="spacer" />
        <!-- 主操作降级为次要样式：筛选工具条以查数为主，新建不该抢视觉焦点 -->
        <el-button v-perm="PERM.FARMER_SAVE" plain @click="openCreate">新建商家</el-button>
        <el-input
          v-model="query.keyword"
          placeholder="农户名 / 地区"
          clearable
          style="width: 180px"
          @keyup.enter="search"
          @clear="search"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <ExportButton
          v-perm="PERM.FARMER_EXPORT"
          label="导出名单"
          :handler="farmerApi.exportList"
        />
      </div>

      <el-table v-loading="loading" :data="list" empty-text="暂无农户" style="width: 100%">
        <el-table-column label="农户" min-width="200">
          <template #default="{ row }">
            <div class="farmer-cell">
              <span class="avatar"><el-icon><User /></el-icon></span>
              <span class="gname">{{ row.name }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="所在地区" min-width="180" prop="region" />
        <el-table-column label="残疾类型 / 等级" min-width="170">
          <template #default="{ row }">{{ row.disabilityText || row.disabilityType }}</template>
        </el-table-column>
        <el-table-column label="在售商品" min-width="110">
          <template #default="{ row }">{{ row.goodsCount }} 款</template>
        </el-table-column>
        <el-table-column label="累计增收" min-width="120">
          <template #default="{ row }">
            <span class="price">{{ formatWan(row.incomeFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="110">
          <template #default="{ row }">
            <StatusBadge :tone="certMeta(row.certStatus).tone" :text="certMeta(row.certStatus).text" />
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="200" fixed="right">
          <template #default="{ row }">
            <template v-if="row.certStatus === 0">
              <el-button v-perm="PERM.FARMER_MATERIAL_VIEW" link type="primary" @click="openMaterials(row)">查看材料</el-button>
              <el-button v-perm="PERM.FARMER_AUDIT" link type="success" @click="approve(row)">通过</el-button>
              <el-button v-perm="PERM.FARMER_AUDIT" link type="danger" @click="openReject(row)">驳回</el-button>
            </template>
            <el-button v-perm="PERM.FARMER_SAVE" link type="warning" :loading="resetting" @click="resetEnroll(row)">重置入驻码</el-button>
            <el-button link type="primary" @click="router.push(`/farmer/detail/${row.id}`)">查看</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="pager-wrap">
        <span class="text-muted">共 {{ total }} 位农户</span>
        <el-pagination
          v-model:current-page="query.pageNum"
          background
          layout="prev, pager, next"
          :total="total"
          :page-size="query.pageSize"
          @current-change="load"
        />
      </div>
    </PanelCard>

    <!-- 代建商家（二期）：3 字段建档 → 入驻码交付 -->
    <el-dialog v-model="createVisible" title="新建商家账号" width="480px">
      <el-form label-width="90px">
        <el-form-item label="商家名称" required><el-input v-model="createForm.name" maxlength="20" placeholder="如：老王蜂蜜、张宝元小女儿" /></el-form-item>
        <el-form-item label="联系人" required><el-input v-model="createForm.contactName" maxlength="12" /></el-form-item>
        <el-form-item label="联系手机号" required><el-input v-model="createForm.phone" maxlength="11" /></el-form-item>
        <el-form-item label="所在地区"><el-input v-model="createForm.regionText" maxlength="30" placeholder="省·市·县，可留空" /></el-form-item>
        <el-form-item label="残疾类型">
          <el-select v-model="createForm.disabilityType" style="width: 100%">
            <el-option v-for="t in DISABILITY_TYPES" :key="t" :label="t" :value="t" />
          </el-select>
        </el-form-item>
        <el-form-item label="残疾等级">
          <el-select v-model="createForm.disabilityLevel" clearable style="width: 100%">
            <el-option v-for="(t, i) in DISABILITY_LEVELS" :key="t" :label="t" :value="i + 1" />
          </el-select>
        </el-form-item>
        <el-form-item label="店铺故事"><el-input v-model="createForm.story" type="textarea" :rows="2" maxlength="120" placeholder="可留空，商家认领后可自行完善" /></el-form-item>
      </el-form>
      <div v-if="enrollResult.show" class="enroll-result">
        <div>「{{ enrollResult.name }}」入驻码（发给商家，小程序农户中心输码认领）：</div>
        <div class="enroll-code">{{ enrollResult.code }}</div>
        <div v-if="enrollResult.account" class="enroll-account">
          商家后台工号 <b>{{ enrollResult.account }}</b>
          <template v-if="enrollResult.activateCode">，激活码 <b class="enroll-activate">{{ enrollResult.activateCode }}</b></template>
          —— 让商家在后台登录页「激活账号」里自设密码
        </div>
      </div>
      <template #footer>
        <el-button @click="createVisible = false">关闭</el-button>
        <el-button type="primary" :loading="creating" @click="submitCreate">创建并生成入驻码</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="rejectVisible" title="驳回农户认证" width="440px">
      <div class="reject-tip">
        驳回原因必填，并会同步至小程序端农户侧（短信通知农户）。
      </div>
      <el-input
        v-model="rejectReason"
        type="textarea"
        :rows="3"
        maxlength="200"
        show-word-limit
        placeholder="请填写驳回原因，如：身份证照片模糊，无法核验"
      />
      <template #footer>
        <el-button @click="rejectVisible = false">取消</el-button>
        <el-button type="danger" @click="submitReject">确认驳回</el-button>
      </template>
    </el-dialog>

    <!-- 认证材料查看（P0-6 配套，2026-11-05）：逐类拉取原图，敏感操作每次都落访问留痕 -->
    <el-dialog v-model="materialsVisible" :title="`认证材料 · ${materialsTarget?.name || ''}`" width="560px">
      <div v-loading="materialsLoading" class="mat-list">
        <div v-for="m in materialsRows" :key="m.type" class="mat-row">
          <div class="mat-head">
            <span class="mat-name">{{ m.typeText }}</span>
            <span class="mat-time">{{ m.timeText }}</span>
          </div>
          <img v-if="m.url" :src="m.url" class="mat-img" :alt="m.typeText" />
          <div v-else class="mat-legacy">{{ m.note || '无图片' }}</div>
        </div>
        <el-empty v-if="!materialsLoading && !materialsRows.length" description="没有可查看的材料" />
      </div>
      <div class="mat-note">查看行为将记入材料访问留痕（合规审计）</div>
      <template #footer>
        <el-button @click="materialsVisible = false">关闭</el-button>
      </template>
    </el-dialog>

    <MerchantAccountNotice
      v-model="openedVisible"
      :account="openedAccount"
      :subject-name="openedSubject"
    />
  </div>
</template>

<style scoped lang="scss">
.kpi-grid.three {
  grid-template-columns: repeat(3, 1fr);
}

.stat {
  background: var(--paper);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  padding: 14px 16px;
}

.stat .lb {
  font-size: 12px;
  color: var(--ink-2);
}

.stat .num {
  margin-top: 8px;
  font-size: 26px;
  font-weight: 700;

  small {
    font-size: 12px;
    font-weight: 400;
    color: var(--ink-3);
  }
}

.stat .ds {
  margin-top: 6px;
  font-size: 12px;
  color: var(--ink-3);
}

.farmer-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}

.farmer-cell .avatar {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--green-100);
  color: var(--green-700);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 30px;
}

.gname {
  font-weight: 500;
}

.pager-wrap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-top: 1px solid var(--line);
  flex-wrap: wrap;
  gap: 10px;
}

.reject-tip {
  margin-bottom: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--red-100);
  color: var(--red);
  font-size: 12px;
}

@media (max-width: 1180px) {
  .kpi-grid.three {
    grid-template-columns: 1fr;
  }
}
</style>

<style scoped>
.enroll-result {
  margin-top: 4px;
  padding: 12px 16px;
  background: #f0f9eb;
  border: 1px solid #e1f3d8;
  border-radius: 6px;
  font-size: 13px;
  color: #4f6b58;
}
.enroll-code {
  margin-top: 6px;
  font-size: 28px;
  font-weight: 700;
  letter-spacing: 6px;
  color: #2e7d32;
  font-family: Consolas, monospace;
}
.enroll-account {
  margin-top: 10px;
  line-height: 1.7;
}
.enroll-activate {
  font-family: Consolas, monospace;
  letter-spacing: 0.5px;
  user-select: all;
}
.mat-list { min-height: 160px; }
.mat-row { margin-bottom: 16px; }
.mat-head { display: flex; justify-content: space-between; margin-bottom: 8px; }
.mat-name { font-weight: 600; }
.mat-time { color: #909399; font-size: 12px; }
.mat-img { max-width: 100%; max-height: 320px; border-radius: 6px; border: 1px solid #ebeef5; display: block; }
.mat-legacy { padding: 24px; background: #f5f7fa; border-radius: 6px; color: #909399; font-size: 13px; }
.mat-note { margin-top: 8px; color: #909399; font-size: 12px; }
</style>
