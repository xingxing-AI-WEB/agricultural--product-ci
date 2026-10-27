<script setup lang="ts">
/**
 * 履约管理（批次 4 · 全国快递）
 *
 * 2026-10-27 拍板：自提整条链路删除，配送商品一律全国发快递。
 * 复用订单 0–6 状态机：1 待接单 →（接单即发货，必填快递公司 + 运单号）→ 2 待收货 → 3 已完成。
 * 不存在「先接单、后补单号」的两步流程 —— 接单和发货是同一个动作。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { fulfillApi, type FulfillOrderItem } from '@/api/community'
import { PERM } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'

const loading = ref(false)
const list = ref<FulfillOrderItem[]>([])
const summary = ref<Awaited<ReturnType<typeof fulfillApi.summary>> | null>(null)

const typeFilter = ref('all')
const statusFilter = ref('all')
const shopFilter = ref<number | ''>('')

const typeTabs = [
  { key: 'all', name: '全部方式' },
  { key: '2', name: '全国快递' },
]

const statusTabs = [
  { key: 'all', name: '全部状态' },
  { key: '1', name: '待接单' },
  { key: '2', name: '待收货' },
  { key: '3', name: '已完成' },
]

/** 状态色（复用订单状态：1 待接单 / 2 待收货 / 3 已完成） */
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

async function loadSummary(): Promise<void> {
  summary.value = await fulfillApi.summary()
}

function load(): void {
  loadOrders()
  loadSummary()
}

/* ---------------- 接单即发货（expressCompany / expressNo 双必填） ---------------- */

const SHIP_DIALOG_TITLE = '接单发货'

/** 常见快递公司建议值（可自由输入，不限于此表） */
const EXPRESS_COMPANY_SUGGESTIONS = ['中通快递', '圆通速递', '韵达快递', '申通快递', '极兔速递', '顺丰速运', '京东物流', '邮政快递包裹']

const shipDialog = reactive({
  visible: false,
  orderNo: '',
  saving: false,
})
const shipFormRef = ref<FormInstance>()
const shipForm = reactive({
  expressCompany: '',
  expressNo: '',
})
const shipRules: FormRules = {
  expressCompany: [{ required: true, message: '请填写快递公司', trigger: 'blur' }],
  expressNo: [
    { required: true, message: '请填写快递运单号', trigger: 'blur' },
    { max: 64, message: '运单号过长（64 位以内）', trigger: 'blur' },
  ],
}

function onAccept(row: FulfillOrderItem): void {
  shipDialog.orderNo = row.orderNo
  shipDialog.visible = true
  shipForm.expressCompany = ''
  shipForm.expressNo = ''
  shipFormRef.value?.clearValidate()
}

async function onShipSubmit(): Promise<void> {
  const valid = await shipFormRef.value?.validate().catch(() => false)
  if (!valid) return
  shipDialog.saving = true
  try {
    // 40002（缺参）/ 40901（状态已变）/ 40006（非快递单）由 request 层统一弹错误消息
    await fulfillApi.accept({
      orderNo: shipDialog.orderNo,
      expressCompany: shipForm.expressCompany.trim(),
      expressNo: shipForm.expressNo.trim(),
    })
    ElMessage.success(`订单 ${shipDialog.orderNo} 已发货，买家已收到发货通知`)
    shipDialog.visible = false
    load()
  } finally {
    shipDialog.saving = false
  }
}

/** 顶部概览卡片点击 → 直接切到对应筛选 */
function quickFilter(status: string, type = 'all'): void {
  statusFilter.value = status
  typeFilter.value = type
  load()
}

/** 包邮门槛文案 */
function freeDeliveryText(fen: number): string {
  return fen > 0 ? `满 ${fen2yuan(fen)} 包邮` : '不包邮'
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
      <div class="kpi kpi-blue" @click="quickFilter('2')">
        <div class="kpi-v">{{ summary?.deliveryPending ?? 0 }}</div>
        <div class="kpi-k">待收货</div>
      </div>
      <div class="kpi kpi-green" @click="quickFilter('3')">
        <div class="kpi-v">{{ summary?.deliveryDoneToday ?? 0 }}</div>
        <div class="kpi-k">今日完成</div>
      </div>
      <div class="kpi">
        <div class="kpi-v"><i>¥</i>{{ fen2yuan(summary?.todayAmountFen ?? 0) }}</div>
        <div class="kpi-k">今日已完成金额</div>
      </div>
      <div class="kpi">
        <div class="kpi-v">{{ summary?.todayCount ?? 0 }}</div>
        <div class="kpi-k">今日新订单</div>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <div class="spacer" />
        <el-select v-model="shopFilter" placeholder="全部门店" clearable style="width: 180px" @change="load">
          <el-option v-for="s in shopOptions" :key="s.value" :label="s.label" :value="s.value" />
        </el-select>
        <FilterTabs v-model="typeFilter" :options="typeTabs" @update:model-value="loadOrders" />
        <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="loadOrders" />
      </div>

      <el-table v-loading="loading" :data="list" empty-text="暂无履约订单" style="width: 100%">
        <el-table-column label="订单号" min-width="170" prop="orderNo" />
        <el-table-column label="门店" min-width="150" prop="shopName" show-overflow-tooltip />
        <el-table-column label="履约方式" min-width="110">
          <template #default="{ row }">
            <el-tag :type="row.fulfillType === 2 ? 'warning' : 'info'" size="small" effect="light">
              {{ row.fulfillType === 2 ? '全国快递' : row.fulfillType === 1 ? '到店自提（历史订单）' : row.fulfillTypeName }}
            </el-tag>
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
        <el-table-column label="操作" min-width="110" fixed="right">
          <template #default="{ row }">
            <el-button
              v-if="row.status === 1 && row.fulfillType === 2"
              v-perm="PERM.FULFILL_ACCEPT"
              link
              type="primary"
              @click="onAccept(row)"
            >
              接单发货
            </el-button>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <!-- 门店履约能力 -->
    <PanelCard title="门店履约能力" class="mt">
      <el-table :data="summary?.shops ?? []" size="small" empty-text="暂无门店" style="width: 100%">
        <el-table-column label="门店" min-width="160" prop="shopName" />
        <el-table-column label="快递配送" width="90">
          <template #default="{ row }">
            <el-tag :type="row.deliveryEnabled ? 'warning' : 'info'" size="small" effect="light">
              {{ row.deliveryEnabled ? '开启' : '关闭' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="快递费" min-width="100" prop="deliveryFeeText" />
        <el-table-column label="包邮门槛" min-width="120">
          <template #default="{ row }">
            <span :class="row.freeDeliveryFen > 0 ? '' : 'text-dim'">{{ freeDeliveryText(row.freeDeliveryFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="起送额" min-width="100">
          <template #default="{ row }">
            <span v-if="row.minOrderFen > 0"><i>¥</i>{{ fen2yuan(row.minOrderFen) }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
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

    <!-- 接单发货弹窗：接单即发货，快递公司 + 运单号必填 -->
    <el-dialog v-model="shipDialog.visible" :title="SHIP_DIALOG_TITLE" width="440px" :close-on-click-modal="false">
      <div class="ship-tip">
        接单即发货并通知买家，<b>快递公司与运单号提交后不可修改</b>；请核对无误后再提交。
      </div>
      <el-form ref="shipFormRef" :model="shipForm" :rules="shipRules" label-width="88px">
        <el-form-item label="订单号">
          <span class="ship-order-no">{{ shipDialog.orderNo }}</span>
        </el-form-item>
        <el-form-item label="快递公司" prop="expressCompany">
          <el-select
            v-model="shipForm.expressCompany"
            filterable
            allow-create
            default-first-option
            placeholder="选择或输入快递公司"
            style="width: 100%"
          >
            <el-option v-for="c in EXPRESS_COMPANY_SUGGESTIONS" :key="c" :label="c" :value="c" />
          </el-select>
        </el-form-item>
        <el-form-item label="运单号" prop="expressNo">
          <el-input
            v-model.trim="shipForm.expressNo"
            placeholder="快递运单号"
            maxlength="64"
            @keyup.enter="onShipSubmit"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="shipDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="shipDialog.saving" @click="onShipSubmit">确认发货</el-button>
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

.ship-tip {
  margin-bottom: 14px;
  padding: 10px 12px;
  background: #fdf6ec;
  border: 1px solid #f0d9be;
  border-radius: 8px;
  color: #7a4a16;
  font-size: 12px;
  line-height: 1.6;
}

.ship-order-no {
  font-family: 'DIN Alternate', 'SF Mono', monospace;
  font-weight: 600;
}
</style>
