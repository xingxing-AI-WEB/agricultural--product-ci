<script setup lang="ts">
/**
 * 线索池（E 批次，2026-10-28）：供货人联系平台的招商线索。
 *
 * 关键口径：
 * - 状态 0 待跟进 / 1 已联系 / 2 已入驻 / 3 无效；2/3 是终态，后端 40081 锁定
 *   （已入驻的引导走农户认证流程，别在线索池里改来改去）→ 遇 40081 刷新列表不重试；
 * - 手机号是招商联系人自己的（他主动留的），运营端可见；
 * - 列表按提交时间倒序，同手机号 24h 限频由后端把关（40079）。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { leadApi, type LeadItem } from '@/api/content'
import { LEAD_STATUS, PERM } from '@/config/constants'
import { dedupeRegionText } from '@/utils/region'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const loading = ref(false)
const list = ref<LeadItem[]>([])
const statusFilter = ref('0')
const keyword = ref('')
const pageNum = ref(1)
const total = ref(0)

const statusTabs = [
  { key: '0', name: '待跟进' },
  { key: '1', name: '已联系' },
  { key: '2', name: '已入驻' },
  { key: '3', name: '无效' },
  { key: 'all', name: '全部' },
]

const pendingCount = computed(() => list.value.filter((x) => x.status === 0).length)

function statusTone(status: number): 'o' | 'b' | 'g' | 'n' {
  if (status === 0) return 'o'
  if (status === 1) return 'b'
  if (status === 2) return 'g'
  return 'n'
}

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await leadApi.list({
      status: statusFilter.value,
      keyword: keyword.value.trim(),
      pageNum: pageNum.value,
      pageSize: 50,
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

/** 切状态 / 换关键词都从第 1 页开始（QA 一般项） */
function search(): void {
  pageNum.value = 1
  load()
}

onMounted(() => runLoad(load))

/* ---------------- 跟进 ---------------- */

const followDialog = reactive({
  visible: false,
  saving: false,
  row: null as LeadItem | null,
  status: 1,
  followNote: '',
})

const followFormRef = ref<FormInstance>()
const followRules: FormRules = {
  followNote: [{ required: true, message: '请填写跟进备注（会留痕到操作日志）', trigger: 'blur' }],
}

function statusText(status: number): string {
  return LEAD_STATUS[status]?.text ?? String(status)
}

function onFollow(row: LeadItem): void {
  followDialog.row = row
  followDialog.status = row.status === 0 ? 1 : row.status
  followDialog.followNote = ''
  followDialog.visible = true
}

async function onFollowSubmit(): Promise<void> {
  const valid = await followFormRef.value?.validate().catch(() => false)
  if (!valid) return
  const row = followDialog.row
  if (!row) return
  followDialog.saving = true
  try {
    // 40081（终态）由 request 层弹错误；无论成败都刷新，与后端状态机保持一致
    await leadApi.follow({ id: row.id, status: followDialog.status, followNote: followDialog.followNote.trim() })
    ElMessage.success('已记录跟进')
    followDialog.visible = false
    await load()
  } finally {
    followDialog.saving = false
  }
}

/** 已入驻引导语：别在池里做完就完事，去农户认证体系走流程 */
function adoptedTip(row: LeadItem): string {
  return `已入驻：请引导 ${row.name} 在小程序提交农户认证（资质审核 → 商品与定价）`
}
</script>

<template>
  <div class="page">
    <PanelCard title="线索池">
      <template #extra>
        <span class="stat text-dim">待跟进 {{ pendingCount }} 条</span>
        <el-input
          v-model="keyword" placeholder="姓名 / 手机号" clearable style="width: 180px"
          @keyup.enter="search" @clear="search"
        >
          <template #append>
            <el-button @click="search">搜索</el-button>
          </template>
        </el-input>
      </template>

      <!-- QA 一般项：切状态/换关键词此前直接 load()，停在第 3 页会显示空列表 -->
      <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="search" />

      <el-table v-loading="loading" :data="list" class="table">
        <template #empty>
          <el-empty
            description="还没有供货线索；用户在小程序「我的 → 我要供货」提交后会进入这里"
            :image-size="70"
          />
        </template>
        <el-table-column label="供货人" min-width="100" prop="name" />
        <el-table-column label="手机号" min-width="120" prop="phone" />
        <el-table-column label="所在村 / 地域" min-width="140" prop="region">
          <template #default="{ row }">{{ dedupeRegionText(row.region) || '—' }}</template>
        </el-table-column>
        <el-table-column label="品类 / 规模" min-width="130">
          <template #default="{ row }">
            <span v-if="row.category || row.scale">{{ row.category || '—' }}<template v-if="row.scale"> · {{ row.scale }}</template></span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="留言" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">{{ row.note || '—' }}</template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <StatusBadge :tone="statusTone(row.status)" :text="statusText(row.status)" />
          </template>
        </el-table-column>
        <el-table-column label="最近跟进" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.followNote">{{ row.followNote }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="跟进人" width="100">
          <template #default="{ row }">{{ row.followAdminName || '—' }}</template>
        </el-table-column>
        <el-table-column label="提交时间" min-width="150" prop="createTime" />
        <el-table-column label="操作" width="90" fixed="right">
          <template #default="{ row }">
            <el-button
              v-if="row.status !== 2 && row.status !== 3"
              v-perm="PERM.LEAD_FOLLOW" link type="primary" @click="onFollow(row)"
            >跟进</el-button>
            <el-tooltip v-else :content="adoptedTip(row)" placement="top">
              <span class="text-dim">已归档</span>
            </el-tooltip>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="50"
        unit="条线索"
        @update:page-num="load"
      />
    </PanelCard>

    <el-dialog v-model="followDialog.visible" title="跟进线索" width="480px">
      <div v-if="followDialog.row" class="lead-brief">
        <b>{{ followDialog.row.name }}</b>（{{ followDialog.row.phone }}）
        <span class="text-dim">{{ followDialog.row.region }} · {{ followDialog.row.category || '品类未填' }}</span>
      </div>
      <el-form ref="followFormRef" :model="followDialog" :rules="followRules" label-width="80px">
        <el-form-item label="状态">
          <el-radio-group v-model="followDialog.status">
            <el-radio-button :value="1">已联系</el-radio-button>
            <el-radio-button :value="2">已入驻</el-radio-button>
            <el-radio-button :value="3">无效</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="跟进备注" prop="followNote">
          <el-input
            v-model="followDialog.followNote" type="textarea" :rows="3" maxlength="200" show-word-limit
            :placeholder="followDialog.status === 2 ? '如：已提交农户认证，等待资质审核' : '如：已电话联系，约定下周看果园'"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="followDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="followDialog.saving" @click="onFollowSubmit">记录跟进</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.stat { margin-right: 12px; font-size: 13px; }
.table { margin-top: 12px; }
.lead-brief { margin-bottom: 14px; display: flex; gap: 8px; align-items: baseline; }
</style>
