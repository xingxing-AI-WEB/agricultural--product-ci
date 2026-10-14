<script setup lang="ts">
/**
 * v0.4 社区电商 · 履约管理（到店自提 / 商家配送）
 *
 * 全部订单均为社区履约单：自提（接单→生成自提码→核销）、
 * 商家配送（接单即发货→用户确认收货）。旧的快递发货路径已移除。
 */
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  fulfillApi,
  type FulfillOrderItem,
  type FulfillSummary,
  type PickupRecordItem,
} from '@/api/community'
import { PERM } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'

const tab = ref('orders')
const loading = ref(false)
const list = ref<FulfillOrderItem[]>([])
const records = ref<PickupRecordItem[]>([])
const summary = ref<FulfillSummary | null>(null)

const typeFilter = ref('all')
const statusFilter = ref('all')
const shopFilter = ref<number | ''>('')
const pickupCodeInput = ref('')

const tabs = [
  { key: 'orders', name: '履约订单' },
  { key: 'records', name: '核销台账' },
]

const typeTabs = [
  { key: 'all', name: '全部方式' },
  { key: '1', name: '到店自提' },
  { key: '2', name: '商家配送' },
]

const statusTabs = [
  { key: 'all', name: '全部状态' },
  { key: '1', name: '待接单' },
  { key: '2', name: '待取货 / 待收货' },
  { key: '3', name: '已完成' },
]

/** 状态文案随履约方式不同，用服务端返回的 statusText，此处仅做兜底 */
function statusTone(status: number): 'o' | 'b' | 'g' | 'n' {
  if (status === 1) return 'o'
  if (status === 2) return 'b'
  if (status === 3) return 'g'
  return 'n'
}

const shopOptions = computed(() =>
  (summary.value?.shops ?? []).map((s) => ({ value: s.shopId, label: s.shopName })),
)

async function loadOrders(): Promise<void> {
  loading.value = true
  try {
    const res = await fulfillApi.orders({
      shopId: shopFilter.value === '' ? '' : shopFilter.value,
      fulfillType: typeFilter.value === 'all' ? '' : typeFilter.value,
      status: statusFilter.value === 'all' ? '' : statusFilter.value,
      pageNum: 1,
      pageSize: 20,
    })
    list.value = res.list
  } finally {
    loading.value = false
  }
}

async function loadRecords(): Promise<void> {
  loading.value = true
  try {
    const res = await fulfillApi.pickupRecords({
      shopId: shopFilter.value === '' ? '' : shopFilter.value,
      pageNum: 1,
      pageSize: 20,
    })
    records.value = res.list
  } finally {
    loading.value = false
  }
}

async function loadSummary(): Promise<void> {
  summary.value = await fulfillApi.summary()
}

function load(): void {
  if (tab.value === 'orders') loadOrders()
  else loadRecords()
  loadSummary()
}

async function onAccept(row: FulfillOrderItem): Promise<void> {
  const isPickup = row.fulfillType === 1
  await fulfillApi.accept(row.orderNo)
  ElMessage.success(isPickup ? '已接单，自提码已生成' : '已接单，开始配送')
  load()
}

/** 自提核销：优先扫自提码（店员场景），无码时可回退到订单号 */
async function onVerify(row: FulfillOrderItem): Promise<void> {
  let code = row.pickupCode
  if (!code) {
    const { value } = await ElMessageBox.prompt('请输入用户出示的 6 位自提码', '自提核销', {
      confirmButtonText: '核销',
      cancelButtonText: '取消',
      inputPattern: /^\d{6}$/,
      inputErrorMessage: '自提码为 6 位数字',
    })
    code = value
  }
  const res = await fulfillApi.verify({ pickupCode: code })
  ElMessage.success(`核销成功，订单 ${res.orderNo} 已完成`)
  load()
}

/** 顶栏按自提码核销（店员扫码场景） */
async function onVerifyByCode(): Promise<void> {
  const code = String(pickupCodeInput.value || '').trim()
  if (!/^\d{6}$/.test(code)) {
    ElMessage.warning('自提码为 6 位数字')
    return
  }
  const res = await fulfillApi.verify({ pickupCode: code })
  ElMessage.success(`核销成功，订单 ${res.orderNo} 已完成`)
  pickupCodeInput.value = ''
  load()
}

/** 顶部概览卡片点击 → 直接切到对应筛选 */
function quickFilter(status: string, type = 'all'): void {
  tab.value = 'orders'
  statusFilter.value = status
  typeFilter.value = type
  load()
}

onMounted(load)
</script>

<template>
  <div class="page">
    <!-- 履约概览 -->
    <div class="kpi-row">
      <div class="kpi kpi-warn" @click="quickFilter('1')">
        <div class="kpi-v">{{ summary?.pendingAccept ?? 0 }}</div>
        <div class="kpi-k">待接单</div>
      </div>
      <div class="kpi kpi-blue" @click="quickFilter('2', '1')">
        <div class="kpi-v">{{ summary?.pickupPending ?? 0 }}</div>
        <div class="kpi-k">待取货</div>
      </div>
      <div class="kpi kpi-blue" @click="quickFilter('2', '2')">
        <div class="kpi-v">{{ summary?.deliveryPending ?? 0 }}</div>
        <div class="kpi-k">待收货</div>
      </div>
      <div class="kpi kpi-green" @click="quickFilter('3')">
        <div class="kpi-v">{{ summary?.pickupDoneToday ?? 0 }}</div>
        <div class="kpi-k">今日自提完成</div>
      </div>
      <div class="kpi kpi-green" @click="quickFilter('3')">
        <div class="kpi-v">{{ summary?.deliveryDoneToday ?? 0 }}</div>
        <div class="kpi-k">今日配送完成</div>
      </div>
      <div class="kpi">
        <div class="kpi-v"><i>¥</i>{{ fen2yuan(summary?.todayAmountFen ?? 0) }}</div>
        <div class="kpi-k">今日已完成金额</div>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="tab" :options="tabs" @update:model-value="load" />
        <div class="spacer" />
        <el-select v-model="shopFilter" placeholder="全部门店" clearable style="width: 180px" @change="load">
          <el-option v-for="s in shopOptions" :key="s.value" :label="s.label" :value="s.value" />
        </el-select>
        <template v-if="tab === 'orders'">
          <FilterTabs v-model="typeFilter" :options="typeTabs" @update:model-value="loadOrders" />
          <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="loadOrders" />
        </template>
      </div>

      <!-- 履约订单 -->
      <el-table v-if="tab === 'orders'" v-loading="loading" :data="list" empty-text="暂无履约订单" style="width: 100%">
        <el-table-column label="订单号" min-width="170" prop="orderNo" />
        <el-table-column label="门店" min-width="150" prop="shopName" show-overflow-tooltip />
        <el-table-column label="履约方式" min-width="100">
          <template #default="{ row }">
            <el-tag :type="row.fulfillType === 1 ? 'success' : 'warning'" size="small" effect="light">
              {{ row.fulfillTypeName }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="自提码" min-width="100">
          <template #default="{ row }">
            <span v-if="row.pickupCode" class="code">{{ row.pickupCode }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="距离" min-width="90">
          <template #default="{ row }">
            <span v-if="row.distanceM > 0">{{ (row.distanceM / 1000).toFixed(1) }}km</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="商品" min-width="180" prop="goodsText" show-overflow-tooltip />
        <el-table-column label="实付" min-width="110">
          <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.payAmountFen) }}</span></template>
        </el-table-column>
        <el-table-column label="状态" min-width="110">
          <template #default="{ row }">
            <StatusBadge :tone="statusTone(row.status)" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="下单时间" min-width="160" prop="createTime" />
        <el-table-column label="操作" min-width="150" fixed="right">
          <template #default="{ row }">
            <el-button
              v-if="row.status === 1"
              v-perm="PERM.FULFILL_ACCEPT"
              link
              type="primary"
              @click="onAccept(row)"
            >
              接单
            </el-button>
            <el-button
              v-if="row.fulfillType === 1 && row.status === 2"
              v-perm="PERM.FULFILL_VERIFY"
              link
              type="success"
              @click="onVerify(row)"
            >
              核销
            </el-button>
            <span v-if="row.status !== 1 && !(row.fulfillType === 1 && row.status === 2)" class="text-dim">—</span>
          </template>
        </el-table-column>
      </el-table>

      <!-- 核销台账 -->
      <template v-else>
        <div class="verify-bar">
          <el-input
            v-model="pickupCodeInput"
            placeholder="输入 6 位自提码直接核销"
            maxlength="6"
            style="width: 220px"
            @keyup.enter="onVerifyByCode"
          />
          <el-button v-perm="PERM.FULFILL_VERIFY" type="primary" @click="onVerifyByCode">核销</el-button>
          <span class="tip">自提码一次性，核销后订单即完成并计提分销佣金</span>
        </div>
        <el-table v-loading="loading" :data="records" empty-text="暂无核销记录" style="width: 100%">
          <el-table-column label="自提码" min-width="100">
            <template #default="{ row }"><span class="code">{{ row.pickupCode }}</span></template>
          </el-table-column>
          <el-table-column label="订单号" min-width="170" prop="orderNo" />
          <el-table-column label="门店" min-width="150" prop="shopName" show-overflow-tooltip />
          <el-table-column label="商品金额" min-width="110">
            <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.goodsAmountFen) }}</span></template>
          </el-table-column>
          <el-table-column label="核销人" min-width="120" prop="verifyAdminName" />
          <el-table-column label="核销时间" min-width="170" prop="verifyTimeText" />
          <el-table-column label="状态" min-width="100">
            <template #default="{ row }"><StatusBadge tone="g" :text="row.statusText" /></template>
          </el-table-column>
        </el-table>
      </template>
    </PanelCard>

    <!-- 门店履约能力 -->
    <PanelCard title="门店履约能力" class="mt">
      <el-table :data="summary?.shops ?? []" size="small" empty-text="暂无门店" style="width: 100%">
        <el-table-column label="门店" min-width="160" prop="shopName" />
        <el-table-column label="自提" width="80">
          <template #default="{ row }">
            <el-tag :type="row.pickupEnabled ? 'success' : 'info'" size="small" effect="light">
              {{ row.pickupEnabled ? '支持' : '不支持' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="配送" width="80">
          <template #default="{ row }">
            <el-tag :type="row.deliveryEnabled ? 'warning' : 'info'" size="small" effect="light">
              {{ row.deliveryEnabled ? '支持' : '不支持' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="配送范围" min-width="110" prop="deliveryRangeText" />
        <el-table-column label="配送费" min-width="100" prop="deliveryFeeText" />
        <el-table-column label="累计订单" min-width="100" prop="total" />
        <el-table-column label="待接单" min-width="100">
          <template #default="{ row }">
            <span :class="row.pendingAccept ? 'warn-text' : 'text-dim'">{{ row.pendingAccept || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="今日完成" min-width="100" prop="doneToday" />
        <el-table-column label="累计完成额" min-width="120">
          <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.amountFen) }}</span></template>
        </el-table-column>
      </el-table>
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.kpi-row {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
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
}

.kpi-v {
  font-size: 24px;
  font-weight: 600;
  line-height: 1.2;

  i {
    font-size: 14px;
    font-style: normal;
    margin-right: 2px;
  }
}

.kpi-k {
  margin-top: 4px;
  font-size: 12px;
  color: var(--ink-3);
}

.kpi-warn .kpi-v {
  color: var(--amber, #c96a20);
}
.kpi-blue .kpi-v {
  color: var(--green-700, #2e6b4a);
}
.kpi-green .kpi-v {
  color: var(--green-600, #3d8f5f);
}

.verify-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);

  .tip {
    font-size: 12px;
    color: var(--ink-3);
  }
}

.code {
  font-family: 'DIN Alternate', 'SF Mono', monospace;
  font-weight: 600;
  letter-spacing: 1px;
}

.mt {
  margin-top: 12px;
}

.warn-text {
  color: var(--amber, #c96a20);
  font-weight: 600;
}

.text-dim {
  color: var(--ink-3);
}
</style>
