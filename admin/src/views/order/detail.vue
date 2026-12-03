<script setup lang="ts">
/**
 * 订单详情（设计稿 A09 运营视角）
 *
 * 页面结构：页头 → 订单概览 → 商品清单 + 金额盒 → 发货与收货 / 物流轨迹（两栏）→ 售后记录。
 *
 * 业务红线（不可弱化）：
 *   - 完整收件信息：ORDER_CONTACT_VIEW 权限 + orderApi.contact（服务端写操作日志），不缓存；
 *   - 微信物流同步重试：orderApi.retryWechatShipping（FULFILL_ACCEPT 权限）；
 *   - 分账未配置（settlement.pending）时农户收益显示「待配置」，不能显示 ¥0.00。
 */
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { orderApi, type OrderDetail } from '@/api/order'
import { ORDER_STATUS, PERM } from '@/config/constants'
import { useUserStore } from '@/store/user'
import { fen2yuan } from '@/utils/money'
import { formatDateTime } from '@/utils/date'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import CopyText from '@/components/CopyText.vue'
import { runLoad } from '@/utils/pageLoad'

const route = useRoute()
const router = useRouter()
const orderNo = computed(() => String(route.params.orderNo))
const userStore = useUserStore()

const detail = ref<OrderDetail | null>(null)
const loading = ref(false)

/* ---------------- 完整收件信息（客服回电用） ---------------- */

const canViewContact = computed(() => userStore.hasPerm(PERM.ORDER_CONTACT_VIEW))
const contact = ref<{ receiverName: string; receiverPhone: string; receiverAddress: string }>({
  receiverName: '',
  receiverPhone: '',
  receiverAddress: '',
})
const contactLoading = ref(false)

async function onShowContact(): Promise<void> {
  contactLoading.value = true
  try {
    // 服务端会写一条「查看完整收件信息」操作日志，所以这里不做缓存
    const res = await orderApi.contact(orderNo.value)
    contact.value = res
  } finally {
    contactLoading.value = false
  }
}

function statusMeta(status: number) {
  return ORDER_STATUS[status] ?? { text: '未知', tone: 'n' as const }
}

/** 支付状态徽标色调：已支付绿、未支付/处理中黄、其余灰 */
function payTone(status: string): 'g' | 'o' | 'n' {
  if (status === 'paid') return 'g'
  if (status === 'unpaid' || status === 'pending') return 'o'
  return 'n'
}

/** 售后处理结果徽标色调：含「通过」绿、含「驳回」红、其余灰 */
function afterResultTone(text: string): 'g' | 'r' | 'n' {
  if (text.includes('通过')) return 'g'
  if (text.includes('驳回')) return 'r'
  return 'n'
}

const traces = computed(() => detail.value?.expressTraces ?? [])
const mockPayment = computed(() => detail.value?.paymentMode === 'mock')

/** 分账未配置的商品名（收益挂起显示「待配置」，告警里点名到商品） */
const pendingIncomeGoods = computed(() =>
  (detail.value?.items ?? []).filter((i) => i.farmerIncomeFen === null).map((i) => i.goodsName),
)

/* 微信「发货信息管理」同步状态：发货时失败/跳过，可在这里补同步 */
const wechatUpload = computed(() => detail.value?.wechatShippingUpload ?? null)
const wechatRetrying = ref(false)

function wechatUploadText(status?: string): string {
  return status === 'uploaded' ? '已同步' : status === 'failed' ? '同步失败' : status === 'skipped' ? '已跳过' : '未同步'
}

function wechatUploadTone(status?: string): 'g' | 'r' | 'n' {
  return status === 'uploaded' ? 'g' : status === 'failed' ? 'r' : 'n'
}

async function onRetryWechatShipping(): Promise<void> {
  if (wechatRetrying.value) return
  wechatRetrying.value = true
  try {
    const res = await orderApi.retryWechatShipping(orderNo.value)
    detail.value = await orderApi.detail(orderNo.value)
    if (res.upload.status === 'uploaded') ElMessage.success('微信发货信息已同步')
    else ElMessage.warning('仍未同步：' + (res.upload.reason || res.upload.status))
  } finally {
    wechatRetrying.value = false
  }
}

async function load(): Promise<void> {
  loading.value = true
  try {
    detail.value = await orderApi.detail(orderNo.value)
  } finally {
    loading.value = false
  }
}

onMounted(() => runLoad(load))
</script>

<template>
  <div v-loading="loading" class="page">
    <!-- 页头（设计稿 A09 page-head） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">订单详情</div>
        <div class="ph-sub">订单全档 · 商品金额 · 收件发货（脱敏 + 受控查看） · 物流轨迹与售后记录</div>
      </div>
      <div class="ph-actions">
        <el-button @click="router.back()">返回</el-button>
        <el-button @click="router.push('/fulfill')">查看履约</el-button>
      </div>
    </div>

    <!-- 订单概览：订单号 + 状态徽标 + 超 24h 红标 + 时间 / 支付 / 单号 -->
    <PanelCard v-if="detail" title="订单概览" :subtitle="`订单号 ${detail.orderNo}`">
      <div class="order-head">
        <div class="order-no code">{{ detail.orderNo }}</div>
        <div class="oh-badges">
          <StatusBadge :tone="statusMeta(detail.status).tone" :text="statusMeta(detail.status).text" />
          <StatusBadge v-if="detail.acceptOverdue" tone="r" text="超 24h 未发货" />
          <StatusBadge
            v-if="detail.fulfillTypeName"
            tone="n"
            :text="detail.fulfillTypeName"
          />
        </div>
      </div>

      <el-alert
        v-if="mockPayment"
        type="warning"
        :closable="false"
        show-icon
        title="演示支付订单，不对应真实资金"
        description="上线前请切换微信支付并核对商户单号、微信交易号与支付回调，避免演示流水进入结算。"
        class="payment-alert"
      />

      <el-descriptions :column="2" border size="small" class="overview-desc">
        <el-descriptions-item label="下单时间">{{ formatDateTime(detail.createTime) }}</el-descriptions-item>
        <el-descriptions-item label="支付时间">{{ detail.payTime ? formatDateTime(detail.payTime) : '—' }}</el-descriptions-item>
        <el-descriptions-item label="支付状态">
          <StatusBadge :tone="payTone(detail.paymentStatus)" :text="detail.paymentStatusText || '未支付'" />
        </el-descriptions-item>
        <el-descriptions-item label="支付方式">
          {{ mockPayment ? '微信支付（演示）' : detail.paymentMode || '—' }}
        </el-descriptions-item>
        <el-descriptions-item label="商户单号">
          <CopyText v-if="detail.outTradeNo" :value="detail.outTradeNo" label="商户单号" mono>{{ detail.outTradeNo }}</CopyText>
          <span v-else class="text-dim">—</span>
        </el-descriptions-item>
        <el-descriptions-item label="交易号">
          <CopyText v-if="detail.transactionId" :value="detail.transactionId" label="交易号" mono>{{ detail.transactionId }}</CopyText>
          <span v-else class="text-dim">—</span>
        </el-descriptions-item>
      </el-descriptions>
    </PanelCard>

    <!-- 商品清单 + 金额盒 -->
    <PanelCard v-if="detail" title="商品清单" subtitle="农户收益口径：订单分账中归属农户的部分">
      <el-table :data="detail.items" size="small" border>
        <el-table-column label="商品" min-width="180" prop="goodsName" show-overflow-tooltip />
        <el-table-column label="规格" min-width="110" prop="spec" show-overflow-tooltip />
        <el-table-column label="农户" min-width="130" prop="farmerName" show-overflow-tooltip />
        <el-table-column label="单价" width="100">
          <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.priceFen) }}</span></template>
        </el-table-column>
        <el-table-column label="数量" width="70" prop="qty" />
        <el-table-column label="农户收益" width="110">
          <template #default="{ row }">
            <StatusBadge v-if="row.farmerIncomeFen === null" tone="o" text="待配置" />
            <span v-else class="price"><i class="cny">¥</i>{{ fen2yuan(row.farmerIncomeFen) }}</span>
          </template>
        </el-table-column>
      </el-table>

      <el-alert
        v-if="detail.settlement?.pending"
        class="settle-alert"
        type="warning"
        :closable="false"
        show-icon
        title="分账未配置告警"
        :description="`商品「${pendingIncomeGoods.join('、') || '本单部分商品'}」的分账比例尚未配置，该商品农户收益暂无法计算（显示待配置），请前往分账参数配置完善。补算只回填分账快照，不改变已收金额。`"
      />

      <!-- 金额盒：商品总额 / 配送费 / 实付（设计稿 A09 amount-box） -->
      <div class="amount-box">
        <div class="amount-cell">
          <div class="ac-label">商品总额</div>
          <div class="price ac-value"><i class="cny">¥</i>{{ fen2yuan(detail.goodsAmountFen) }}</div>
        </div>
        <div class="amount-cell">
          <div class="ac-label">配送费</div>
          <div class="price ac-value"><i class="cny">¥</i>{{ fen2yuan(detail.freightFen) }}</div>
        </div>
        <div class="amount-cell total">
          <div class="ac-label">实付金额</div>
          <div class="price ac-value"><i class="cny">¥</i>{{ fen2yuan(detail.payAmountFen) }}</div>
        </div>
      </div>
    </PanelCard>

    <!-- 左：发货与收货 ／ 右：物流轨迹（设计稿 A09 detail-col） -->
    <div v-if="detail" class="detail-col">
      <PanelCard title="发货与收货" subtitle="收件信息脱敏展示 · 完整查看需 ORDER_CONTACT_VIEW 并写操作日志">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="收货方式">
            {{ detail.fulfillTypeName || (detail.fulfillType === 2 ? '快递配送' : detail.fulfillType === 1 ? '到店自提（历史订单）' : '—') }}
          </el-descriptions-item>
          <el-descriptions-item label="销售店铺">{{ detail.shopName || '—' }}</el-descriptions-item>
          <el-descriptions-item v-if="detail.fulfillType === 1" label="店铺地址" :span="2">{{ detail.shopAddress || '—' }}</el-descriptions-item>
          <el-descriptions-item v-else label="收货地址" :span="2">
            <span>{{ contact.receiverAddress || detail.address }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="买家">
            <span>{{ contact.receiverName || detail.buyerName }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="联系电话">
            <span class="masked">{{ contact.receiverPhone || detail.buyerPhone }}</span>
            <!--
              客服回电、核对地址必须拿到完整号码，而详情接口是强制脱敏的。
              所以给一个受控入口：独立权限点 + 服务端落操作日志，而不是把脱敏整体放开。
            -->
            <el-button
              v-if="!contact.receiverPhone && canViewContact"
              link type="primary" size="small" class="ml8"
              :loading="contactLoading"
              @click="onShowContact"
            >查看完整</el-button>
            <el-tooltip v-else-if="!contact.receiverPhone" content="无「查看完整收件信息」权限" placement="top">
              <span class="ml8 text-dim tip-q">?</span>
            </el-tooltip>
          </el-descriptions-item>
          <el-descriptions-item label="快递单号">
            <span v-if="detail.expressCompany" class="masked">
              {{ detail.expressCompany }} {{ detail.expressNo || '' }}
            </span>
            <span v-else class="text-dim">—</span>
          </el-descriptions-item>
          <el-descriptions-item label="微信物流同步">
            <template v-if="detail.expressCompany">
              <StatusBadge :tone="wechatUploadTone(wechatUpload?.status)" :text="wechatUploadText(wechatUpload?.status)" />
              <div v-if="wechatUpload?.reason" class="text-dim sync-reason">{{ wechatUpload.reason }}</div>
              <el-button
                v-if="wechatUpload?.status !== 'uploaded'"
                v-perm="PERM.FULFILL_ACCEPT"
                link
                type="primary"
                size="small"
                class="ml8"
                :loading="wechatRetrying"
                @click="onRetryWechatShipping"
              >
                重试
              </el-button>
            </template>
            <span v-else class="text-dim">—</span>
          </el-descriptions-item>
        </el-descriptions>

        <!-- 留痕提示（设计稿 A09 note-line） -->
        <div class="note-line">留痕提示：每次「查看完整」将记录操作人、IP、地点、时间、对象与用途。</div>
      </PanelCard>

      <PanelCard
        title="物流轨迹"
        :subtitle="detail.expressCompany ? `${detail.expressCompany} · ${detail.expressNo || ''}` : '暂无运单'"
      >
        <el-empty v-if="!traces.length" description="暂无物流信息" :image-size="60" />
        <el-timeline v-else>
          <el-timeline-item
            v-for="(t, i) in traces"
            :key="i"
            :timestamp="formatDateTime(t.time)"
            :type="i === 0 ? 'primary' : ''"
            placement="top"
          >
            {{ t.text }}
          </el-timeline-item>
        </el-timeline>
      </PanelCard>
    </div>

    <!-- 售后记录（有 refundNo 才展示，设计稿 A09 售后面板） -->
    <PanelCard v-if="detail?.refundNo" title="售后记录" subtitle="本单存在退款单 · 仅退款（不退货）">
      <el-descriptions :column="2" border size="small">
        <el-descriptions-item label="退款单号">
          <CopyText :value="detail.refundNo" label="退款单号" mono>{{ detail.refundNo }}</CopyText>
        </el-descriptions-item>
        <el-descriptions-item label="退款金额">
          <span class="price"><i class="cny">¥</i>{{ fen2yuan(detail.refundAmountFen ?? 0) }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="退款类型">{{ detail.refundScenarioText || '仅退款（不退货）' }}</el-descriptions-item>
        <el-descriptions-item label="处理结果">
          <StatusBadge :tone="afterResultTone(detail.afterSaleResult)" :text="detail.afterSaleResult || '待处理'" />
        </el-descriptions-item>
        <el-descriptions-item label="退款状态">
          <StatusBadge :tone="detail.refundStatusText === '已退款' ? 'g' : detail.refundStatusText === '已驳回' ? 'r' : 'o'" :text="detail.refundStatusText || '—'" />
        </el-descriptions-item>
        <el-descriptions-item label="退款原因">{{ detail.refundReason || '-' }}</el-descriptions-item>
        <el-descriptions-item label="买家诉求" :span="2">{{ detail.refundRemark || '-' }}</el-descriptions-item>
        <el-descriptions-item label="申请 / 完成">
          {{ detail.refundApplyTime ? formatDateTime(detail.refundApplyTime) : '—' }}
          申请 ·
          {{ detail.refundFinishTime ? formatDateTime(detail.refundFinishTime) : '—' }}
          完成
        </el-descriptions-item>
      </el-descriptions>
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.ml8 {
  margin-left: 8px;
}

.masked {
  font-variant-numeric: tabular-nums;
}

.tip-q {
  cursor: help;
}

/* ---------------- 订单概览头 ---------------- */
.order-head {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

.order-no {
  font-size: var(--fs-xl);
  font-weight: var(--fw-bold);
}

.code {
  font-family: 'DIN Alternate', 'SF Mono', monospace;
  letter-spacing: 1px;
}

.oh-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.payment-alert {
  margin: 14px 0 0;
}

.overview-desc {
  margin-top: 16px;
}

/* ---------------- 商品清单 / 金额盒 ---------------- */
.settle-alert {
  margin: 12px 0;
}

.amount-box {
  display: flex;
  margin-top: 16px;
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius-lg);
  overflow: hidden;
}

.amount-cell {
  flex: 1;
  padding: 12px 18px;
  border-right: 1px solid hsl(var(--border));

  &:last-child {
    border-right: none;
  }

  &.total {
    background: hsl(var(--muted) / 0.55);
  }
}

.ac-label {
  font-size: var(--fs-xs);
  color: hsl(var(--muted-foreground));
}

.ac-value {
  margin-top: 4px;
  font-size: var(--fs-xl);
  line-height: 1.3;
}

/* ---------------- 发货与收货 / 物流轨迹 两栏 ---------------- */
.detail-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  align-items: start;
}

.sync-reason {
  margin-top: 4px;
  font-size: var(--fs-xs);
  line-height: 1.5;
}

.note-line {
  margin-top: 12px;
  padding: 8px 12px;
  background: hsl(var(--muted) / 0.55);
  border: 1px dashed hsl(var(--border));
  border-radius: var(--radius-md);
  font-size: var(--fs-xs);
  color: hsl(var(--muted-foreground));
}

@media (max-width: 1180px) {
  .detail-col {
    grid-template-columns: 1fr;
  }
}
</style>
