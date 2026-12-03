<script setup lang="ts">
/**
 * 视频加热订单（A19 · 对齐第二套设计稿）
 *
 * 口径：爱心值兑换后，商家当前及活动期全部视频权重 ×3（不生成图片推荐卡）。
 * 业务红线：取消必须填原因（≥4字）+ 原路退回提示 + 二次确认；
 * 取消按钮仅 0/1/2 三种状态显示且需 CONTENT_EXPOSURE_EDIT；
 * 爱心值是「个数」不转元，支付金额走 .price（serif + amber）。
 */
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { exposureApi, type ExposureOrderItem } from '@/api/content'
import { PERM } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import FilterTabs from '@/components/FilterTabs.vue'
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
  { key: '0', name: '待支付' },
  { key: '1', name: '待生效' },
  { key: '2', name: '生效中' },
  { key: '3', name: '已取消' },
  { key: '4', name: '已结束' },
  { key: 'all', name: '全部' },
]

function tone(status: number): 'g' | 'o' | 'r' | 'b' | 'n' {
  if (status === 2) return 'g'
  if (status === 1) return 'b'
  if (status === 0) return 'o'
  if (status === 3) return 'n'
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

function onTab(key: string | number): void {
  query.status = String(key)
  query.pageNum = 1
  load()
}

function search(): void {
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
        ? '取消后将立即停止视频加权，并把本次支付的爱心值按原支付桶（公益积分/可兑爱心值）原路退回。'
        : '确认取消这笔待支付的视频加热订单？',
      '取消视频加热订单',
      { type: 'warning', confirmButtonText: '确认取消', cancelButtonText: '返回' },
    )
  } catch {
    return
  }
  cancelling.value = true
  try {
    await exposureApi.cancelOrder({ id: row.id, note: cancelNote.value.trim() })
    ElMessage.success('已取消，爱心值已原路退回')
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
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">视频加热订单</div>
        <div class="ph-sub">爱心值兑换后，商家当前及活动期内全部视频权重 ×3；无图片推荐卡</div>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <!-- 只读说明面板（设计稿：口径写在面板头部下方） -->
      <div class="notice">
        <strong>口径说明</strong>
        <span>本页只读展示加热订单；商家用爱心值兑换后，当前及活动期内全部视频权重 ×3，不生成图片推荐卡。取消订单时爱心值按原支付桶原路退回。</span>
      </div>

      <!-- 工具栏：状态胶囊 + 订单号/商家搜索 -->
      <div class="filter-bar tool-row">
        <FilterTabs :model-value="query.status" :options="tabs" @update:model-value="onTab" />
        <div class="spacer" />
        <el-input
          v-model="query.keyword" clearable placeholder="订单号 / 商家名" class="w-search"
          @keyup.enter="search" @clear="search"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button type="primary" @click="search">查询</el-button>
      </div>

      <el-table v-loading="loading" :data="list" empty-text="还没有视频加热订单" class="order-table">
        <el-table-column label="订单 / 商家" min-width="210">
          <template #default="{ row }">
            <div class="mono">{{ row.orderNo }}</div>
            <div class="sub">{{ row.shopName || '—' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="加热周期" min-width="150">
          <template #default="{ row }">
            <div>{{ row.cycleText }}</div>
            <div class="sub">全部视频 ×{{ row.weight }} 权重</div>
          </template>
        </el-table-column>
        <el-table-column label="生效时间" min-width="190">
          <template #default="{ row }">{{ row.startText }} 至 {{ row.endText }}</template>
        </el-table-column>
        <el-table-column label="支付" min-width="160">
          <template #default="{ row }">
            <div>{{ row.loveCost }} 爱心值 + <span class="price"><i class="cny">¥</i>{{ fen2yuan(row.amountFen) }}</span></div>
            <div class="sub">{{ row.payTimeText || '未支付' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="110">
          <template #default="{ row }">
            <StatusBadge :tone="tone(row.status)" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="效果" min-width="170">
          <template #default="{ row }">
            <div class="effect">
              <span>曝光 <b>{{ row.viewCount }}</b></span>
              <span>点击 <b>{{ row.clickCount }}</b></span>
              <span>CTR <b>{{ row.ctr === null ? '—' : `${row.ctr}%` }}</b></span>
            </div>
            <div v-if="row.cancelNote" class="fail-reason">{{ row.cancelNote }}</div>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="100" fixed="right">
          <template #default="{ row }">
            <el-button
              v-if="[0, 1, 2].includes(row.status)"
              v-perm="PERM.CONTENT_EXPOSURE_EDIT"
              link type="danger" @click="openCancel(row)"
            >取消</el-button>
            <span v-else class="text-muted">—</span>
          </template>
        </el-table-column>
      </el-table>

      <Pager v-model:page-num="query.pageNum" :total="total" :page-size="query.pageSize" unit="笔订单" @update:page-num="load" />
    </PanelCard>

    <!-- 取消弹窗：原因≥4字 + 原路退回警告 + 二次确认（确认按钮再走 ElMessageBox.confirm） -->
    <el-dialog v-model="cancelVisible" title="取消视频加热订单" width="520px">
      <el-form label-width="110px">
        <el-form-item label="订单号"><span class="mono">{{ current?.orderNo }}</span></el-form-item>
        <el-form-item label="商家">{{ current?.shopName || '—' }}</el-form-item>
        <el-form-item label="取消原因" required>
          <el-input
            v-model="cancelNote" type="textarea" :rows="3" maxlength="128" show-word-limit
            placeholder="请填写取消原因（至少 4 个字）"
          />
        </el-form-item>
      </el-form>
      <el-alert
        class="notice-alert" type="warning" :closable="false" show-icon
        title="已支付订单取消后会停止视频加权，并把本次支付的爱心值按原支付桶（公益积分 / 可兑爱心值）原路退回；未支付订单直接关闭。取消后不可恢复。"
      />
      <template #footer>
        <el-button @click="cancelVisible = false">返回</el-button>
        <el-button type="danger" :loading="cancelling" @click="submitCancel">确认取消</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.notice {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);
  font-size: var(--fs-sm);
  color: var(--ink-2);

  strong { color: var(--ink); font-weight: var(--fw-bold); }
}
.tool-row { border-bottom: 1px solid var(--line); }
.w-search { width: 260px; }
.order-table :deep(th.el-table__cell) { background: var(--bg) !important; }
.mono { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: var(--fs-sm); }
.sub { margin-top: 3px; font-size: var(--fs-xs); color: var(--ink-3); }
.effect {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  font-size: var(--fs-xs);
  color: var(--ink-2);
  b { color: var(--ink); font-weight: var(--fw-bold); }
}
.fail-reason {
  margin-top: 4px;
  color: var(--red);
  font-size: var(--fs-xs);
}
.notice-alert { margin-top: 4px; }
</style>
