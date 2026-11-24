<script setup lang="ts">
/**
 * 发货与收货（全国快递）
 *
 * 2026-10-27 拍板：自提整条链路删除，配送商品一律全国发快递。
 * 复用订单 0–6 状态机：1 待发货 →（填写快递公司 + 运单号）→ 2 待收货 → 3 已完成。
 * 不存在「先接单、后补单号」的两步流程 —— 接单和发货是同一个动作。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { fulfillApi, type FulfillOrderItem } from '@/api/community'
import { orderApi } from '@/api/order'
import { PERM } from '@/config/constants'
import { useUserStore } from '@/store/user'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const user = useUserStore()
const route = useRoute()
/** 商家只有一家店：店铺筛选、店铺履约能力表都没有意义 */
const isMerchant = computed(() => user.isMerchant)
/**
 * 谁能录运单：
 *   - 商家账号：只能发自己店里的单（服务端 ownsOrder 兜底）
 *   - 平台运营：只读协调，不能代商家发货
 */
const canShip = computed(() => isMerchant.value && user.hasPerm(PERM.FULFILL_ACCEPT))

const loading = ref(false)
const list = ref<FulfillOrderItem[]>([])
const summary = ref<Awaited<ReturnType<typeof fulfillApi.summary>> | null>(null)
const pageNum = ref(1)
const total = ref(0)

/**
 * 商家默认只看「全国快递」：自提链路已下线，库里只剩历史到店自提单，
 * 商家对它们没有任何动作，混在列表里只会让人以为「有一堆单发不出去」。
 * 运营端保留「全部方式」，因为要查历史。
 */
const typeFilter = ref(isMerchant.value ? '2' : 'all')
const statusFilter = ref('all')
const shopFilter = ref<number | ''>('')

const typeTabs = [
  { key: 'all', name: '全部方式' },
  { key: '2', name: '快递配送' },
]

const statusTabs = [
  { key: 'all', name: '全部状态' },
  { key: '1', name: '待发货' },
  { key: '2', name: '待收货' },
  { key: '3', name: '已完成' },
  { key: '5', name: '售后中' },
  { key: '6', name: '已退款' },
]

/** 状态色（复用订单状态：1 待接单 / 2 待收货 / 3 已完成 / 5 售后中 / 6 已退款） */
function statusTone(status: number): 'o' | 'b' | 'g' | 'r' | 'n' {
  if (status === 1) return 'o'
  if (status === 2) return 'b'
  if (status === 3) return 'g'
  if (status === 5) return 'r'
  return 'n'
}

const shopOptions = computed(() =>
  (summary.value?.shops ?? []).map((s) => ({ value: s.shopId, label: s.shopName })),
)

const loadGuard = createLoadGuard()

async function loadOrders(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await fulfillApi.orders({
      shopId: shopFilter.value === '' ? '' : shopFilter.value,
      fulfillType: typeFilter.value === 'all' ? '' : typeFilter.value,
      status: statusFilter.value === 'all' ? '' : statusFilter.value,
      pageNum: pageNum.value,
      pageSize: 20,
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

async function loadSummary(): Promise<void> {
  summary.value = await fulfillApi.summary()
}

function load(): Promise<void> {
  // 聚合器必须返回 Promise，否则两个子加载的异常会变成未捕获的 rejection
  return Promise.all([loadOrders(), loadSummary()]).then(() => undefined)
}

/* ---------------- 接单即发货（expressCompany / expressNo 双必填） ---------------- */

const shipDialogTitle = '商家发货'

/** 已支持物流真实查询的承运商；新增承运商时同步维护 providerCode。 */
const EXPRESS_COMPANY_SUGGESTIONS = ['中通快递', '圆通速递', '韵达快递', '申通快递', '极兔速递', '顺丰速运', '京东物流', '邮政快递包裹']

const shipDialog = reactive({
  visible: false,
  orderNo: '',
  saving: false,
  /* 发货要打面单，必须看到真实收件信息；列表行里已按权限下发 */
  receiverName: '',
  receiverPhone: '',
  receiverAddress: '',
  remark: '',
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
    { pattern: /^[A-Za-z0-9 ]{6,64}$/, message: '运单号至少 6 位，只能包含字母、数字和空格', trigger: 'blur' },
  ],
}

function onAccept(row: FulfillOrderItem): void {
  shipDialog.orderNo = row.orderNo
  shipDialog.receiverName = row.receiverName ?? ''
  shipDialog.receiverPhone = row.receiverPhone ?? ''
  shipDialog.receiverAddress = row.receiverAddress ?? ''
  shipDialog.remark = row.remark ?? ''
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

/** 顶部概览卡片点击 → 直接切到对应筛选（筛选变化时回到第一页） */
function onFilterChange(): void {
  pageNum.value = 1
  loadOrders()
}

/** 顶部概览卡片点击 → 切状态筛选（保留当前履约方式筛选，回到第一页） */
function quickFilter(status: string): void {
  statusFilter.value = status
  pageNum.value = 1
  load()
}

/** 包邮门槛文案 */
function freeDeliveryText(fen: number): string {
  return fen > 0 ? `满 ${fen2yuan(fen)} 包邮` : '不包邮'
}

/* ---------------- 售后处理（仅退款：买家在小程序申请 → status 5） ---------------- */

const afterDialog = reactive({
  visible: false,
  loading: false,
  saving: false,
  orderNo: '',
  refundReason: '',
  refundRemark: '',
  payAmountFen: 0,
})
const afterForm = reactive({
  result: 'agree' as 'agree' | 'reject',
  remark: '',
})

async function openAfterSale(row: FulfillOrderItem): Promise<void> {
  afterDialog.orderNo = row.orderNo
  afterDialog.refundReason = ''
  afterDialog.refundRemark = ''
  afterDialog.payAmountFen = 0
  afterDialog.visible = true
  afterDialog.loading = true
  afterForm.result = 'agree'
  afterForm.remark = ''
  try {
    const d = await orderApi.detail(row.orderNo)
    afterDialog.refundReason = d.refundReason
    afterDialog.refundRemark = d.refundRemark
    afterDialog.payAmountFen = d.payAmountFen
  } finally {
    afterDialog.loading = false
  }
}

async function submitAfterSale(): Promise<void> {
  if (afterForm.result === 'reject' && !afterForm.remark.trim()) {
    ElMessage.warning('驳回时请填写驳回原因，买家能看到')
    return
  }
  afterDialog.saving = true
  try {
    await orderApi.handleAfterSale({
      orderNo: afterDialog.orderNo,
      result: afterForm.result,
      remark: afterForm.remark.trim(),
    })
    ElMessage.success(afterForm.result === 'agree' ? '已同意退款，款项将原路退回买家' : '已驳回售后申请，买家会收到通知')
    afterDialog.visible = false
    load()
  } finally {
    afterDialog.saving = false
  }
}

onMounted(() => {
  // 工作台「售后待处理」等入口会带 ?status=5 深链进来，直接落到对应 Tab
  const st = String(route.query.status ?? '')
  if (st && statusTabs.some((t) => t.key === st)) statusFilter.value = st
  runLoad(load)
})
</script>

<template>
  <div class="page">
    <!-- 履约概览 -->
    <div class="kpi-row">
      <div class="kpi kpi-warn" @click="quickFilter('1')">
        <div class="kpi-v">{{ summary?.pendingAccept ?? 0 }}</div>
        <div class="kpi-k">待发货</div>
      </div>
      <div class="kpi kpi-blue" @click="quickFilter('2')">
        <div class="kpi-v">{{ summary?.deliveryPending ?? 0 }}</div>
        <div class="kpi-k">待收货</div>
      </div>
      <div class="kpi kpi-green" @click="quickFilter('3')">
        <div class="kpi-v">{{ summary?.deliveryDoneToday ?? 0 }}</div>
        <div class="kpi-k">今日完成</div>
      </div>
      <div class="kpi kpi-red" @click="quickFilter('5')">
        <div class="kpi-v">{{ summary?.afterSale ?? 0 }}</div>
        <div class="kpi-k">售后待处理</div>
      </div>
      <div class="kpi">
        <div class="kpi-v">{{ formatAmountCompact(summary?.todayAmountFen ?? 0) }}</div>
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
        <el-select
          v-if="!isMerchant"
          v-model="shopFilter"
          placeholder="全部店铺"
          clearable
          style="width: 180px"
          @change="load"
        >
          <el-option v-for="s in shopOptions" :key="s.value" :label="s.label" :value="s.value" />
        </el-select>
        <FilterTabs v-model="typeFilter" :options="typeTabs" @update:model-value="onFilterChange" />
        <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="onFilterChange" />
      </div>

      <el-table v-loading="loading" :data="list" empty-text="暂无发货订单" style="width: 100%">
        <el-table-column label="订单号" min-width="170" prop="orderNo" />
        <el-table-column v-if="!isMerchant" label="店铺" min-width="150" prop="shopName" show-overflow-tooltip />
        <el-table-column label="收货方式" min-width="110">
          <template #default="{ row }">
            <el-tag :type="row.fulfillType === 2 ? 'warning' : 'info'" size="small" effect="light">
              {{ row.fulfillType === 2 ? '快递配送' : row.fulfillType === 1 ? '到店自提（历史订单）' : row.fulfillTypeName }}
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
              v-if="canShip && row.status === 1 && row.fulfillType === 2"
              v-perm="PERM.FULFILL_ACCEPT"
              link
              type="primary"
              @click="onAccept(row)"
            >
              商家发货
            </el-button>
            <span v-else-if="!isMerchant && row.status === 1 && row.fulfillType === 2" class="text-dim">
              待商家发货
            </span>
            <el-button
              v-else-if="row.status === 5"
              v-perm="PERM.ORDER_AFTERSALE"
              link
              type="danger"
              @click="openAfterSale(row)"
            >
              处理售后
            </el-button>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="20"
        unit="笔订单"
        @update:page-num="loadOrders"
      />
    </PanelCard>

    <!-- 店铺发货能力：平台视角才有意义（商家只有一家店，上面的 KPI 已经说完了） -->
    <PanelCard v-if="!isMerchant" title="店铺发货能力" class="mt">
      <el-table :data="summary?.shops ?? []" size="small" empty-text="暂无店铺" style="width: 100%">
        <el-table-column label="店铺" min-width="160" prop="shopName" />
        <el-table-column label="快递配送" width="90">
          <template #default="{ row }">
            <el-tag :type="row.deliveryEnabled ? 'warning' : 'info'" size="small" effect="light">
              {{ row.deliveryEnabled ? '开启' : '关闭' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="快递费" min-width="150">
          <template #default="{ row }">
            <span :class="row.deliveryFeeText === '暂停配送' ? 'text-dim' : ''">{{ row.deliveryFeeText }}</span>
            <el-tooltip
              v-if="row.fromTemplate"
              :content="`由运费模板「${row.templateName}」控制，按收货地区/重量计算`"
              placement="top"
            >
              <el-tag size="small" type="info" effect="plain" style="margin-left: 4px">模板</el-tag>
            </el-tooltip>
          </template>
        </el-table-column>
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
        <el-table-column label="待发货" min-width="100">
          <template #default="{ row }">
            <span :class="row.pendingAccept ? 'warn-text' : 'text-dim'">{{ row.pendingAccept || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="今日完成" min-width="100" prop="doneToday" />
        <el-table-column label="累计完成额" min-width="120">
          <template #default="{ row }"><span class="price">{{ formatAmountCompact(row.amountFen) }}</span></template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <!-- 商家发货弹窗：快递公司 + 运单号必填 -->
    <el-dialog v-model="shipDialog.visible" :title="shipDialogTitle" width="440px" :close-on-click-modal="false">
      <div class="ship-tip">
        接单即发货并通知买家，<b>快递公司与运单号提交后不可修改</b>；请核对无误后再提交。
      </div>
      <el-form ref="shipFormRef" :model="shipForm" :rules="shipRules" label-width="88px">
        <el-form-item label="订单号">
          <span class="ship-order-no">{{ shipDialog.orderNo }}</span>
        </el-form-item>
        <el-form-item v-if="shipDialog.receiverName" label="收件人">
          <div class="ship-receiver">
            <div>{{ shipDialog.receiverName }}　{{ shipDialog.receiverPhone }}</div>
            <div class="ship-addr">{{ shipDialog.receiverAddress }}</div>
          </div>
        </el-form-item>
        <el-form-item v-if="shipDialog.remark" label="买家备注">
          <span class="ship-remark">{{ shipDialog.remark }}</span>
        </el-form-item>
        <el-form-item label="快递公司" prop="expressCompany">
          <el-select
            v-model="shipForm.expressCompany"
            filterable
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
        <el-button type="primary" :loading="shipDialog.saving" @click="onShipSubmit">
          确认发货
        </el-button>
      </template>
    </el-dialog>

    <!-- 售后处理弹窗（仅退款，与运营端同一接口，归属校验在服务端） -->
    <el-dialog v-model="afterDialog.visible" title="售后处理（仅退款）" width="520px">
      <div v-loading="afterDialog.loading">
        <el-alert
          v-if="afterForm.result === 'agree'"
          type="warning"
          :closable="false"
          show-icon
          title="同意后整单原路退款，货款与佣金将自动回冲，不可撤销"
          style="margin-bottom: 14px"
        />
        <el-descriptions :column="1" border>
          <el-descriptions-item label="订单号">{{ afterDialog.orderNo }}</el-descriptions-item>
          <el-descriptions-item label="实付金额">{{ fen2yuan(afterDialog.payAmountFen) }} 元</el-descriptions-item>
          <el-descriptions-item label="售后原因">{{ afterDialog.refundReason || '-' }}</el-descriptions-item>
          <el-descriptions-item label="买家说明">{{ afterDialog.refundRemark || '-' }}</el-descriptions-item>
        </el-descriptions>
        <el-form label-width="90px" style="margin-top: 14px">
          <el-form-item label="处理结果">
            <el-radio-group v-model="afterForm.result">
              <el-radio value="agree">同意退款</el-radio>
              <el-radio value="reject">驳回申请</el-radio>
            </el-radio-group>
          </el-form-item>
          <el-form-item v-if="afterForm.result === 'reject'" label="驳回原因" required>
            <el-input v-model="afterForm.remark" type="textarea" :rows="2" placeholder="买家能在订单页看到驳回原因" maxlength="100" />
          </el-form-item>
        </el-form>
      </div>
      <template #footer>
        <el-button @click="afterDialog.visible = false">取消</el-button>
        <el-button :type="afterForm.result === 'agree' ? 'danger' : 'primary'" :loading="afterDialog.saving" @click="submitAfterSale">
          {{ afterForm.result === 'agree' ? '确认退款' : '确认驳回' }}
        </el-button>
      </template>
    </el-dialog>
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
.kpi-red .kpi-v {
  color: var(--red-600, #d64541);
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

/* 发货弹窗里的收件信息：商家要照着它打面单，所以要一眼可读 */
.ship-receiver {
  line-height: 1.6;
  color: var(--ink);
}

.ship-addr {
  font-size: 12px;
  color: var(--ink-2);
}

.ship-remark {
  color: var(--amber-700, #c96a20);
}
</style>
