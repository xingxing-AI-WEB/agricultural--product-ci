<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { farmerApi, type FarmerListItem, type FarmerSummary } from '@/api/farmer'
import { BIZ, CERT_STATUS, PERM } from '@/config/constants'
import { formatWan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import ExportButton from '@/components/ExportButton.vue'

const router = useRouter()

const tabs = [
  { key: 'all', name: '全部' },
  { key: '1', name: '已认证' },
  { key: '0', name: '待审核' },
  { key: '2', name: '已驳回' },
]

const query = reactive({ certStatus: 'all', keyword: '', pageNum: 1, pageSize: BIZ.PAGE_SIZE })
const list = ref<FarmerListItem[]>([])
const total = ref(0)
const loading = ref(false)
const summary = ref<FarmerSummary | null>(null)

/* ---- 代建商家（二期） ---- */
const createVisible = ref(false)
const creating = ref(false)
const createForm = reactive({ name: '', contactName: '', phone: '', regionText: '', disabilityType: '肢体', story: '' })
const enrollResult = reactive({ show: false, name: '', code: '' })

function openCreate() {
  Object.assign(createForm, { name: '', contactName: '', phone: '', regionText: '', disabilityType: '肢体', story: '' })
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
      disabilityType: createForm.disabilityType, story: createForm.story.trim(),
    })
    enrollResult.show = true
    enrollResult.name = res.name
    enrollResult.code = res.enrollCode
    ElMessage.success('商家已创建')
    await load()
  } finally { creating.value = false }
}

async function resetEnroll(row: FarmerListItem) {
  const clearOwner = Number(row.userId || 0) ? 1 : 0
  const res = await farmerApi.enrollReset({ farmerId: row.id, clearOwner })
  enrollResult.show = true
  enrollResult.name = row.name
  enrollResult.code = res.enrollCode
  ElMessage.success(res.unbound ? '已重置并解绑原认领人' : '入驻码已重置')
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
      `确认通过「${row.name}」的农户认证？通过后将短信通知农户，且认证材料将在 24 小时内删除或匿名化。`,
      '认证审核',
      { type: 'warning', confirmButtonText: '确认通过' },
    )
  } catch {
    return
  }
  try {
    await farmerApi.audit({ farmerId: row.id, result: 1, reason: '' })
    ElMessage.success('已通过认证并短信通知农户')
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
        <el-button type="primary" @click="openCreate">新建商家</el-button>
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
        <el-table-column label="帮扶类型" min-width="170">
          <template #default="{ row }">{{ row.disabilityType }} · {{ row.manageType }}</template>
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
        <el-table-column label="操作" min-width="180" fixed="right">
          <template #default="{ row }">
            <template v-if="row.certStatus === 0">
              <el-button v-perm="PERM.FARMER_AUDIT" link type="success" @click="approve(row)">通过</el-button>
              <el-button v-perm="PERM.FARMER_AUDIT" link type="danger" @click="openReject(row)">驳回</el-button>
            </template>
            <el-button link type="warning" @click="resetEnroll(row)">重置入驻码</el-button>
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
        <el-form-item label="商家名称" required><el-input v-model="createForm.name" maxlength="20" placeholder="如：云上绣坊" /></el-form-item>
        <el-form-item label="联系人" required><el-input v-model="createForm.contactName" maxlength="12" /></el-form-item>
        <el-form-item label="联系手机号" required><el-input v-model="createForm.phone" maxlength="11" /></el-form-item>
        <el-form-item label="所在地区"><el-input v-model="createForm.regionText" maxlength="30" placeholder="省·市·县，可留空" /></el-form-item>
        <el-form-item label="残疾类型">
          <el-select v-model="createForm.disabilityType" style="width: 100%">
            <el-option v-for="t in ['视力','听力','言语','肢体','智力','精神','多重']" :key="t" :label="t" :value="t" />
          </el-select>
        </el-form-item>
        <el-form-item label="店铺故事"><el-input v-model="createForm.story" type="textarea" :rows="2" maxlength="120" placeholder="可留空，商家认领后可自行完善" /></el-form-item>
      </el-form>
      <div v-if="enrollResult.show" class="enroll-result">
        <div>「{{ enrollResult.name }}」入驻码（发给商家，小程序农户中心输码认领）：</div>
        <div class="enroll-code">{{ enrollResult.code }}</div>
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
</style>
