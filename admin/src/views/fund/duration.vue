<script setup lang="ts">
/**
 * 公益时长审核（F 批次，2026-10-28）
 *
 * 爱心值换公益时长：人工审核发放（无外部系统对接）。
 *   - 通过 = 扣爱心值 + 发编号（GD 开头）；拒绝不扣；
 *   - 只有「待审核」可处理，重复处理 40088 → 刷新列表而不是重试；
 *   - 通过时若用户余额已被花光，服务端报 40072，改判拒绝即可。
 * 文案红线：对外叫「公益时长」，全站不出现「志愿」字样。
 */
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { loveApi, type DurationItem } from '@/api/love'
import { DURATION_STATUS } from '@/config/constants'
import FilterTabs from '@/components/FilterTabs.vue'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import Pager from '@/components/Pager.vue'

const loading = ref(false)
const list = ref<DurationItem[]>([])
const total = ref(0)
const pageNum = ref(1)
const status = ref<'all' | 0 | 1 | 2>('all')
const keyword = ref('')

const reviewDialog = reactive<{
  visible: boolean
  row: DurationItem | null
  action: 'pass' | 'reject'
  note: string
}>({ visible: false, row: null, action: 'pass', note: '' })
const reviewing = ref(false)

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await loveApi.durations({
      status: status.value === 'all' ? undefined : status.value,
      keyword: keyword.value.trim(),
      pageNum: pageNum.value,
      pageSize: 50,
    })
    list.value = res.list
    total.value = res.total
  } finally {
    loading.value = false
  }
}

function onOpenReview(row: DurationItem): void {
  reviewDialog.row = row
  reviewDialog.action = 'pass'
  reviewDialog.note = ''
  reviewDialog.visible = true
}

async function onReview(): Promise<void> {
  const row = reviewDialog.row
  if (!row) return
  if (reviewDialog.action === 'reject' && !reviewDialog.note.trim()) {
    ElMessage.warning('拒绝时请填写原因（用户端可见）')
    return
  }
  reviewing.value = true
  try {
    const res = await loveApi.reviewDuration({
      id: row.id,
      action: reviewDialog.action,
      reviewNote: reviewDialog.note.trim() || undefined,
    })
    reviewDialog.visible = false
    if (res.status === 1) {
      ElMessage.success('已发放：' + res.code)
    } else {
      ElMessage.success('已拒绝，爱心值未扣减')
    }
    load()
  } finally {
    reviewing.value = false
  }
}

function onRevokeHint(row: DurationItem): void {
  ElMessageBox.alert(
    '发放编号 ' + row.code + '，用户 ' + row.userId + ' 已用 ' + row.amount +
      ' 爱心值兑换 ' + row.hours + ' 小时公益时长（人工线下兑现）。发放不可撤回。',
    '发放详情',
    { confirmButtonText: '知道了' },
  )
}

onMounted(load)
</script>

<template>
  <div class="page">
    <PanelCard title="公益时长审核">
      <template #extra>
        <span class="stat text-dim">共 {{ total }} 单</span>
        <el-input
          v-model="keyword" placeholder="发放编号 / 用户 ID" clearable style="width: 220px"
          @keyup.enter="load" @clear="load"
        >
          <template #append>
            <el-button @click="load">搜索</el-button>
          </template>
        </el-input>
      </template>

      <el-alert
        class="hint" type="info" :closable="false" show-icon
        title="公益时长由人工审核发放：通过时才扣减爱心值并生成发放编号，拒绝不扣。档位：100 爱心值 = 2 小时 / 500 = 10 小时 / 1000 = 20 小时。"
      />

      <FilterTabs
        v-model="status"
        class="tabs"
        :options="[
          { key: 'all', name: '全部' },
          { key: 0, name: '待审核' },
          { key: 1, name: '已发放' },
          { key: 2, name: '已拒绝' },
        ]"
        @change="load"
      />

      <el-table v-loading="loading" :data="list" class="table">
        <template #empty>
          <el-empty
            description="还没有公益时长申请；用户在小程序「我的爱心 → 换公益时长」提交后进入这里"
            :image-size="70"
          />
        </template>
        <el-table-column label="申请单" width="90" prop="id" />
        <el-table-column label="用户" width="130">
          <template #default="{ row }">
            <div class="user-cell">
              <span class="user-name">{{ row.userName || '用户' }}</span>
              <span class="user-id">ID {{ row.userId }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="兑换档位" width="150">
          <template #default="{ row }">{{ row.amount }} 爱心值 → {{ row.hours }} 小时</template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <StatusBadge :tone="DURATION_STATUS[row.status]?.tone || 'n'" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="发放编号" min-width="160">
          <template #default="{ row }">
            <span v-if="row.code" class="mono">{{ row.code }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="审核备注" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">{{ row.reviewNote || '—' }}</template>
        </el-table-column>
        <el-table-column label="审核人" width="110">
          <template #default="{ row }">{{ row.reviewAdminName || '—' }}</template>
        </el-table-column>
        <el-table-column label="申请时间" min-width="150" prop="createTime" />
        <el-table-column label="操作" width="130" fixed="right">
          <template #default="{ row }">
            <el-button
              v-if="row.status === 0" v-perm="'fund:duration:edit'"
              type="primary" size="small"
              @click="onOpenReview(row)"
            >审核</el-button>
            <el-button
              v-else-if="row.status === 1" link type="primary" size="small"
              @click="onRevokeHint(row)"
            >详情</el-button>
            <span v-else class="text-dim">已结束</span>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="50"
        unit="单申请"
        @update:page-num="load"
      />
    </PanelCard>

    <el-dialog
      v-model="reviewDialog.visible" title="审核公益时长申请" width="460px"
      @closed="reviewDialog.row = null"
    >
      <div v-if="reviewDialog.row" class="review-body">
        <div class="review-row">
          <span class="k">用户</span>
          <span>{{ reviewDialog.row.userName || '用户' }}（ID {{ reviewDialog.row.userId }}）</span>
        </div>
        <div class="review-row">
          <span class="k">兑换档位</span>
          <span>{{ reviewDialog.row.amount }} 爱心值 → {{ reviewDialog.row.hours }} 小时公益时长</span>
        </div>
        <el-radio-group v-model="reviewDialog.action" class="review-actions">
          <el-radio value="pass">通过发放（扣 {{ reviewDialog.row.amount }} 爱心值 + 发编号）</el-radio>
          <el-radio value="reject">拒绝（不扣爱心值）</el-radio>
        </el-radio-group>
        <el-input
          v-model="reviewDialog.note" type="textarea" :rows="2" maxlength="128" show-word-limit
          :placeholder="reviewDialog.action === 'reject' ? '拒绝原因（必填，用户端可见）' : '备注（选填）'"
        />
        <el-alert
          class="review-hint" type="warning" :closable="false" show-icon
          title="通过时若该用户爱心值余额已被兑换/捐赠花光，发放会失败（40072），可改判拒绝。"
        />
      </div>
      <template #footer>
        <el-button @click="reviewDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="reviewing" @click="onReview">确认</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.stat { margin-right: 12px; font-size: 13px; }
.table { margin-top: 12px; }
.tabs { margin-top: 12px; }
.mono { font-family: Menlo, Consolas, monospace; }
.review-body { display: flex; flex-direction: column; gap: 14px; }
.review-row { display: flex; gap: 14px; font-size: 14px; }
.review-row .k { color: var(--el-text-color-secondary); width: 70px; flex-shrink: 0; }
.review-actions { flex-direction: column; align-items: flex-start; gap: 10px; }
.review-hint { margin-top: 2px; }
.user-cell { display: flex; flex-direction: column; line-height: 1.25; }
.user-name { color: var(--el-text-color-primary); }
.user-id { color: var(--el-text-color-secondary); font-size: 12px; }
</style>
