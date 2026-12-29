<script setup lang="ts">
/**
 * 发货与收货（设计稿 A36，全国快递）
 *
 * 2026-10-27 拍板：自提整条链路删除，配送商品一律全国发快递。
 * 复用订单 0–6 状态机：1 待发货 →（填写快递公司 + 运单号）→ 2 待收货 → 3 已完成。
 * 不存在「先接单、后补单号」的两步流程 —— 接单和发货是同一个动作。
 *
 * 页面结构：页头 → 6 张 KPI（点击筛选）→ 工具栏 + 履约表 → 店铺发货能力（仅平台）；
 * 发货弹窗与售后审核弹窗（A38 共享组件）。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { fulfillApi, type FulfillOrderItem } from '@/api/community'
import { orderApi } from '@/api/order'
import { BIZ, PERM } from '@/config/constants'
import { useUserStore } from '@/store/user'
import { fen2yuan, fen2yuanThousands } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'
import KpiCard from '@/components/KpiCard.vue'
import AfterSaleDialog from '@/components/AfterSaleDialog.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const user = useUserStore()
const route = useRoute()
const router = useRouter()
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
/** 关键词：服务端按订单号模糊匹配（买家昵称检索暂无接口，见交付说明） */
const keyword = ref('')

const typeTabs = [
  { key: 'all', name: '全部' },
  { key: '2', name: '快递配送' },
]

const STATUS_TAB_KEYS = ['all', '1', '2', '3', '5', '6'] as const

const statusTabs = computed(() =>
  [
    { key: 'all', name: '全部' },
    { key: '1', name: '待发货' },
    { key: '2', name: '待收货' },
    { key: '3', name: '已完成' },
    { key: '5', name: '售后中' },
    { key: '6', name: '已退款' },
  ].map((t) => ({ ...t, count: tabCounts[t.key as (typeof STATUS_TAB_KEYS)[number]] })),
)

/* ---------------- 状态胶囊计数（与当前店铺/履约方式/关键词口径一致） ---------------- */
const tabCounts = reactive<Record<string, number>>({})
let countsSeq = 0

/** 服务端暂无计数接口：用 pageSize=1 轻量分页取 total（真实数据，不伪造） */
async function loadCounts(): Promise<void> {
  const my = ++countsSeq
  await Promise.all(
    STATUS_TAB_KEYS.map(async (key) => {
      try {
        const res = await fulfillApi.orders({
          shopId: shopFilter.value === '' ? '' : shopFilter.value,
          fulfillType: typeFilter.value === 'all' ? '' : typeFilter.value,
          orderNo: keyword.value.trim(),
          status: key === 'all' ? '' : key,
          pageNum: 1,
          pageSize: 1,
        })
        if (my === countsSeq) tabCounts[key] = res.total
      } catch {
        /* 计数失败不阻塞列表 */
      }
    }),
  )
}

/** 状态色（复用订单状态：1 待发货 / 2 待收货 / 3 已完成 / 5 售后中 / 6 已退款） */
function statusTone(status: number): 'o' | 'b' | 'g' | 'r' | 'n' {
  if (status === 1) return 'o'
  if (status === 2) return 'b'
  if (status === 3) return 'g'
  if (status === 5) return 'r'
  return 'n'
}

/**
 * 待发货超时（F6）：优先用服务端下发的 shipSla（按平台设置的「发货时效」计算），
 * 只有服务端没给（老接口/异常）时才回落到本地常量，保证页面不因缺字段而漏掉红标。
 */
function isOverdue(row: FulfillOrderItem): boolean {
  if (row.shipSla) return row.shipSla.overdue
  if (row.acceptOverdue !== undefined) return row.acceptOverdue
  if (row.status !== 1 || !row.payTime) return false
  return Date.now() - new Date(row.payTime).getTime() > BIZ.ACCEPT_TIMEOUT_MS
}

/** 临近超时（F6）：进入运营配置的提醒窗口但还没超时 */
function isNearDue(row: FulfillOrderItem): boolean {
  if (!row.shipSla) return false
  return row.shipSla.warn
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
      orderNo: keyword.value.trim(),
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
  fulfillTypeName: '',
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

async function onAccept(row: FulfillOrderItem): Promise<void> {
  shipDialog.orderNo = row.orderNo
  shipDialog.receiverName = row.receiverName ?? ''
  shipDialog.receiverPhone = row.receiverPhone ?? ''
  shipDialog.receiverAddress = row.receiverAddress ?? ''
  shipDialog.remark = row.remark ?? ''
  shipDialog.fulfillTypeName = row.fulfillTypeName || (row.fulfillType === 2 ? '快递配送' : '')
  shipDialog.visible = true
  shipForm.expressCompany = ''
  shipForm.expressNo = ''
  shipFormRef.value?.clearValidate()
  // 列表默认脱敏；发货弹窗按需取完整收件信息，服务端 order:contact:view + 操作日志
  if (!shipDialog.receiverPhone || String(shipDialog.receiverPhone).includes('*')) {
    try {
      const contact = await orderApi.contact(row.orderNo)
      shipDialog.receiverName = contact.receiverName ?? ''
      shipDialog.receiverPhone = contact.receiverPhone ?? ''
      shipDialog.receiverAddress = contact.receiverAddress ?? ''
    } catch {
      // 无权或失败时保留脱敏值，由请求层提示；不允许静默伪装成完整信息
    }
  }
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
    loadCounts()
  } finally {
    shipDialog.saving = false
  }
}

/** 筛选变化：回第一页并重拉列表与计数 */
function onFilterChange(): void {
  pageNum.value = 1
  loadOrders()
  loadCounts()
}

/** 顶部 KPI 点击 → 切状态筛选（保留当前履约方式与关键词筛选，回到第一页） */
function quickFilter(status: string): void {
  statusFilter.value = status
  onFilterChange()
}

/** 重置：清空店铺 / 关键词 / 状态，履约方式回到角色默认 */
function resetQuery(): void {
  shopFilter.value = ''
  keyword.value = ''
  statusFilter.value = 'all'
  typeFilter.value = isMerchant.value ? '2' : 'all'
  onFilterChange()
}

/** 包邮门槛文案 */
function freeDeliveryText(fen: number): string {
  return fen > 0 ? `满 ¥${fen2yuan(fen)} 包邮` : '不包邮'
}

/* ---------------- 售后处理（共享弹窗，设计稿 A38） ---------------- */
const afterRef = ref<InstanceType<typeof AfterSaleDialog>>()

function openAfterSale(row: FulfillOrderItem): void {
  afterRef.value?.open(row.orderNo)
}

function onAfterSaleSuccess(): void {
  load()
  loadCounts()
}

onMounted(() => {
  // 工作台「售后待处理」等入口会带 ?status=5 深链进来，直接落到对应 Tab
  const st = String(route.query.status ?? '')
  if (st && STATUS_TAB_KEYS.some((k) => k === st)) statusFilter.value = st
  runLoad(load)
  runLoad(loadCounts)
})
</script>

<template>
  <div class="page">
    <!-- 页头（设计稿 A36 page-head） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">发货与收货</div>
        <div class="ph-sub">全国快递履约 · 接单即发货（快递公司 + 运单号） · 售后处理 · 店铺发货能力总览</div>
      </div>
    </div>

    <!-- 6 张 KPI（设计稿 A36 kpi-grid cols-6，点击筛选） -->
    <div class="kpi-grid kpi6">
      <div class="kpi-click" @click="quickFilter('1')">
        <KpiCard label="待发货" :value="summary?.pendingAccept ?? 0" unit="单" icon="Box" icon-bg="#B45309" />
      </div>
      <div class="kpi-click" @click="quickFilter('2')">
        <KpiCard label="待收货" :value="summary?.deliveryPending ?? 0" unit="单" icon="Van" icon-bg="#2563EB" />
      </div>
      <div class="kpi-click" @click="quickFilter('3')">
        <KpiCard label="今日完成" :value="summary?.deliveryDoneToday ?? 0" unit="单" icon="CircleCheck" icon-bg="#2E6B4A" />
      </div>
      <div class="kpi-click" @click="quickFilter('5')">
        <KpiCard label="售后待处理" :value="summary?.afterSale ?? 0" unit="单" icon="RefreshLeft" icon-bg="#DC2626" />
      </div>
      <div class="kpi-click kpi-money" @click="quickFilter('3')">
        <KpiCard label="今日已完成金额" :value="`¥${fen2yuanThousands(summary?.todayAmountFen ?? 0)}`" icon="Money" icon-bg="#B45309" />
      </div>
      <div class="kpi-click" @click="quickFilter('all')">
        <KpiCard label="今日新订单" :value="summary?.todayCount ?? 0" unit="单" icon="Plus" icon-bg="#2E6B4A" />
      </div>
    </div>

    <!-- 工具栏 + 订单表格 -->
    <PanelCard body-class="no-pad">
      <div class="filter-bar toolbar-in-panel">
        <el-select
          v-if="!isMerchant"
          v-model="shopFilter"
          placeholder="全部店铺"
          clearable
          class="w-shop"
          @change="onFilterChange"
        >
          <el-option v-for="s in shopOptions" :key="s.value" :label="s.label" :value="s.value" />
        </el-select>
        <el-input
          v-model="keyword"
          placeholder="订单号"
          clearable
          class="w-search"
          @keyup.enter="onFilterChange"
          @clear="onFilterChange"
        />
        <FilterTabs v-model="typeFilter" :options="typeTabs" @update:model-value="onFilterChange" />
        <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="onFilterChange" />
        <div class="spacer" />
        <el-button @click="resetQuery">重置</el-button>
      </div>

      <el-table v-loading="loading" :data="list" empty-text="暂无发货订单" style="width: 100%">
        <el-table-column label="订单号" min-width="170">
          <template #default="{ row }">
            <span class="oid">{{ row.orderNo }}</span>
          </template>
        </el-table-column>
        <el-table-column v-if="!isMerchant" label="店铺" min-width="150" prop="shopName" show-overflow-tooltip />
        <el-table-column label="收货方式" min-width="110">
          <template #default="{ row }">
            <StatusBadge tone="b" :text="row.fulfillType === 2 ? '快递配送' : (row.fulfillTypeName || '到店自提（历史订单）')" />
          </template>
        </el-table-column>
        <el-table-column label="商品" min-width="180" prop="goodsText" show-overflow-tooltip />
        <el-table-column label="实付" min-width="110">
          <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.payAmountFen) }}</span></template>
        </el-table-column>
        <el-table-column label="状态" min-width="130">
          <template #default="{ row }">
            <StatusBadge
              v-if="isOverdue(row)"
              tone="r"
              :text="'超 ' + (row.shipSla?.deliverHours || 24) + 'h 待发货'"
            />
            <StatusBadge
              v-else-if="isNearDue(row)"
              tone="o"
              :text="'剩 ' + (row.shipSla?.remainHours ?? 0) + 'h 发货'"
            />
            <StatusBadge v-else :tone="statusTone(row.status)" :text="row.statusText" />
          </template>
        </el-table-column>
        <el-table-column label="下单时间" min-width="160" prop="createTime" />
        <el-table-column label="操作" min-width="170" fixed="right">
          <template #default="{ row }">
            <!-- 操作分流：商家「商家发货」/ 平台「待商家发货」/ 售后「处理售后」，均带查看 -->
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
              v-if="row.status === 5"
              v-perm="PERM.ORDER_AFTERSALE"
              link
              type="danger"
              @click="openAfterSale(row)"
            >
              处理售后
            </el-button>
            <el-button link @click="router.push(`/order/detail/${row.orderNo}`)">查看</el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="20"
        unit="条"
        @update:page-num="loadOrders"
      />
    </PanelCard>

    <!-- 店铺发货能力：平台视角才有意义（商家只有一家店，上面的 KPI 已经说完了） -->
    <PanelCard
      v-if="!isMerchant"
      title="店铺发货能力"
      subtitle="仅平台视角 · 平台不可代发（canShip = 商家且有 FULFILL_ACCEPT）"
    >
      <el-table :data="summary?.shops ?? []" size="small" empty-text="暂无店铺" style="width: 100%">
        <el-table-column label="店铺" min-width="160" prop="shopName" />
        <el-table-column label="快递开关" width="110">
          <template #default="{ row }">
            <span class="cap-switch" :class="{ on: row.deliveryEnabled }">
              <i class="sw" />{{ row.deliveryEnabled ? '已开通' : '未开通' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="运费模板" min-width="150">
          <template #default="{ row }">
            <el-tooltip
              v-if="row.fromTemplate"
              :content="`由运费模板「${row.templateName}」控制，按收货地区/重量计算`"
              placement="top"
            >
              <el-tag size="small" type="info" effect="plain">{{ row.templateName }}</el-tag>
            </el-tooltip>
            <span v-else :class="row.deliveryFeeText === '暂停配送' ? 'text-dim' : ''">{{ row.deliveryFeeText }}</span>
          </template>
        </el-table-column>
        <el-table-column label="包邮门槛" min-width="120">
          <template #default="{ row }">
            <span :class="row.freeDeliveryFen > 0 ? '' : 'text-dim'">{{ freeDeliveryText(row.freeDeliveryFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="起送额" min-width="100">
          <template #default="{ row }">
            <span class="price"><i class="cny">¥</i>{{ fen2yuan(row.minOrderFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="订单统计" min-width="160">
          <template #default="{ row }">
            待发 <span class="cap-num">{{ row.pendingAccept }}</span>
            · 今日完成 <span class="cap-num">{{ row.doneToday }}</span>
          </template>
        </el-table-column>
        <el-table-column label="累计完成额" min-width="120">
          <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.amountFen) }}</span></template>
        </el-table-column>
      </el-table>
    </PanelCard>

    <!-- 商家发货弹窗（设计稿 A36 弹窗态）：快递公司 + 运单号必填 -->
    <el-dialog
      v-model="shipDialog.visible"
      :title="`商家发货 · ${shipDialog.orderNo}`"
      width="520px"
      :close-on-click-modal="false"
    >
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="接单即发货，提交后不可修改；请核对收件信息与运单号后再提交。"
        class="mb14"
      />

      <div class="dlg-sec">订单信息</div>
      <el-descriptions :column="1" border size="small">
        <el-descriptions-item label="订单号">
          <span class="ship-order-no">{{ shipDialog.orderNo }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="收货方式">{{ shipDialog.fulfillTypeName || '快递配送' }}</el-descriptions-item>
        <el-descriptions-item v-if="shipDialog.receiverName" label="收件信息">
          <div class="ship-receiver">
            <div>{{ shipDialog.receiverName }}　{{ shipDialog.receiverPhone }}</div>
            <div class="ship-addr">{{ shipDialog.receiverAddress }}</div>
          </div>
        </el-descriptions-item>
        <el-descriptions-item v-if="shipDialog.remark" label="买家备注">
          <span class="ship-remark">{{ shipDialog.remark }}</span>
        </el-descriptions-item>
      </el-descriptions>

      <div class="dlg-sec">发货信息</div>
      <el-form ref="shipFormRef" :model="shipForm" :rules="shipRules" label-width="88px">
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
            placeholder="必填，6–64 位，如 SF1326874059"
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

    <!-- 售后审核弹窗（设计稿 A38 共享组件） -->
    <AfterSaleDialog ref="afterRef" @success="onAfterSaleSuccess" />
  </div>
</template>

<style scoped lang="scss">
/* ---------------- KPI 六列（全局 .kpi-grid 是四列，这里按设计稿 A36 六列） ---------------- */
.kpi6 {
  grid-template-columns: repeat(6, 1fr);
}

.kpi-click {
  cursor: pointer;

  &:hover :deep(.kpi) {
    border-color: hsl(var(--border-color-dark, 240 5% 84%));
  }
}

/* 金额 KPI 数值走金额色（serif 已由 KpiCard 保证） */
.kpi-money :deep(.num) {
  color: var(--amber-600);
}

@media (max-width: 1180px) {
  .kpi6 {
    grid-template-columns: repeat(3, 1fr);
  }
}

@media (max-width: 640px) {
  .kpi6 {
    grid-template-columns: 1fr;
  }
}

/* ---------------- 工具栏 ---------------- */
.toolbar-in-panel {
  padding: 12px 16px;
  border-bottom: 1px solid hsl(var(--border));
}

.w-shop {
  width: 180px;
}

.w-search {
  width: 200px;
}

/* ---------------- 表格单元 ---------------- */
.oid {
  font-family: Menlo, Consolas, monospace;
  font-size: var(--fs-xs);
  color: hsl(var(--foreground));
}

/* ---------------- 店铺发货能力：快递开关 + 订单统计 ---------------- */
.cap-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-sm);
  color: hsl(var(--muted-foreground));

  .sw {
    width: 32px;
    height: 18px;
    border-radius: 999px;
    background: hsl(var(--border));
    position: relative;
    flex-shrink: 0;

    &::after {
      content: '';
      position: absolute;
      top: 2px;
      left: 2px;
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: hsl(var(--card));
    }
  }

  &.on {
    color: hsl(var(--foreground));

    .sw {
      background: var(--green-500);

      &::after {
        left: 16px;
      }
    }
  }
}

.cap-num {
  font-family: var(--font-serif);
  font-weight: 600;
  color: hsl(var(--foreground));
}

/* ---------------- 发货弹窗 ---------------- */
.mb14 {
  margin-bottom: 14px;
}

.dlg-sec {
  margin: 14px 0 8px;
  font-size: var(--fs-sm);
  font-weight: 600;
  color: hsl(var(--foreground));

  &:first-of-type {
    margin-top: 0;
  }
}

.ship-order-no {
  font-family: Menlo, Consolas, monospace;
  font-weight: 600;
}

/* 发货弹窗里的收件信息：商家要照着它打面单，所以要一眼可读 */
.ship-receiver {
  line-height: 1.6;
  color: hsl(var(--foreground));
}

.ship-addr {
  font-size: var(--fs-xs);
  color: hsl(var(--muted-foreground));
}

.ship-remark {
  color: var(--amber-700);
}
</style>
