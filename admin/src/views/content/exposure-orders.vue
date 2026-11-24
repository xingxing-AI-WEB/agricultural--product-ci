<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { exposureApi, type ExposureOrderItem } from '@/api/content'
import { PERM } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const loading = ref(false)
const list = ref<ExposureOrderItem[]>([])
const total = ref(0)
const query = reactive({ status: 'all', keyword: '', pageNum: 1, pageSize: 20 })
const cancelVisible = ref(false)
const cancelling = ref(false)
const current = ref<ExposureOrderItem | null>(null)
const cancelNote = ref('')

const tabs = [
  { key: 'all', name: '全部' },
  { key: '0', name: '待支付' },
  { key: '1', name: '待生效' },
  { key: '2', name: '生效中' },
  { key: '3', name: '已取消' },
  { key: '4', name: '已结束' },
]

function tone(status: number): 'g' | 'o' | 'r' | 'n' {
  if (status === 2) return 'g'
  if (status === 0 || status === 1) return 'o'
  if (status === 3) return 'r'
  return 'n'
}

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await exposureApi.orders({ ...query })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function onTab(key: string): void {
  query.status = key
  query.pageNum = 1
  load()
}

function openCancel(row: ExposureOrderItem): void {
  current.value = row
  cancelNote.value = ''
  cancelVisible.value = true
}

async function submitCancel(): Promise<void> {
  const row = current.value
  if (!row) return
  if (cancelNote.value.trim().length < 4) {
    ElMessage.warning('请填写至少 4 个字的取消原因')
    return
  }
  try {
    await ElMessageBox.confirm(
      row.status === 1 || row.status === 2
        ? '取消后将立即停止视频加权，并把本次爱心值原路退回。'
        : '确认取消这笔待支付的视频加热订单？',
      '取消视频加热',
      { type: 'warning', confirmButtonText: '确认取消' },
    )
  } catch {
    return
  }
  cancelling.value = true
  try {
    await exposureApi.cancelOrder({ id: row.id, note: cancelNote.value.trim() })
    ElMessage.success('已取消')
    cancelVisible.value = false
    load()
  } finally {
    cancelling.value = false
  }
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <PanelCard
      title="视频加热订单"
      subtitle="爱心值兑换后，商家当前及活动期内全部视频权重提升 3 倍；无图片推荐卡"
    >
      <div class="toolbar">
        <div class="tabs">
          <span v-for="t in tabs" :key="t.key" class="tab" :class="{ on: query.status === t.key }" @click="onTab(t.key)">
            {{ t.name }}
          </span>
        </div>
        <div class="spacer" />
        <el-input v-model="query.keyword" clearable placeholder="订单号 / 商家" @keyup.enter="load" />
        <el-button @click="load">查询</el-button>
      </div>

      <el-table v-loading="loading" :data="list" empty-text="还没有视频加热订单">
        <el-table-column label="订单 / 商家" min-width="210">
          <template #default="{ row }">
            <div class="mono">{{ row.orderNo }}</div>
            <div class="sub">{{ row.shopName || '—' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="加热周期" min-width="140">
          <template #default="{ row }">
            <div>{{ row.cycleText }}</div>
            <div class="sub">全部视频 ×{{ row.weight }} 权重</div>
          </template>
        </el-table-column>
        <el-table-column label="生效时间" min-width="190">
          <template #default="{ row }">{{ row.startText }} ~ {{ row.endText }}</template>
        </el-table-column>
        <el-table-column label="支付" min-width="150">
          <template #default="{ row }">
            <div>{{ row.loveCost }} 爱心值（¥{{ fen2yuan(row.amountFen) }}）</div>
            <div class="sub">{{ row.payTimeText || '未支付' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="120">
          <template #default="{ row }">
            <StatusBadge :tone="tone(row.status)" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="效果" width="130">
          <template #default="{ row }">
            <div>{{ row.viewCount }} 次曝光</div>
            <div class="sub">{{ row.clickCount }} 点击 · {{ row.ctr === null ? '—' : `${row.ctr}%` }}</div>
            <div v-if="row.cancelNote" class="sub error">{{ row.cancelNote }}</div>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }">
            <el-button
              v-if="[0, 1, 2].includes(row.status)"
              v-perm="PERM.CONTENT_EXPOSURE_EDIT"
              link
              type="danger"
              @click="openCancel(row)"
            >取消</el-button>
            <span v-else class="sub">—</span>
          </template>
        </el-table-column>
      </el-table>
      <Pager v-model:page-num="query.pageNum" :total="total" :page-size="query.pageSize" unit="笔订单" @update:page-num="load" />
    </PanelCard>

    <el-dialog v-model="cancelVisible" title="取消视频加热订单" width="480px">
      <el-form label-width="90px">
        <el-form-item label="订单号">{{ current?.orderNo }}</el-form-item>
        <el-form-item label="取消原因">
          <el-input v-model="cancelNote" type="textarea" :rows="3" maxlength="128" show-word-limit />
        </el-form-item>
      </el-form>
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="已支付订单取消后会按支付时使用的公益积分/可兑爱心值原路退回。"
      />
      <template #footer>
        <el-button @click="cancelVisible = false">返回</el-button>
        <el-button type="danger" :loading="cancelling" @click="submitCancel">确认取消</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.toolbar { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.tabs { display: flex; gap: 6px; }
.tab { padding: 5px 12px; border-radius: 999px; background: var(--paper-2); color: var(--ink-2); cursor: pointer; font-size: 12px; }
.tab.on { color: #fff; background: #2e6b4a; }
.spacer { flex: 1; }
.mono { font-family: var(--mono, monospace); font-size: 13px; }
.sub { margin-top: 3px; font-size: 12px; color: var(--ink-3); }
.error { color: #c44b3b; }
</style>
