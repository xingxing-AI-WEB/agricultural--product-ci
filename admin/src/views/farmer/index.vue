<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { farmerApi, type FarmerListItem, type FarmerSummary } from '@/api/farmer'
import { BIZ, CERT_STATUS, FARMER_MATERIAL_TYPES, PERM } from '@/config/constants'
import { formatAmountCompact } from '@/utils/money'
import { formatDateTime } from '@/utils/date'
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）
import { dedupeRegionText } from '@/utils/region'
import type { MerchantAccountView } from '@/api/types'
import PanelCard from '@/components/PanelCard.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import KpiCard from '@/components/KpiCard.vue'
import Pager from '@/components/Pager.vue'
import ExportButton from '@/components/ExportButton.vue'
import MerchantAccountNotice from '@/components/MerchantAccountNotice.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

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

/** 认证通过后自动开通的商家工号（激活码只显示这一次） */
const openedVisible = ref(false)
const openedAccount = ref<MerchantAccountView | null>(null)
const openedSubject = ref('')

const rejectVisible = ref(false)
/** 驳回提交中：防双击重复审核（QA 一般项） */
const rejectSaving = ref(false)
const rejectReason = ref('')
const rejectTarget = ref<FarmerListItem | null>(null)

function certMeta(status: number) {
  return CERT_STATUS[status] ?? { text: '未知', tone: 'n' as const }
}

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const [res, sum] = await Promise.all([farmerApi.list({ ...query }), farmerApi.summary()])
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
    summary.value = sum
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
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

/**
 * 解绑认领：把这家农户从当前微信账号上摘下来（clearOwner=1）。
 * 只动账号绑定，门店、商品、订单、收益全部保留 —— 换商家接手时也走这里。
 */
async function unbind(row: FarmerListItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确认解除「${row.name}」与当前微信账号的绑定？解绑后该账号在小程序里回到「未提交入驻」，门店、商品与订单不受影响。`,
      '解绑认领',
      { type: 'warning', confirmButtonText: '确认解绑' },
    )
  } catch {
    return
  }
  try {
    const res = await farmerApi.enrollReset({ farmerId: row.id, clearOwner: 1 })
    ElMessage.success(res.unbound ? '已解绑，新入驻码：' + res.enrollCode : '已重置入驻码：' + res.enrollCode)
    load()
  } catch {
    /* 接口层已提示错误 */
  }
}

/* ---------------- 认证材料查看（P0-6 配套） ---------------- */
const materialsVisible = ref(false)
const materialsLoading = ref(false)
const materialsTarget = ref<FarmerListItem | null>(null)
interface MaterialRow {
  type: string
  typeText: string
  url: string
  timeText: string
  note: string
  required: boolean
}
const materialsRows = ref<MaterialRow[]>([])

async function openMaterials(row: FarmerListItem): Promise<void> {
  materialsTarget.value = row
  materialsRows.value = []
  materialsVisible.value = true
  materialsLoading.value = true
  try {
    /*
     * 材料类型必须与 server/src/rules.js 的 key 完全一致，否则后端按类型精确报缺。
     * 列表接口现在会下发实际存在的类型：
     *   - undefined（老接口）→ 退回全部类型；
     *   - 空数组 → 没有材料，不发起请求；
     *   - 有值 → 只拉这些类型。
     * 逐类请求用 silent 模式：缺图/合规删除是预期状态，由行内占位提示，
     * 不再每个类型弹一次全局错误 toast。
     */
    const rawTypes = row.materialTypes
    const existingTypes = new Set(Array.isArray(rawTypes) ? rawTypes : [])
    const results = await Promise.all(
      FARMER_MATERIAL_TYPES.map(async (t) => {
        // 新接口只下发现有文件；缺的类型仍要进入完整清单，否则“缺几类”永远算不出来。
        if (Array.isArray(rawTypes) && !existingTypes.has(t.key)) {
          return {
            type: t.key,
            typeText: t.name,
            url: '',
            timeText: '',
            required: t.required,
            note: t.required
              ? '必填材料未上传或已按合规要求删除'
              : '选填材料未上传或已按合规要求删除',
          } as MaterialRow
        }
        try {
          const r = await farmerApi.material(row.id, t.key, true)
          return {
            type: t.key,
            typeText: t.name,
            url: r.url || '',
            timeText: '',
            required: t.required,
            note: (r as { legacy?: boolean; note?: string }).legacy
              ? '该材料提交于旧版（仅存档名称），无图片'
              : '',
          } as MaterialRow
        } catch {
          return {
            type: t.key,
            typeText: t.name,
            url: '',
            timeText: '',
            required: t.required,
            note: '未上传或已按合规要求删除',
          } as MaterialRow
        }
      })
    )
    materialsRows.value = results
  } finally {
    materialsLoading.value = false
  }
}

/* 材料查看结果的汇总：缺几类、能不能核验。缺证不是异常报错，是审核员必须知道的事实 */
const materialsStat = computed(() => {
  const missingRequired = materialsRows.value.filter((m) => m.required && !m.url).length
  const missingOptional = materialsRows.value.filter((m) => !m.required && !m.url).length
  return {
    total: materialsRows.value.length,
    missing: missingRequired + missingOptional,
    missingRequired,
    missingOptional,
    blocking: missingRequired > 0,
  }
})

const requiredMaterialKeys = FARMER_MATERIAL_TYPES
  .filter((t) => t.required)
  .map((t) => t.key)

function hasMissingRequired(row: FarmerListItem): boolean {
  if (!Array.isArray(row.materialTypes)) return false
  return requiredMaterialKeys.some((key) => !row.materialTypes?.includes(key))
}

/**
 * 材料缺失时的唯一出路：驳回并请农户重新提交。
 * 以前这里只有一条「未上传或已按合规要求删除」，运营看完还是不知道下一步该做什么。
 */
function rejectForMissing(): void {
  const row = materialsTarget.value
  if (!row) return
  materialsVisible.value = false
  rejectTarget.value = row
  rejectReason.value = '认证材料缺失或已按合规要求删除，无法核验身份，请重新提交清晰完整的证件照片'
  rejectVisible.value = true
}

async function submitReject(): Promise<void> {
  if (!rejectReason.value.trim()) {
    ElMessage.warning('驳回原因必填')
    return
  }
  if (!rejectTarget.value) return
  // QA 一般项：驳回按钮此前无 loading —— 双击会重复提交审核（服务端第二次会因状态已变而失败）
  if (rejectSaving.value) return
  rejectSaving.value = true
  try {
    await farmerApi.audit({ farmerId: rejectTarget.value.id, result: 2, reason: rejectReason.value.trim() })
    ElMessage.success('已驳回并短信通知农户')
    rejectVisible.value = false
    load()
  } catch {
    /* 请求层已 toast；这里不重复提示 */
  } finally {
    rejectSaving.value = false
  }
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <!-- 页面标题独立成行（对齐 A32 / 全局 .page-head） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">农户管理</div>
        <div class="ph-sub">入驻审核 · 认证材料核验 · 认领管理</div>
      </div>
    </div>

    <!-- 3 张统计卡（A32）：入驻 / 认证 / 增收 -->
    <div class="kpi-grid three">
      <KpiCard
        label="入驻农户总数"
        :value="summary?.total ?? 0"
        unit="户"
        icon="UserFilled"
        icon-bg="#2e6b4a"
        :delta-text="`覆盖 ${summary?.villageCount ?? 0} 个乡村`"
      />
      <KpiCard
        label="已认证农户"
        :value="summary?.certified ?? 0"
        unit="户"
        icon="Medal"
        icon-bg="#2e6b4a"
        :delta-text="`认证率 ${summary?.certRate ?? 0}%`"
      />
      <KpiCard
        class="kpi-money"
        label="累计带动增收（含待结算）"
        :value="formatAmountCompact(summary?.incomeTotalFen ?? 0)"
        icon="Money"
        icon-bg="#b45309"
        :delta-text="`户均增收 ${formatAmountCompact(summary?.avgIncomeFen ?? 0)}`"
      />
    </div>

    <!-- 工具栏（A32）：状态胶囊 + 关键词搜索 + 导出 -->
    <PanelCard class="filter-panel">
      <div class="toolbar ctrl-row">
        <FilterTabs
          :model-value="query.certStatus"
          :options="tabs"
          @update:model-value="(v) => { query.certStatus = String(v); search() }"
        />
        <div class="spacer" />
        <el-input
          v-model="query.keyword"
          placeholder="农户名 / 地区"
          clearable
          class="w-search"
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
    </PanelCard>

    <!-- 农户表格 -->
    <PanelCard body-class="no-pad">
      <el-table v-loading="loading" :data="list" empty-text="暂无农户" style="width: 100%">
        <el-table-column label="农户" min-width="200">
          <template #default="{ row }">
            <div class="farmer-cell">
              <span class="avatar"><el-icon><User /></el-icon></span>
              <div class="farmer-text">
                <div class="gname">{{ row.name }}</div>
                <div class="fid">ID {{ row.id }}</div>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="所在地区" min-width="180">
          <template #default="{ row }">{{ dedupeRegionText(row.region) }}</template>
        </el-table-column>
        <el-table-column label="残疾类型 / 等级" min-width="170">
          <template #default="{ row }">{{ row.disabilityText || row.disabilityType }}</template>
        </el-table-column>
        <el-table-column label="在售商品" min-width="110">
          <template #default="{ row }">{{ row.goodsCount }} 款</template>
        </el-table-column>
        <el-table-column label="累计增收（含待结算）" min-width="150">
          <template #default="{ row }">
            <span class="price">{{ formatAmountCompact(row.incomeFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="110">
          <template #default="{ row }">
            <StatusBadge :tone="certMeta(row.certStatus).tone" :text="certMeta(row.certStatus).text" />
            <!-- 待审核但必填材料不全：点进去才发现就晚了，这里先提示 -->
            <span
              v-if="row.certStatus === 0 && hasMissingRequired(row)"
              class="mat-warn"
            >材料缺失</span>
            <!--
              已认证却没有门店 = 数据不一致：C 端「我的」会显示
              「商家资料待确认 · 入驻资料已提交，店铺尚未开通」。运营必须先看到，
              再决定是补建门店（真实农户）还是解绑（测试/误绑残留）。
            -->
            <span
              v-if="row.certStatus === 1 && row.hasShop === false"
              class="mat-warn"
            >无门店</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="240" fixed="right">
          <template #default="{ row }">
            <template v-if="row.certStatus === 0">
              <el-button v-perm="PERM.FARMER_MATERIAL_VIEW" link type="primary" @click="openMaterials(row)">查看材料</el-button>
              <el-button v-perm="PERM.FARMER_AUDIT" link type="success" @click="approve(row)">通过</el-button>
              <el-button v-perm="PERM.FARMER_AUDIT" link type="danger" @click="openReject(row)">驳回</el-button>
            </template>
            <el-button link type="primary" @click="router.push(`/farmer/detail/${row.id}`)">查看</el-button>
            <!-- 解绑认领：让这个微信号回到「未提交入驻」，门店与商品不动 -->
            <el-button
              v-if="row.certStatus === 1 && Number(row.boundUserId || 0) > 0"
              v-perm="PERM.FARMER_SAVE"
              link
              type="warning"
              @click="unbind(row)"
            >解绑认领</el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="query.pageNum"
        :total="total"
        :page-size="query.pageSize"
        unit="位农户"
        @update:page-num="load"
      />
    </PanelCard>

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
        <el-button type="danger" :loading="rejectSaving" @click="submitReject">确认驳回</el-button>
      </template>
    </el-dialog>

    <!-- 认证材料查看（P0-6 配套，2026-11-05）：逐类拉取原图，敏感操作每次都落访问留痕 -->
    <el-dialog v-model="materialsVisible" :title="`认证材料 · ${materialsTarget?.name || ''}`" width="560px">
      <div v-loading="materialsLoading" class="mat-list">
        <!--
          缺材料不弹全局错误（每类弹一次会叠成 5 条一模一样的气泡，截图里就是这个问题）。
          改成这里一条汇总：缺几类、为什么缺、下一步怎么办。
        -->
        <el-alert
          v-if="!materialsLoading && materialsStat.blocking"
          class="mat-alert"
          type="warning"
          :closable="false"
          show-icon
          :title="`${materialsStat.missingRequired} 类必填材料无法查看`"
          description="未上传，或已在审核完成后按合规要求删除（证件原图保留不超过 24 小时）。缺证时无法核验身份，请驳回并请农户重新提交。"
        />
        <el-alert
          v-else-if="!materialsLoading && materialsStat.missingOptional"
          class="mat-alert"
          type="info"
          :closable="false"
          show-icon
          :title="`${materialsStat.missingOptional} 类选填材料未上传`"
          description="选填材料不作为身份核验的阻塞项。"
        />
        <div v-for="m in materialsRows" :key="m.type" class="mat-row">
          <div class="mat-head">
            <span class="mat-name">{{ m.typeText }}</span>
            <span class="mat-meta">
              <span class="mat-tag" :class="{ ok: !!m.url }">{{ m.url ? '可查看' : '无法查看' }}</span>
              <!-- 逐件上传时间接口暂缺（material 接口无 uploadedAt，见交付报告）：行内时间回退到本次申请提交时间 -->
              <span class="mat-time">
                {{ m.timeText || (materialsTarget?.submitTime ? '申请提交 ' + formatDateTime(materialsTarget.submitTime) : '') }}
              </span>
            </span>
          </div>
          <el-image
            v-if="m.url"
            class="mat-img"
            :src="m.url"
            :alt="m.typeText"
            :preview-src-list="[m.url]"
            :initial-index="0"
            preview-teleported
            fit="contain"
            hide-on-click-modal
          >
            <template #error>
              <div class="mat-miss">
                <el-icon><WarningFilled /></el-icon>
                <span>原图已不可访问（文件可能已按合规要求清理）</span>
              </div>
            </template>
          </el-image>
          <div v-else class="mat-miss">
            <el-icon><WarningFilled /></el-icon>
            <span>{{ m.note || '未上传或已按合规要求删除' }}</span>
          </div>
        </div>
      </div>
      <div class="mat-note">查看行为将记入材料访问留痕（合规审计）· 点图片可放大核对证件号</div>
      <template #footer>
        <el-button
          v-if="materialsStat.blocking && materialsTarget"
          v-perm="PERM.FARMER_AUDIT"
          type="danger"
          plain
          @click="rejectForMissing"
        >
          驳回并请其重新提交
        </el-button>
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

/* 金额类 KPI 数值走 amber（KpiCard 数值默认墨色，这里按设计稿 2.4 金额用 amber） */
.kpi-money {
  :deep(.num) {
    color: var(--amber-600);
  }
}

.farmer-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}

.farmer-text {
  min-width: 0;
}

/* 农户 ID：表内定位用，弱化为 12px 次级灰 */
.fid {
  margin-top: 2px;
  font-size: 12px;
  color: var(--ink-3);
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

/* 待审核但无材料：一行小字提醒，避免点开弹层才发现没法核验 */
.mat-warn {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  color: var(--amber-500);
}

/* ---------------- 工具栏（对齐 goods/index.vue 的 filter-panel 形态） ---------------- */
.filter-panel {
  :deep(.panel-bd) {
    padding: 12px 16px;
  }
}

.ctrl-row {
  gap: 10px;
}

.w-search {
  width: 200px;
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
/* 材料弹层：body 自己滚，避免 7 类长图把弹层撑出视口（关闭按钮跑到底下就点不到了） */
.mat-list { min-height: 160px; max-height: 58vh; overflow-y: auto; padding-right: 4px; }
.mat-alert { margin-bottom: 12px; }
.mat-row { margin-bottom: 16px; }
.mat-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.mat-name { font-weight: 600; }
.mat-meta { display: inline-flex; align-items: center; gap: 8px; }
.mat-time { color: #909399; font-size: 12px; }
.mat-tag {
  flex: 0 0 auto;
  padding: 1px 6px;
  border-radius: 4px;
  background: #fdf6ec;
  color: #b88230;
  font-size: 12px;
}
.mat-tag.ok { background: var(--green-100); color: var(--green-700); }
/* 证件图 / 资质图统一限高 + 可点开放大：审核要看证件号，缩略图看不清 */
.mat-img {
  display: block;
  width: 100%;
  height: 220px;
  border-radius: 6px;
  border: 1px solid #ebeef5;
  background: #fafafa;
  cursor: zoom-in;
}
.mat-miss {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 96px;
  padding: 20px;
  background: #f7f8fa;
  border: 1px dashed #dcdfe6;
  border-radius: 6px;
  color: #909399;
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
}
.mat-miss .el-icon { font-size: 20px; color: #e6a23c; }
/* 图片加载失败时，占位块已经在外层限高框里，去掉重复的边框与底色 */
.mat-img .mat-miss { min-height: 0; padding: 0; border: 0; background: transparent; }
.mat-note { margin-top: 8px; color: #909399; font-size: 12px; }
</style>
