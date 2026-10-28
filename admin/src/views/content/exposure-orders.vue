<script setup lang="ts">
/**
 * 曝光位订单：农户购买故事流推荐位的审核与效果。
 *
 * 口径：支付后进入「待审核」；通过=上刊，驳回必须写原因；到期自动下刊（状态显示为已结束）。
 */
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { exposureApi, type ExposureOrderItem } from '@/api/content'
import { PERM } from '@/config/constants'
import PanelCard from '@/components/PanelCard.vue'

const loading = ref(false)
const list = ref<ExposureOrderItem[]>([])
const total = ref(0)
const query = reactive({ status: 'all', pageNum: 1, pageSize: 20 })

const TABS = [
  { key: 'all', name: '全部' },
  { key: '1', name: '待审核' },
  { key: '2', name: '投放中' },
  { key: '3', name: '已驳回' },
]

const auditDialog = reactive({
  visible: false,
  saving: false,
  pass: true,
  note: '',
  row: null as ExposureOrderItem | null,
})

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await exposureApi.orders({ ...query })
    list.value = res.list
    total.value = res.total
  } finally {
    loading.value = false
  }
}

onMounted(load)

function onTab(key: string): void {
  query.status = key
  query.pageNum = 1
  load()
}

function statusTone(s: number): 'success' | 'warning' | 'danger' | 'info' {
  if (s === 2) return 'success'
  if (s === 1) return 'warning'
  if (s === 3) return 'danger'
  return 'info'
}

function openAudit(row: ExposureOrderItem, pass: boolean): void {
  auditDialog.row = row
  auditDialog.pass = pass
  auditDialog.note = ''
  auditDialog.visible = true
}

async function submitAudit(): Promise<void> {
  const row = auditDialog.row
  if (!row) return
  if (!auditDialog.pass && auditDialog.note.trim().length < 4) {
    ElMessage.warning('驳回必须填写原因（至少 4 个字）')
    return
  }
  auditDialog.saving = true
  try {
    await exposureApi.auditOrder({ id: row.id, pass: auditDialog.pass, note: auditDialog.note.trim() })
    ElMessage.success(auditDialog.pass ? '已通过，按期上刊' : '已驳回')
    auditDialog.visible = false
    load()
  } finally {
    auditDialog.saving = false
  }
}

async function onCopy(orderNo: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(orderNo)
    ElMessage.success('订单号已复制')
  } catch {
    ElMessage.warning('复制失败，请手动选择')
  }
}

async function onExpireTip(row: ExposureOrderItem): Promise<void> {
  await ElMessageBox.alert(
    `档期 ${row.startText} ~ ${row.endText}；到期后自动下刊，无需手动操作。`,
    '投放说明',
    { confirmButtonText: '知道了' }
  )
}
</script>

<template>
  <div class="page">
    <PanelCard title="曝光位订单" subtitle="农户按天/周/月购买故事流推荐位；支付后需审核素材">
      <div class="toolbar">
        <div class="tabs">
          <span
            v-for="t in TABS"
            :key="t.key"
            class="tab"
            :class="{ on: query.status === t.key }"
            @click="onTab(t.key)"
          >{{ t.name }}</span>
        </div>
        <el-button @click="load">刷新</el-button>
      </div>

      <el-table v-loading="loading" :data="list" class="table">
        <template #empty>
          <el-empty description="还没有农户购买曝光位；农户在小程序「农户中心 → 曝光位推广」下单后会出现在这里" :image-size="70" />
        </template>
        <el-table-column label="订单 / 农户" min-width="200">
          <template #default="{ row }">
            <div class="order-no" @click="onCopy(row.orderNo)">{{ row.orderNo }}</div>
            <div class="shop">{{ row.shopName || '—' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="推荐位" width="150">
          <template #default="{ row }">
            <div>{{ row.slotName || ('第 ' + row.slot + ' 位') }}</div>
            <div class="sub">{{ row.cycleText }} · ¥{{ row.amountText }}</div>
          </template>
        </el-table-column>
        <el-table-column label="素材" min-width="200">
          <template #default="{ row }">
            <div class="material">
              <img v-if="row.image" :src="row.image" class="thumb" alt="" />
              <div>
                <div class="title">{{ row.title }}</div>
                <div class="sub">商品 ID {{ row.goodsId || '—' }}</div>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="档期" min-width="170">
          <template #default="{ row }">
            <div>{{ row.startText }} ~ {{ row.endText }}</div>
            <div class="sub">{{ row.payTimeText ? '支付于 ' + row.payTimeText : '未支付' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="statusTone(row.status)" effect="plain" size="small">{{ row.statusText }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="效果" width="120">
          <template #default="{ row }">
            <div>{{ row.viewCount }} 曝光</div>
            <div class="sub">{{ row.clickCount }} 点击 · {{ row.ctr === null ? '—' : row.ctr + '%' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="170" fixed="right">
          <template #default="{ row }">
            <template v-if="row.status === 1">
              <el-button v-perm="PERM.CONTENT_EXPOSURE_EDIT" link type="primary" @click="openAudit(row, true)">通过</el-button>
              <el-button v-perm="PERM.CONTENT_EXPOSURE_EDIT" link type="danger" @click="openAudit(row, false)">驳回</el-button>
            </template>
            <el-button v-else link @click="onExpireTip(row)">档期说明</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div v-if="total > query.pageSize" class="pager">
        <el-pagination
          v-model:current-page="query.pageNum"
          :page-size="query.pageSize"
          :total="total"
          layout="prev, pager, next"
          @current-change="load"
        />
      </div>
    </PanelCard>

    <el-dialog v-model="auditDialog.visible" :title="auditDialog.pass ? '通过并上刊' : '驳回订单'" width="460px">
      <div class="audit-summary">
        <div>{{ auditDialog.row?.shopName }} · {{ auditDialog.row?.slotName }}</div>
        <div class="sub">{{ auditDialog.row?.startText }} ~ {{ auditDialog.row?.endText }} · ¥{{ auditDialog.row?.amountText }}</div>
      </div>
      <el-input
        v-model="auditDialog.note"
        type="textarea"
        :rows="3"
        maxlength="100"
        show-word-limit
        :placeholder="auditDialog.pass ? '备注（选填）' : '请填写驳回原因，至少 4 个字'"
      />
      <template #footer>
        <el-button @click="auditDialog.visible = false">取消</el-button>
        <el-button :type="auditDialog.pass ? 'primary' : 'danger'" :loading="auditDialog.saving" @click="submitAudit">
          {{ auditDialog.pass ? '确认通过' : '确认驳回' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.tabs {
  display: flex;
  gap: 6px;
}
.tab {
  padding: 6px 14px;
  border-radius: 999px;
  font-size: 13px;
  color: var(--ink-2);
  cursor: pointer;
  background: var(--paper-2);
}
.tab.on {
  color: #fff;
  background: #2e6b4a;
}
.order-no {
  font-family: var(--mono, monospace);
  font-size: 13px;
  cursor: copy;
}
.shop {
  margin-top: 2px;
  font-size: 13px;
  color: var(--ink-2);
}
.sub {
  margin-top: 2px;
  font-size: 12px;
  color: var(--ink-3);
}
.material {
  display: flex;
  align-items: center;
  gap: 10px;
}
.thumb {
  width: 44px;
  height: 44px;
  border-radius: 8px;
  object-fit: cover;
  flex-shrink: 0;
}
.title {
  font-size: 13px;
}
.audit-summary {
  margin-bottom: 12px;
  font-size: 14px;
}
.pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}
</style>
