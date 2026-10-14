<script setup lang="ts">
/**
 * v0.4 D5/D7 · 代理管理（区域代理人）
 *
 * 与后端 server/src/routes/admin/agent.js 一一对应：
 *   - 列表（status / region / keyword 筛选）
 *   - 详情抽屉（含名下商家 + 返点汇总）
 *   - 新建 / 编辑（含返点率校验 ≤ 5%）
 *   - 准入审核（通过 / 驳回，驳回必填原因）
 *   - 停用 / 恢复 / 解约（解约为终态，需填原因）
 *
 * 业务规则：
 *   - 代理返点率 ≤ 5%（500bp），合计费率（平台 + 分销 + 代理）≤ 10%
 *   - 解约（status=3）是终态：不可恢复，名下商家归属由运营端处理
 *   - 停用（status=2）：停止新增归属，已计提返点保留
 *   - referralCode 全局唯一，新建时服务端自动生成
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { agentApi, type AgentListItem, type AgentDetail, type AgentSavePayload } from '@/api/agent'
import {
  PERM,
  AGENT_STATUS,
  AGENT_LEVEL_OPTIONS,
} from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'

/* ---------------- 列表 ---------------- */
const loading = ref(false)
const list = ref<AgentListItem[]>([])
const summary = ref<{ total: number; normal: number; pending: number; disabled: number; terminated: number } | null>(null)

const statusFilter = ref('all')
const levelFilter = ref('all')
const regionInput = ref('')
const keywordInput = ref('')

const statusTabs = [
  { key: 'all', name: '全部' },
  { key: '0', name: '待审核' },
  { key: '1', name: '正常' },
  { key: '2', name: '停用' },
  { key: '3', name: '已解约' },
]

const levelTabs = [
  { key: 'all', name: '全部粒度' },
  ...AGENT_LEVEL_OPTIONS.map((t) => ({ key: t.key, name: t.name })),
]

function statusMeta(status: number) {
  return AGENT_STATUS[status] ?? { text: '未知', tone: 'n' as const }
}

async function loadList(): Promise<void> {
  loading.value = true
  try {
    const res = await agentApi.list({
      status: statusFilter.value === 'all' ? '' : statusFilter.value,
      agentLevel: levelFilter.value === 'all' ? '' : levelFilter.value,
      region: regionInput.value.trim(),
      keyword: keywordInput.value.trim(),
      pageNum: 1,
      pageSize: 50,
    })
    list.value = res.list
    summary.value = res.summary
  } finally {
    loading.value = false
  }
}

function resetFilters(): void {
  statusFilter.value = 'all'
  levelFilter.value = 'all'
  regionInput.value = ''
  keywordInput.value = ''
  loadList()
}

/** 顶部 KPI 点击：切到对应筛选 */
function quickFilter(status: string): void {
  statusFilter.value = status
  loadList()
}

onMounted(loadList)

/* ---------------- 详情抽屉 ---------------- */
const detailVisible = ref(false)
const detailLoading = ref(false)
const detail = ref<AgentDetail | null>(null)

async function openDetail(row: AgentListItem): Promise<void> {
  detailVisible.value = true
  detailLoading.value = true
  try {
    detail.value = await agentApi.detail(row.agentId)
  } finally {
    detailLoading.value = false
  }
}

const detailRow = computed<AgentListItem | null>(() => {
  if (!detail.value) return null
  const d = detail.value
  return {
    agentId: d.agentId,
    name: d.name,
    contact: d.contact,
    phone: d.phone,
    agentLevel: d.agentLevel,
    agentLevelText: d.agentLevelText,
    regionCode: d.regionCode,
    regionName: d.regionName,
    commissionRate: d.commissionRate,
    entryBonusFen: d.entryBonusFen,
    fulfillBonusFen: d.fulfillBonusFen,
    depositFen: d.depositFen,
    referralCode: d.referralCode,
    settleCycle: d.settleCycle,
    status: d.status,
    statusText: d.statusText,
    createTime: d.createTime,
    shopCount: d.shopCount,
    commissionTotalFen: d.commissionTotalFen,
  }
})

/* ---------------- 编辑 / 新建弹窗 ---------------- */
const editorVisible = ref(false)
const editorSaving = ref(false)
const editorMode = ref<'create' | 'edit'>('create')
const editor = reactive<AgentSavePayload>({
  agentId: 0,
  name: '',
  contact: '',
  phone: '',
  agentLevel: 3,
  regionCode: '',
  regionName: '',
  commissionRate: 0.02,
  entryBonusFen: 20000,
  fulfillBonusFen: 50,
  depositFen: 1000000,
  userId: 0,
  parentAgentId: 0,
  settleCycle: 'T+1',
})

function openCreateEditor(): void {
  editorMode.value = 'create'
  Object.assign(editor, {
    agentId: 0,
    name: '',
    contact: '',
    phone: '',
    agentLevel: 3,
    regionCode: '',
    regionName: '',
    commissionRate: 0.02,
    entryBonusFen: 20000,
    fulfillBonusFen: 50,
    depositFen: 1000000,
    userId: 0,
    parentAgentId: 0,
    settleCycle: 'T+1',
  })
  editorVisible.value = true
}

function openEditEditor(row: AgentListItem): void {
  editorMode.value = 'edit'
  Object.assign(editor, {
    agentId: row.agentId,
    name: row.name,
    contact: row.contact,
    phone: row.phone,
    agentLevel: row.agentLevel,
    regionCode: row.regionCode,
    regionName: row.regionName,
    commissionRate: row.commissionRate,
    entryBonusFen: row.entryBonusFen,
    fulfillBonusFen: row.fulfillBonusFen,
    depositFen: row.depositFen,
    userId: 0,
    parentAgentId: 0,
    settleCycle: row.settleCycle,
  })
  editorVisible.value = true
}

async function onEditorSave(): Promise<void> {
  if (!editor.name.trim()) {
    ElMessage.warning('代理名称必填')
    return
  }
  if (!editor.regionName.trim()) {
    ElMessage.warning('区域名称必填')
    return
  }
  if (editor.commissionRate < 0 || editor.commissionRate > 0.05) {
    ElMessage.warning('代理返点率范围 0 ~ 5%')
    return
  }
  editorSaving.value = true
  try {
    await agentApi.save({ ...editor })
    ElMessage.success(editorMode.value === 'create' ? '已创建，待审核后正常运营' : '已保存')
    editorVisible.value = false
    loadList()
  } catch (e: unknown) {
    console.warn('agent save failed', e)
  } finally {
    editorSaving.value = false
  }
}

/* ---------------- 准入审核 ---------------- */
async function onAudit(row: AgentListItem, result: 1 | 2): Promise<void> {
  if (result === 1) {
    try {
      await ElMessageBox.confirm(
        `确认通过代理「${row.name}」的准入审核？通过后即可拓展商家并产生返点。`,
        '审核通过',
        { confirmButtonText: '通过', cancelButtonText: '取消', type: 'success' },
      )
      await agentApi.audit({ agentId: row.agentId, result: 1 })
      ElMessage.success('已通过审核')
      loadList()
      if (detail.value?.agentId === row.agentId) openDetail(row)
    } catch (e) {
      if (e !== 'cancel' && e !== 'close') console.warn('audit pass failed', e)
    }
    return
  }
  // 驳回：必填原因
  try {
    const { value } = await ElMessageBox.prompt('请填写驳回原因（必填，将通知代理）', '驳回代理', {
      confirmButtonText: '驳回',
      cancelButtonText: '取消',
      inputType: 'textarea',
      inputPlaceholder: '示例：区域已有代理，暂不新增',
      inputValidator: (v: string) => (v && v.trim().length >= 4) || '驳回原因至少 4 个字',
    })
    await agentApi.audit({ agentId: row.agentId, result: 2, reason: value.trim() })
    ElMessage.success('已驳回并通知代理')
    loadList()
    if (detail.value?.agentId === row.agentId) openDetail(row)
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') console.warn('audit reject failed', e)
  }
}

/* ---------------- 停用 / 恢复 / 解约 ---------------- */
async function onToggleStatus(row: AgentListItem, target: 1 | 2 | 3): Promise<void> {
  const verb = target === 1 ? '恢复' : target === 2 ? '停用' : '解约'
  const isTerminate = target === 3

  try {
    if (isTerminate) {
      // 解约是终态，需填原因
      const { value } = await ElMessageBox.prompt(
        `解约是终态操作，不可恢复。确认将代理「${row.name}」解约？名下商家归属将由运营端处理。请填写解约原因：`,
        '代理解约',
        {
          confirmButtonText: '确认解约',
          cancelButtonText: '取消',
          inputType: 'textarea',
          inputPlaceholder: '示例：代理主动退出，已结清所有返点',
          inputValidator: (v: string) => (v && v.trim().length >= 4) || '解约原因至少 4 个字',
        },
      )
      await agentApi.status({ agentId: row.agentId, status: 3, reason: value.trim() })
      ElMessage.success('已解约')
    } else {
      const tip = target === 2
        ? `停用后代理停止新增归属，已计提返点保留。确认停用「${row.name}」？`
        : `确认恢复代理「${row.name}」为正常状态？恢复后可正常拓展商家。`
      await ElMessageBox.confirm(tip, `代理${verb}`, {
        confirmButtonText: verb,
        cancelButtonText: '取消',
        type: target === 2 ? 'warning' : 'success',
      })
      await agentApi.status({ agentId: row.agentId, status: target })
      ElMessage.success(`已${verb}`)
    }
    loadList()
    if (detail.value?.agentId === row.agentId) openDetail(row)
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') console.warn('status toggle failed', e)
  }
}
</script>

<template>
  <div class="page">
    <!-- KPI -->
    <div class="kpi-row">
      <div class="kpi kpi-total" @click="quickFilter('all')">
        <div class="kpi-v">{{ summary?.total ?? 0 }}</div>
        <div class="kpi-k">代理总数</div>
      </div>
      <div class="kpi kpi-green" @click="quickFilter('1')">
        <div class="kpi-v">{{ summary?.normal ?? 0 }}</div>
        <div class="kpi-k">正常</div>
      </div>
      <div class="kpi kpi-warn" @click="quickFilter('0')">
        <div class="kpi-v">{{ summary?.pending ?? 0 }}</div>
        <div class="kpi-k">待审核</div>
      </div>
      <div class="kpi kpi-gray" @click="quickFilter('2')">
        <div class="kpi-v">{{ summary?.disabled ?? 0 }}</div>
        <div class="kpi-k">停用</div>
      </div>
      <div class="kpi kpi-red" @click="quickFilter('3')">
        <div class="kpi-v">{{ summary?.terminated ?? 0 }}</div>
        <div class="kpi-k">已解约</div>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="loadList" />
        <FilterTabs v-model="levelFilter" :options="levelTabs" @update:model-value="loadList" />
        <div class="spacer" />
        <el-input
          v-model="regionInput"
          placeholder="区域 / 行政码"
          clearable
          style="width: 160px"
          @keyup.enter="loadList"
          @clear="loadList"
        />
        <el-input
          v-model="keywordInput"
          placeholder="代理名 / 联系人 / 手机"
          clearable
          style="width: 200px"
          @keyup.enter="loadList"
          @clear="loadList"
        />
        <el-button type="primary" @click="loadList">查询</el-button>
        <el-button @click="resetFilters">重置</el-button>
      </div>

      <div class="action-bar">
        <el-button v-perm="PERM.AGENT_SAVE" type="primary" @click="openCreateEditor">新建代理</el-button>
        <span class="tip">
          代理返点率 ≤ 5%；合计费率（平台 + 分销 + 代理）≤ 10%；解约为终态，不可恢复
        </span>
      </div>

      <el-table v-loading="loading" :data="list" empty-text="暂无代理" style="width: 100%">
        <el-table-column label="ID" width="70" prop="agentId" />
        <el-table-column label="代理名称" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">
            <el-button link type="primary" @click="openDetail(row)">{{ row.name }}</el-button>
          </template>
        </el-table-column>
        <el-table-column label="联系人" min-width="100" prop="contact" />
        <el-table-column label="手机" min-width="120" prop="phone" />
        <el-table-column label="区域粒度" min-width="90">
          <template #default="{ row }">{{ row.agentLevelText }}</template>
        </el-table-column>
        <el-table-column label="代理区域" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">{{ row.regionName }}</template>
        </el-table-column>
        <el-table-column label="返点率" min-width="90">
          <template #default="{ row }">{{ (row.commissionRate * 100).toFixed(2) }}%</template>
        </el-table-column>
        <el-table-column label="入驻奖励" min-width="100">
          <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.entryBonusFen) }}</span></template>
        </el-table-column>
        <el-table-column label="保证金" min-width="100">
          <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.depositFen) }}</span></template>
        </el-table-column>
        <el-table-column label="名下商家" min-width="90" prop="shopCount" />
        <el-table-column label="返点累计" min-width="100">
          <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.commissionTotalFen) }}</span></template>
        </el-table-column>
        <el-table-column label="拓展码" min-width="110">
          <template #default="{ row }"><span class="code">{{ row.referralCode || '—' }}</span></template>
        </el-table-column>
        <el-table-column label="状态" min-width="90">
          <template #default="{ row }">
            <StatusBadge :tone="statusMeta(row.status).tone" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="240" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openDetail(row)">详情</el-button>
            <el-button v-if="row.status === 0" v-perm="PERM.AGENT_AUDIT" link type="success" @click="onAudit(row, 1)">
              通过
            </el-button>
            <el-button v-if="row.status === 0" v-perm="PERM.AGENT_AUDIT" link type="danger" @click="onAudit(row, 2)">
              驳回
            </el-button>
            <el-button
              v-if="row.status === 1 || row.status === 2"
              v-perm="PERM.AGENT_AUDIT"
              link
              :type="row.status === 1 ? 'warning' : 'success'"
              @click="onToggleStatus(row, row.status === 1 ? 2 : 1)"
            >
              {{ row.status === 1 ? '停用' : '恢复' }}
            </el-button>
            <el-button
              v-if="row.status === 1 || row.status === 2"
              v-perm="PERM.AGENT_AUDIT"
              link
              type="danger"
              @click="onToggleStatus(row, 3)"
            >
              解约
            </el-button>
            <el-button v-perm="PERM.AGENT_SAVE" link @click="openEditEditor(row)">编辑</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="table-foot">
        <span>共 {{ list.length }} 条</span>
        <span class="text-dim">代理返点率上限 5%；合计费率（平台 + 分销 5% + 代理）≤ 10%</span>
      </div>
    </PanelCard>

    <!-- 详情抽屉 -->
    <el-drawer v-model="detailVisible" title="代理详情" size="50%" direction="rtl">
      <div v-loading="detailLoading" class="detail">
        <template v-if="detail">
          <!-- 基本信息 -->
          <div class="detail-hd">
            <div class="detail-title">
              <span class="name">{{ detail.name }}</span>
              <StatusBadge :tone="statusMeta(detail.status).tone" :text="detail.statusText" />
            </div>
            <div class="detail-sub">
              <span>{{ detail.agentLevelText }}</span>
              <span class="dot">·</span>
              <span>{{ detail.regionName }}</span>
              <span class="dot">·</span>
              <span>联系人：{{ detail.contact }}</span>
              <span class="dot">·</span>
              <span>{{ detail.phone }}</span>
            </div>
            <div class="detail-sub">
              <span>拓展码：<span class="code">{{ detail.referralCode || '—' }}</span></span>
              <span class="dot">·</span>
              <span>结算周期：{{ detail.settleCycle }}</span>
              <span class="dot">·</span>
              <span>创建时间：{{ detail.createTime }}</span>
            </div>
            <div v-if="detail.auditReason" class="detail-sub warn">
              审核原因：{{ detail.auditReason }}
            </div>
          </div>

          <!-- 配置网格 -->
          <div class="grid">
            <div class="cell"><div class="k">返点率</div><div class="v">{{ (detail.commissionRate * 100).toFixed(2) }}%</div></div>
            <div class="cell"><div class="k">入驻奖励</div><div class="v"><span class="price"><i>¥</i>{{ fen2yuan(detail.entryBonusFen) }}</span></div></div>
            <div class="cell"><div class="k">履约补贴</div><div class="v"><span class="price"><i>¥</i>{{ fen2yuan(detail.fulfillBonusFen) }}</span> / 单</div></div>
            <div class="cell"><div class="k">拉新奖励</div><div class="v"><span class="price"><i>¥</i>{{ fen2yuan(detail.referralBonusFen) }}</span> / 人</div></div>
            <div class="cell"><div class="k">保证金</div><div class="v"><span class="price"><i>¥</i>{{ fen2yuan(detail.depositFen) }}</span></div></div>
            <div class="cell"><div class="k">名下商家</div><div class="v">{{ detail.shopCount }} 家</div></div>
            <div class="cell"><div class="k">返点累计</div><div class="v"><span class="price"><i>¥</i>{{ fen2yuan(detail.commissionTotalFen) }}</span></div></div>
            <div class="cell"><div class="k">区域编码</div><div class="v code">{{ detail.regionCode || '—' }}</div></div>
          </div>

          <!-- 返点汇总 -->
          <div class="sect">
            <div class="sect-hd">返点汇总</div>
            <div class="grid-3">
              <div class="cell-3">
                <div class="k">返点总额</div>
                <div class="v"><span class="price"><i>¥</i>{{ fen2yuan(detail.commissionSummary.totalFen) }}</span></div>
              </div>
              <div class="cell-3">
                <div class="k">已结算</div>
                <div class="v"><span class="price"><i>¥</i>{{ fen2yuan(detail.commissionSummary.settledFen) }}</span></div>
              </div>
              <div class="cell-3">
                <div class="k">待结算</div>
                <div class="v"><span class="price"><i>¥</i>{{ fen2yuan(detail.commissionSummary.pendingFen) }}</span></div>
              </div>
            </div>
          </div>

          <!-- 名下商家 -->
          <div class="sect">
            <div class="sect-hd">名下商家（{{ detail.shops.length }}）</div>
            <el-table :data="detail.shops" size="small" empty-text="暂无归属商家" style="width: 100%">
              <el-table-column label="ID" width="70" prop="shopId" />
              <el-table-column label="门店名称" min-width="200" prop="name" show-overflow-tooltip />
              <el-table-column label="地区" min-width="140">
                <template #default="{ row }">{{ row.city }} · {{ row.district }}</template>
              </el-table-column>
              <el-table-column label="平台费率" min-width="100">
                <template #default="{ row }">{{ (row.platformRate * 100).toFixed(1) }}%</template>
              </el-table-column>
              <el-table-column label="状态" min-width="90">
                <template #default="{ row }">
                  <el-tag :type="row.status === 1 ? 'success' : 'info'" size="small" effect="light">
                    {{ row.status === 1 ? '营业' : row.status === 0 ? '待审核' : '非营业' }}
                  </el-tag>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <!-- 操作区 -->
          <div class="detail-actions">
            <el-button v-if="detail.status === 0" v-perm="PERM.AGENT_AUDIT" type="success" @click="onAudit(detailRow!, 1)">
              通过审核
            </el-button>
            <el-button v-if="detail.status === 0" v-perm="PERM.AGENT_AUDIT" type="danger" @click="onAudit(detailRow!, 2)">
              驳回审核
            </el-button>
            <el-button
              v-if="detail.status === 1 || detail.status === 2"
              v-perm="PERM.AGENT_AUDIT"
              :type="detail.status === 1 ? 'warning' : 'success'"
              @click="onToggleStatus(detailRow!, detail.status === 1 ? 2 : 1)"
            >
              {{ detail.status === 1 ? '停用' : '恢复' }}
            </el-button>
            <el-button
              v-if="detail.status === 1 || detail.status === 2"
              v-perm="PERM.AGENT_AUDIT"
              type="danger"
              @click="onToggleStatus(detailRow!, 3)"
            >
              解约
            </el-button>
            <el-button v-perm="PERM.AGENT_SAVE" @click="openEditEditor(detailRow!)">编辑</el-button>
          </div>
        </template>
      </div>
    </el-drawer>

    <!-- 新建 / 编辑 -->
    <el-dialog
      v-model="editorVisible"
      :title="editorMode === 'create' ? '新建代理' : '编辑代理'"
      width="600px"
      :close-on-click-modal="false"
    >
      <el-form :model="editor" label-width="100px" label-position="right">
        <el-form-item label="代理名称" required>
          <el-input v-model="editor.name" placeholder="示例：岳麓区·王代理" maxlength="128" show-word-limit />
        </el-form-item>
        <el-form-item label="联系人">
          <el-input v-model="editor.contact" placeholder="不填则默认用代理名称" maxlength="64" />
        </el-form-item>
        <el-form-item label="联系电话">
          <el-input v-model="editor.phone" placeholder="代理联系电话" maxlength="20" />
        </el-form-item>
        <el-form-item label="区域粒度" required>
          <el-select v-model="editor.agentLevel" style="width: 100%">
            <el-option v-for="t in AGENT_LEVEL_OPTIONS" :key="t.key" :label="t.name" :value="Number(t.key)" />
          </el-select>
        </el-form-item>
        <el-form-item label="区域名称" required>
          <el-input v-model="editor.regionName" placeholder="示例：长沙市·岳麓区" maxlength="128" />
        </el-form-item>
        <el-form-item label="行政编码">
          <el-input v-model="editor.regionCode" placeholder="行政区划码（可选）" maxlength="32" />
        </el-form-item>
        <el-form-item label="返点率" required>
          <el-input-number v-model="editor.commissionRate" :precision="4" :step="0.005" :min="0" :max="0.05" />
          <span class="unit">{{ (editor.commissionRate * 100).toFixed(2) }}%</span>
          <span class="form-tip">上限 5%；合计费率（平台 + 分销 5% + 代理）≤ 10%</span>
        </el-form-item>
        <el-form-item label="入驻奖励">
          <el-input-number v-model="editor.entryBonusFen" :min="0" :step="1000" /> 分 / 家
        </el-form-item>
        <el-form-item label="履约补贴">
          <el-input-number v-model="editor.fulfillBonusFen" :min="0" :step="10" /> 分 / 单
        </el-form-item>
        <el-form-item label="保证金">
          <el-input-number v-model="editor.depositFen" :min="0" :step="10000" /> 分
          <span class="form-tip">本期仅登记不退</span>
        </el-form-item>
        <el-form-item label="结算周期">
          <el-input v-model="editor.settleCycle" placeholder="T+1" maxlength="16" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editorVisible = false">取消</el-button>
        <el-button type="primary" :loading="editorSaving" @click="onEditorSave">
          {{ editorMode === 'create' ? '提交（进入待审核）' : '保存' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.kpi-row {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 12px;
  margin-bottom: 12px;
}

.kpi {
  padding: 16px 18px;
  background: var(--surface, #fff);
  border: 1px solid var(--line);
  border-radius: var(--radius, 10px);
  cursor: pointer;
  transition: box-shadow 0.15s ease;

  &:hover {
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.06);
  }

  .kpi-v {
    font-size: 24px;
    font-weight: 600;
    line-height: 1.2;
  }

  .kpi-k {
    margin-top: 4px;
    font-size: 12px;
    color: var(--ink-3);
  }
}

.kpi-total .kpi-v { color: var(--green-800, #17452e); }
.kpi-green .kpi-v { color: var(--green-600, #3d8f5f); }
.kpi-warn .kpi-v { color: var(--amber, #c96a20); }
.kpi-gray .kpi-v { color: var(--ink-3); }
.kpi-red .kpi-v { color: var(--red, #d64541); }

.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);

  .spacer {
    flex: 1;
  }
}

.action-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--line);

  .tip {
    font-size: 12px;
    color: var(--ink-3);
    margin-left: auto;
  }
}

.table-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  font-size: 12px;
  color: var(--ink-2);
  border-top: 1px solid var(--line);
}

.text-dim {
  color: var(--ink-3);
}

.price {
  color: var(--green-700, #2e6b4a);

  i {
    font-size: 12px;
    font-style: normal;
    margin-right: 1px;
  }
}

.code {
  font-family: 'DIN Alternate', 'SF Mono', monospace;
  font-weight: 600;
  letter-spacing: 0.5px;
}

/* 详情抽屉 */
.detail {
  padding: 0 20px 20px;
}

.detail-hd {
  padding: 16px 0 12px;
  border-bottom: 1px solid var(--line);
}

.detail-title {
  display: flex;
  align-items: center;
  gap: 10px;

  .name {
    font-size: 18px;
    font-weight: 600;
    color: var(--ink-1, #1f2a24);
  }
}

.detail-sub {
  margin-top: 6px;
  font-size: 13px;
  color: var(--ink-2);

  .dot {
    margin: 0 6px;
    color: var(--ink-3);
  }

  &.warn {
    color: var(--red, #d64541);
  }
}

.grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 1px;
  margin: 12px 0;
  background: var(--line);
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
}

.cell {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 14px;
  background: var(--surface, #fff);

  .k {
    font-size: 12px;
    color: var(--ink-3);
  }

  .v {
    font-size: 13px;
    color: var(--ink-1, #1f2a24);
    font-weight: 500;
    text-align: right;
  }
}

.grid-3 {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 1px;
  background: var(--line);
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
}

.cell-3 {
  padding: 12px 14px;
  background: var(--surface, #fff);
  text-align: center;

  .k {
    font-size: 12px;
    color: var(--ink-3);
    margin-bottom: 4px;
  }

  .v {
    font-size: 16px;
    font-weight: 600;
  }
}

.sect {
  margin-top: 16px;
}

.sect-hd {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink-1, #1f2a24);
  margin-bottom: 8px;
  padding-left: 8px;
  border-left: 3px solid var(--green-600, #3d8f5f);
}

.detail-actions {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
  display: flex;
  gap: 10px;
}

/* 编辑表单 */
.unit {
  margin-left: 6px;
  font-size: 12px;
  color: var(--ink-3);
}

.form-tip {
  margin-top: 4px;
  font-size: 12px;
  color: var(--ink-3);
}
</style>
