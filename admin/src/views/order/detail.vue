<script setup lang="ts">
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

const traces = computed(() => detail.value?.expressTraces ?? [])
const mockPayment = computed(() => detail.value?.paymentMode === 'mock')

/* 微信「发货信息管理」同步状态：发货时失败/跳过，可在这里补同步 */
const wechatUpload = computed(() => detail.value?.wechatShippingUpload ?? null)
const wechatRetrying = ref(false)

function wechatUploadText(status?: string): string {
  return status === 'uploaded' ? '已同步' : status === 'failed' ? '同步失败' : status === 'skipped' ? '已跳过' : '未同步'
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
    <PanelCard>
      <template #extra>
        <el-button @click="router.back()">返回</el-button>
      </template>
      <div v-if="detail" class="head">
        <div>
          <div class="title">
            订单 {{ detail.orderNo }}
            <StatusBadge :tone="statusMeta(detail.status).tone" :text="statusMeta(detail.status).text" />
            <el-tag v-if="detail.acceptOverdue" type="danger" size="small" effect="plain" style="margin-left: 8px">
              已超 24 小时未接单
            </el-tag>
          </div>
          <div class="sub">下单 {{ formatDateTime(detail.createTime) }} · 支付 {{ formatDateTime(detail.payTime) }}</div>
          <div class="sub">
            支付状态 {{ detail.paymentStatusText || '未支付' }}
            <template v-if="detail.paymentMode"> · {{ mockPayment ? '演示支付' : detail.paymentMode }}</template>
            <template v-if="detail.outTradeNo"> · 商户单号 {{ detail.outTradeNo }}</template>
            <template v-if="detail.transactionId"> · 交易号 {{ detail.transactionId }}</template>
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
      </div>
    </PanelCard>

    <div class="two-col">
      <PanelCard title="商品清单">
        <el-alert
          v-if="detail?.settlement?.pending"
          class="settle-alert" type="warning" :closable="false" show-icon
          title="分账参数未配置：本单农户收益待补算"
          description="三科目比例配齐后可在结算对账里补算；补算只回填分账快照，不改变已收金额。"
        />
        <el-table :data="detail?.items ?? []" size="small" border>
          <el-table-column label="商品" min-width="200">
            <template #default="{ row }">
              <div class="gname">{{ row.goodsName }}</div>
              <div class="gsub">规格：{{ row.spec }} · 农户：{{ row.farmerName }}</div>
            </template>
          </el-table-column>
          <el-table-column label="单价" width="100">
            <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.priceFen) }}</span></template>
          </el-table-column>
          <el-table-column label="数量" width="70" prop="qty" />
          <el-table-column label="农户收益" width="110">
            <template #default="{ row }">
              <span v-if="row.farmerIncomeFen === null" class="income-pending">待配置</span>
              <span v-else class="price"><i>¥</i>{{ fen2yuan(row.farmerIncomeFen) }}</span>
            </template>
          </el-table-column>
        </el-table>

        <div class="amount-box">
          <div class="row"><span>商品总额</span><b>¥{{ fen2yuan(detail?.goodsAmountFen) }}</b></div>
          <div class="row"><span>配送费</span><b>{{ (detail?.freightFen ?? 0) === 0 ? '免配送费' : `¥${fen2yuan(detail?.freightFen)}` }}</b></div>
          <div class="row total"><span>实付</span><b class="price">¥{{ fen2yuan(detail?.payAmountFen) }}</b></div>
        </div>
      </PanelCard>

      <PanelCard title="发货与收货" subtitle="买家姓名/手机号/地址默认脱敏">
        <el-descriptions :column="1" border size="small">
          <el-descriptions-item label="收货方式">
            <el-tag size="small" :type="detail?.fulfillType === 2 ? 'warning' : 'info'" effect="light">
              {{ detail?.fulfillTypeName || (detail?.fulfillType === 2 ? '快递配送' : detail?.fulfillType === 1 ? '到店自提（历史订单）' : '—') }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="销售店铺">{{ detail?.shopName || '—' }}</el-descriptions-item>
          <el-descriptions-item v-if="detail?.fulfillType === 1" label="店铺地址">{{ detail?.shopAddress || '—' }}</el-descriptions-item>
          <el-descriptions-item v-else label="收货地址">
            <span>{{ contact.receiverAddress || detail?.address }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="买家">
            <span>{{ contact.receiverName || detail?.buyerName }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="联系电话">
            <span class="masked">{{ contact.receiverPhone || detail?.buyerPhone }}</span>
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
          <el-descriptions-item v-if="detail?.expressCompany" label="快递单">
            {{ detail?.expressCompany }} {{ detail?.expressNo || '' }}
          </el-descriptions-item>
          <el-descriptions-item v-if="detail?.expressCompany" label="微信物流同步">
            <el-tag
              size="small"
              :type="wechatUpload?.status === 'uploaded' ? 'success' : wechatUpload?.status === 'failed' ? 'danger' : 'info'"
            >
              {{ wechatUploadText(wechatUpload?.status) }}
            </el-tag>
            <span v-if="wechatUpload?.reason" class="text-dim ml8">{{ wechatUpload.reason }}</span>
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
          </el-descriptions-item>
        </el-descriptions>

        <div class="trace-title">物流轨迹</div>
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

    <PanelCard v-if="detail?.refundNo" title="售后（仅退款）" subtitle="买家申请全额退款，审核通过后原路退回">
      <el-descriptions :column="3" border size="small">
        <el-descriptions-item label="退款单号">{{ detail.refundNo }}</el-descriptions-item>
        <el-descriptions-item label="退款金额">¥{{ fen2yuan(detail.refundAmountFen ?? 0) }}</el-descriptions-item>
        <el-descriptions-item label="处理结果">{{ detail.afterSaleResult || '待处理' }}</el-descriptions-item>
        <el-descriptions-item label="退款状态">{{ detail.refundStatusText || '—' }}</el-descriptions-item>
        <el-descriptions-item label="售后类型">{{ detail.refundScenarioText || '—' }}</el-descriptions-item>
        <el-descriptions-item label="售后原因">{{ detail.refundReason || '-' }}</el-descriptions-item>
        <el-descriptions-item label="买家诉求" :span="2">{{ detail.refundRemark || '-' }}</el-descriptions-item>
        <el-descriptions-item label="申请时间">
          {{ detail.refundApplyTime ? formatDateTime(detail.refundApplyTime) : '—' }}
        </el-descriptions-item>
        <el-descriptions-item label="完成时间">
          {{ detail.refundFinishTime ? formatDateTime(detail.refundFinishTime) : '—' }}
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

.head .title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: 'Noto Serif SC', serif;
  font-size: 16px;
  font-weight: 700;
}

.head .sub {
  margin-top: 6px;
  font-size: 12px;
  color: var(--ink-3);
}

.payment-alert {
  margin-top: 12px;
}

.gname {
  font-weight: 500;
}

.gsub {
  font-size: 11px;
  color: var(--ink-3);
}

.settle-alert {
  margin-bottom: 12px;
}

.income-pending {
  font-size: 12px;
  color: var(--el-color-warning);
}

.amount-box {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--line);

  .row {
    display: flex;
    justify-content: space-between;
    padding: 4px 0;
    font-size: 13px;
    color: var(--ink-2);
  }

  .total b {
    font-size: 16px;
  }
}

.trace-title {
  margin: 16px 0 10px;
  font-weight: 500;
}

.code {
  font-family: 'DIN Alternate', 'SF Mono', monospace;
  font-weight: 600;
  letter-spacing: 1px;
}
</style>
