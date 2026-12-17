<script setup lang="ts">
/**
 * 助残项目（A39 · 对齐第二套设计稿）
 *
 * 只保留公益项目，不再承载 Banner 与专区内容后台。
 * 业务红线（不可破坏）：
 *  - save 按 auditStatus 提示「即时生效 / 待审核生效」；状态 1 启用 / 0 停用 / 2 已完成；
 *  - 审核（approve/reject，驳回原因必填 + 审计留痕）与额度三方勾稽逻辑保留；
 *  - 推荐项目固定排第一；目标金额元转分；createLoadGuard + runLoad 保留；
 *  - 金额走 .price / formatAmountCompact，爱心值整数个不转元。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import {
  charityApi,
  type CharityProjectItem,
  type CharityProjectSummary,
  type CharityReconciliation,
} from '@/api/charity'
import { PERM } from '@/config/constants'
import { farmerApi } from '@/api/farmer'
import { formatAmountCompact, fen2yuan } from '@/utils/money'
import { createLoadGuard } from '@/utils/seq'
import KpiCard from '@/components/KpiCard.vue'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import ImageUploader from '@/components/ImageUploader.vue'
import Pager from '@/components/Pager.vue'
import { runLoad } from '@/utils/pageLoad'

const loading = ref(false)
const projects = ref<CharityProjectItem[]>([])
const visible = ref(false)
const saving = ref(false)
const reconciling = ref(false)
const reconciliation = ref<CharityReconciliation | null>(null)

const form = reactive({
  projectId: 0,
  title: '',
  subTitle: '',
  cover: '',
  intro: '',
  goalYuan: 0,
  outcomesText: '',
  updatesText: '',
  status: 1,
  recommended: false,
  sort: 0,
  startTime: '',
  endTime: '',
  /**
   * L4 受益农户：这笔钱帮到哪些农户。
   * 除了对捐赠人透明，它还是**自捐拦截**的判定输入 ——
   * 店主若把自己登记进受益方，捐该项目就等于捐给自己店里，服务端会 40312 拦下。
   */
  beneficiaryFarmerIds: [] as number[],
})

/** 受益农户候选（已认证农户；懒加载一次，避免每次开弹窗都拉列表） */
const farmerOptions = ref<{ farmerId: number; name: string }[]>([])
const farmerOptionsLoaded = ref(false)

async function ensureFarmerOptions(): Promise<void> {
  if (farmerOptionsLoaded.value) return
  try {
    const res = await farmerApi.list({ pageNum: 1, pageSize: 100 })
    // 运营端农户列表的字段名是 id（= farmerId），别照搬后端的 farmerId 命名
    farmerOptions.value = (res.list || [])
      .map((f) => ({ farmerId: Number(f.id), name: String(f.name || ('农户 ' + f.id)) }))
      .filter((f) => f.farmerId > 0)
    farmerOptionsLoaded.value = true
  } catch {
    // 拉不到候选不阻断保存：运营仍可保存其它字段，受益农户留空（页面显示「整理中」）
    farmerOptions.value = []
  }
}

/**
 * 头部 KPI 走后端全量汇总（/admin/charity/projects/summary），与分页无关。
 * 列表服务端分页：MAX_PAGE_SIZE=50，固定 pageSize:200 会被静默截断，已改 20。
 */
const PAGE_SIZE = 20
const pageNum = ref(1)
const total = ref(0)
const summary = ref<CharityProjectSummary>({ total: 0, activeCount: 0, raisedFen: 0, supporters: 0 })
const activeCount = computed(() => summary.value.activeCount)
const raisedFen = computed(() => summary.value.raisedFen)
const supporterCount = computed(() => summary.value.supporters)

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const [res, sum] = await Promise.all([
      charityApi.projects({ pageNum: pageNum.value, pageSize: PAGE_SIZE }),
      charityApi.projectSummary(),
    ])
    if (!loadGuard.isLatest(my)) return
    projects.value = res.list
    total.value = res.total
    summary.value = sum
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function openProject(row?: CharityProjectItem): void {
  void ensureFarmerOptions()
  form.projectId = row?.projectId ?? 0
  form.title = row?.title ?? ''
  form.subTitle = row?.subTitle ?? ''
  form.cover = row?.cover ?? ''
  form.intro = row?.intro ?? ''
  form.goalYuan = Number(row?.goalFen ?? 0) / 100
  form.outcomesText = (row?.outcomes ?? [])
    .map((item) => `${item.time} | ${item.text} | ${(item.costFen / 100).toFixed(2)}`)
    .join('\n')
  form.updatesText = (row?.updates ?? [])
    .map((item) => `${item.date} | ${item.title} | ${item.text}`)
    .join('\n')
  form.status = row?.status ?? 1
  form.recommended = row?.recommended ?? false
  form.sort = row?.sort ?? 0
  form.startTime = row?.startTime ?? ''
  form.endTime = row?.endTime ?? ''
  // L4：受益农户回填（服务端下发 id 串 + beneficiaries 视图，这里只取 id）
  form.beneficiaryFarmerIds = String(row?.beneficiaryFarmerIds || '')
    .split(',')
    .map((x) => Number(x))
    .filter((x) => x > 0)
  visible.value = true
}

function parseLines(kind: 'outcome' | 'update'): Array<Record<string, unknown>> {
  const text = kind === 'outcome' ? form.outcomesText : form.updatesText
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const [first = '', second = '', ...rest] = line.split('|').map((part) => part.trim())
      if (kind === 'outcome') {
        return {
          id: index + 1,
          time: first,
          text: second,
          costFen: Math.round(Number(rest.join('|') || 0) * 100),
        }
      }
      return { date: first, title: second, text: rest.join('|').trim() }
    })
}

async function saveProject(): Promise<void> {
  if (!form.title.trim()) {
    ElMessage.warning('请填写项目标题')
    return
  }
  if (form.startTime && form.endTime && form.startTime > form.endTime) {
    ElMessage.warning('项目结束时间必须晚于开始时间')
    return
  }
  const isCreate = !form.projectId
  saving.value = true
  try {
    const res = await charityApi.projectCreateSave({
      ...(form.projectId ? { projectId: form.projectId } : {}),
      title: form.title.trim(),
      subTitle: form.subTitle.trim(),
      cover: form.cover,
      intro: form.intro.trim(),
      goalFen: Math.round(Number(form.goalYuan || 0) * 100),
      outcomes: parseLines('outcome'),
      updates: parseLines('update'),
      status: form.status,
      recommended: form.recommended,
      sort: form.sort,
      startTime: form.startTime,
      endTime: form.endTime,
      // L4：受益农户数组，服务端归一成逗号串落库
      beneficiaryFarmerIds: form.beneficiaryFarmerIds,
    })
    ElMessage.success(
      res.auditStatus === 1
        ? '项目已保存，小程序助残专区即时生效'
        : '项目已保存，待审核通过后在小程序助残专区生效',
    )
    visible.value = false
    if (isCreate) pageNum.value = 1
    await load()
  } finally {
    saving.value = false
  }
}

/* ---------------- 项目审核（P1 T3.4，保留） ---------------- */

const auditVisible = ref(false)
const auditSaving = ref(false)
const auditForm = reactive({
  projectId: 0,
  title: '',
  action: 'approve' as 'approve' | 'reject',
  note: '',
})

function openAudit(row: CharityProjectItem): void {
  auditForm.projectId = row.projectId
  auditForm.title = row.title
  auditForm.action = 'approve'
  auditForm.note = row.auditNote
  auditVisible.value = true
}

async function submitAudit(): Promise<void> {
  const action = auditForm.action
  if (action === 'reject' && !auditForm.note.trim()) {
    ElMessage.warning('驳回必须填写原因')
    return
  }
  auditSaving.value = true
  try {
    await charityApi.projectAudit({
      projectId: auditForm.projectId,
      action,
      note: auditForm.note.trim(),
    })
    ElMessage.success(action === 'approve' ? '项目已通过审核，小程序助残专区可见' : '项目已驳回，小程序助残专区不可见')
    auditVisible.value = false
    await load()
  } finally {
    auditSaving.value = false
  }
}

/* ---------------- 额度三方勾稽（P1 T3.3，保留） ---------------- */

async function loadReconciliation(): Promise<void> {
  reconciling.value = true
  try {
    reconciliation.value = await charityApi.projectsReconciliation()
  } finally {
    reconciling.value = false
  }
}

async function recommendProject(row: CharityProjectItem): Promise<void> {
  await charityApi.projectRecommend(row.projectId)
  ElMessage.success('已设为推荐项目')
  pageNum.value = 1
  await load()
}

async function toggleProjectStatus(row: CharityProjectItem): Promise<void> {
  const status = Number(row.status) === 1 ? 0 : 1
  await charityApi.projectStatus(row.projectId, status)
  ElMessage.success(status === 1 ? '项目已启用' : '项目已停用')
  await load()
}

function auditText(row: CharityProjectItem): string {
  if (row.auditStatus === 0) return '待审核'
  if (row.auditStatus === 2) return '已驳回'
  return ''
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">公益项目</div>
        <div class="ph-sub">管理小程序助残专区的公益项目、目标、推荐位、成果和动态</div>
      </div>
    </div>

    <!-- 3 张 KPI（A39）：进行中项目 / 累计筹款 / 累计支持人次 -->
    <div class="kpi-grid kpi3">
      <KpiCard label="进行中项目" :value="activeCount" unit="个" icon="TrendCharts" icon-bg="#2E6B4A" />
      <div class="kpi-money">
        <KpiCard label="累计筹款" :value="`¥${fen2yuan(raisedFen)}`" icon="Money" icon-bg="#B45309" />
      </div>
      <KpiCard label="累计支持人次" :value="supporterCount" unit="人次" icon="Star" icon-bg="#2E6B4A" />
    </div>

    <PanelCard body-class="no-pad">
      <!-- 面板头部行：标题 + 新建项目（PanelCard 无 title，标题独立成行） -->
      <div class="panel-extra-row">
        <span class="panel-title">助残项目</span>
        <span class="panel-sub">共 {{ total }} 个项目 · 推荐项目固定排第一</span>
        <span class="spacer" />
        <el-button v-perm="PERM.CHARITY_CONTENT_SAVE" type="primary" size="small" @click="openProject()">
          <el-icon class="btn-ic"><Plus /></el-icon>新建项目
        </el-button>
      </div>

      <el-table v-loading="loading" :data="projects" empty-text="暂无助残项目" class="project-table">
        <el-table-column label="项目" min-width="260">
          <template #default="{ row }">
            <div class="project-title">
              <span>{{ row.title }}</span>
              <StatusBadge v-if="row.recommended" tone="g" text="推荐" />
            </div>
            <div class="project-sub">{{ row.subTitle || row.intro || '暂无项目说明' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="筹款进度" min-width="220">
          <template #default="{ row }">
            <div class="progress-line">
              <span class="price"><i class="cny">¥</i>{{ fen2yuan(row.raisedFen) }}</span>
              <span class="text-muted"> / {{ formatAmountCompact(row.goalFen) }}</span>
            </div>
            <el-progress :percentage="Math.min(100, Number(row.progress || 0))" :stroke-width="7" :show-text="false" />
          </template>
        </el-table-column>
        <el-table-column label="支持人数" width="100" prop="supporters" />
        <el-table-column label="状态" width="110">
          <template #default="{ row }">
            <StatusBadge
              :tone="row.status === 1 ? 'g' : row.status === 2 ? 'b' : 'n'"
              :text="row.status === 1 ? '启用' : row.status === 2 ? '已完成' : '停用'"
            />
            <div v-if="auditText(row)" class="audit-note">{{ auditText(row) }}</div>
          </template>
        </el-table-column>
        <el-table-column label="排序" width="70" prop="sort" />
        <el-table-column label="项目周期" min-width="180">
          <template #default="{ row }">
            <span v-if="row.startTime || row.endTime">{{ row.startTime || '未设置' }} 至 {{ row.endTime || '长期' }}</span>
            <span v-else class="text-muted">长期有效</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="300" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.CHARITY_CONTENT_SAVE" link type="primary" @click="openProject(row)">编辑</el-button>
            <el-button v-perm="PERM.CHARITY_CONTENT_SAVE" link @click="recommendProject(row)">设推荐</el-button>
            <el-button
              v-perm="PERM.CHARITY_CONTENT_SAVE" link
              :type="row.status === 1 ? 'warning' : 'success'"
              @click="toggleProjectStatus(row)"
            >{{ row.status === 1 ? '停用' : '启用' }}</el-button>
            <el-button
              v-if="row.auditStatus !== 1" v-perm="PERM.CHARITY_PROJECT_AUDIT"
              link type="primary" @click="openAudit(row)"
            >审核</el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager v-model:page-num="pageNum" :total="total" :page-size="PAGE_SIZE" unit="个项目" @update:page-num="load" />
    </PanelCard>

    <!-- 审计留痕：额度三方勾稽（只读，保留既有入口） -->
    <PanelCard title="额度三方勾稽" subtitle="捐赠台账拆分恒等式 + 公益池台账对照">
      <template #extra>
        <el-button size="small" :loading="reconciling" @click="loadReconciliation">刷新勾稽</el-button>
      </template>
      <div v-if="reconciliation" class="recon">
        <div class="recon-line">
          捐赠 {{ reconciliation.summary.donationCount }} 笔 · 折算 <span class="price"><i class="cny">¥</i>{{ fen2yuan(reconciliation.summary.amountFen) }}</span>
          = 平台 <span class="price"><i class="cny">¥</i>{{ fen2yuan(reconciliation.summary.platformFen) }}</span>
          + 商家 <span class="price"><i class="cny">¥</i>{{ fen2yuan(reconciliation.summary.merchantFen) }}</span>
          · 爱心值合计 {{ reconciliation.summary.loveTotal }} 个（整数个，不折算金额）
        </div>
        <div :class="['recon-status', reconciliation.summary.balanced ? 'ok' : 'bad']">
          {{ reconciliation.summary.balanced ? '账目平衡' : `存在差额：¥${fen2yuan(Math.abs(reconciliation.summary.diffFen))}` }}
        </div>
        <div class="recon-line text-muted">
          公益池台账：入账 {{ reconciliation.poolLedger.count }} 笔 / 收入 <span class="price"><i class="cny">¥</i>{{ fen2yuan(reconciliation.poolLedger.inFen) }}</span>
          / 支出 <span class="price"><i class="cny">¥</i>{{ fen2yuan(reconciliation.poolLedger.outFen) }}</span>
          · 最近 {{ reconciliation.poolLedger.lastTime || '—' }}
        </div>
      </div>
      <div v-else class="text-muted">点「刷新勾稽」查看金额恒等式与公益池台账对照；日志仅 INSERT，不可修改或删除。</div>
    </PanelCard>

    <!-- 新建 / 编辑项目弹窗 -->
    <el-dialog
      v-model="visible"
      :title="form.projectId ? '编辑助残项目' : '新建助残项目'"
      width="760px"
      :close-on-click-modal="false"
    >
      <el-form label-width="110px">
        <el-form-item label="项目标题" required>
          <el-input v-model="form.title" maxlength="128" />
        </el-form-item>
        <el-form-item label="项目副标题">
          <el-input v-model="form.subTitle" maxlength="255" />
        </el-form-item>
        <el-form-item label="项目封面">
          <ImageUploader v-model="form.cover" :width="180" :height="110" hint="建议横图，显示在小程序项目详情页" />
        </el-form-item>
        <el-form-item label="项目说明">
          <el-input v-model="form.intro" type="textarea" :rows="4" maxlength="1000" show-word-limit />
        </el-form-item>
        <el-form-item label="目标金额">
          <el-input-number v-model="form.goalYuan" :min="0" :precision="2" :step="100" />
          <span class="unit">元</span>
        </el-form-item>
        <el-form-item label="帮扶成果">
          <el-input
            v-model="form.outcomesText" type="textarea" :rows="5"
            placeholder="每行一条：日期 | 帮扶内容 | 金额元&#10;2026-11-01 | 为农户更换滴灌软管 | 90"
          />
          <div class="form-tip">格式：日期 | 内容 | 金额（元）</div>
        </el-form-item>
        <el-form-item label="项目动态">
          <el-input
            v-model="form.updatesText" type="textarea" :rows="5"
            placeholder="每行一条：日期 | 标题 | 说明&#10;2026-11-01 | 滴灌改造完成 | 已安装并投入使用"
          />
          <div class="form-tip">格式：日期 | 标题 | 说明</div>
        </el-form-item>
        <el-form-item label="受益农户">
          <el-select
            v-model="form.beneficiaryFarmerIds"
            multiple
            filterable
            clearable
            collapse-tags
            collapse-tags-tooltip
            placeholder="这笔钱帮到哪些农户（可多选）"
            style="width: 100%"
          >
            <el-option
              v-for="f in farmerOptions"
              :key="f.farmerId"
              :label="f.name"
              :value="f.farmerId"
            />
          </el-select>
          <div class="form-tip">
            在小程序项目页公示受益名单。改动受益农户会触发重新审核（C 端过审后才可见）。
          </div>
        </el-form-item>
        <el-form-item label="项目状态">
          <el-select v-model="form.status" style="width: 180px">
            <el-option :value="1" label="启用" />
            <el-option :value="0" label="停用" />
            <el-option :value="2" label="已完成" />
          </el-select>
        </el-form-item>
        <el-form-item label="推荐项目">
          <el-switch v-model="form.recommended" />
          <span class="form-tip inline">用户点“捐项目”时优先进入推荐项目，固定排第一</span>
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="form.sort" :min="0" />
        </el-form-item>
        <el-form-item label="开始时间">
          <el-date-picker v-model="form.startTime" type="datetime" value-format="YYYY-MM-DD HH:mm:ss" />
        </el-form-item>
        <el-form-item label="结束时间">
          <el-date-picker v-model="form.endTime" type="datetime" value-format="YYYY-MM-DD HH:mm:ss" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveProject">保存并发布</el-button>
      </template>
    </el-dialog>

    <!-- 审核弹窗（驳回原因必填 + 审计留痕） -->
    <el-dialog v-model="auditVisible" title="项目审核" width="520px">
      <div class="flow-brief">项目：<b>{{ auditForm.title }}</b></div>
      <el-form label-width="100px">
        <el-form-item label="审核结论">
          <el-radio-group v-model="auditForm.action">
            <el-radio-button value="approve">通过</el-radio-button>
            <el-radio-button value="reject">驳回</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="审核意见">
          <el-input
            v-model="auditForm.note" type="textarea" :rows="3" maxlength="200" show-word-limit
            :placeholder="auditForm.action === 'reject' ? '驳回必须填写原因（写入审计留痕）' : '通过备注（选填）'"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="auditVisible = false">取消</el-button>
        <el-button type="primary" :loading="auditSaving" @click="submitAudit">确认</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.kpi3 { grid-template-columns: repeat(3, 1fr); }
.kpi-money :deep(.num) { color: var(--amber-600); }
.btn-ic { margin-right: 4px; }
.panel-extra-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);
}
.panel-title { font-size: var(--fs-md); font-weight: var(--fw-bold); color: var(--ink); }
.panel-sub { font-size: var(--fs-xs); color: var(--ink-3); }
.spacer { flex: 1; }
.project-table :deep(th.el-table__cell) { background: var(--bg) !important; }
.project-title { display: flex; align-items: center; gap: 8px; font-weight: var(--fw-bold); font-size: var(--fs-sm); }
.project-sub { margin-top: 4px; max-width: 520px; font-size: var(--fs-xs); color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.progress-line { margin-bottom: 5px; font-size: var(--fs-xs); }
.audit-note { margin-top: 4px; font-size: var(--fs-xs); color: var(--amber-700); }
.unit, .form-tip.inline { margin-left: 8px; }
.form-tip { margin-top: 4px; font-size: var(--fs-xs); color: var(--ink-3); }
.recon { display: flex; flex-direction: column; gap: 6px; font-size: var(--fs-sm); }
.recon-line { line-height: 1.7; }
.recon-status { font-size: var(--fs-sm); font-weight: var(--fw-bold); &.ok { color: var(--green-700); } &.bad { color: var(--red); } }
.flow-brief { margin-bottom: 14px; font-size: var(--fs-sm); }
</style>
