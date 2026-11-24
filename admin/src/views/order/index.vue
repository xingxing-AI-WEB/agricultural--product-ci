<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { orderApi, type OrderListItem } from '@/api/order'
import { BIZ, ORDER_STATUS, ORDER_TABS, PERM, TIME_RANGES } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import { formatShortTime } from '@/utils/date'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import Pager from '@/components/Pager.vue'
import CopyText from '@/components/CopyText.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const route = useRoute()
const router = useRouter()
const user = useUserStore()

const tabs = ORDER_TABS.map((t) => ({ key: t.key, name: t.name }))

function initialStatusKey(): string {
  const raw = String(route.query.status ?? 'all')
  const matched = ORDER_TABS.find((tab) => tab.key === raw || String(tab.status) === raw)
  return matched?.key ?? 'all'
}

const query = reactive({
  status: initialStatusKey(),
  timeRange: '30d',
  /**
   * 统一检索关键词：订单号 / 买家昵称 / 手机号后四位 / 用户 ID
   *
   * 只留订单号一个输入框时，客服拿到「张三没收到货」这类线索是查不了的 ——
   * 手上根本没有单号，只能先跑去别的模块翻。服务端 order/list 已支持该口径。
   */
  keyword: String(route.query.keyword ?? ''),
  pageNum: 1,
  pageSize: BIZ.PAGE_SIZE,
})

const list = ref<OrderListItem[]>([])
const total = ref(0)
const loading = ref(false)
/** 催付防重复：同一单请求进行中禁点 */
const urgingOrderNo = ref('')
const afterSaving = ref(false)

const afterVisible = ref(false)
const afterLoading = ref(false)
const afterDetail = ref<{
  orderNo: string
  refundReason: string
  refundRemark: string
  refundVoucher: string
  payAmountFen: number
} | null>(null)
const afterForm = reactive<{ result: 'agree' | 'reject'; remark: string }>({ result: 'agree', remark: '' })

function statusMeta(status: number) {
  return ORDER_STATUS[status] ?? { text: '未知', tone: 'n' as const }
}

/** 待接单超时：支付后 24 小时未接单（社区履约口径） */
function isOverdue(row: OrderListItem): boolean {
  if (row.status !== 1 || !row.payTime) return false
  return Date.now() - new Date(row.payTime).getTime() > BIZ.ACCEPT_TIMEOUT_MS
}

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const selected = ORDER_TABS.find((tab) => tab.key === query.status)
    const res = await orderApi.list({
      ...query,
      status: selected?.status ?? '',
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function onStatusChange(value: string | number | boolean | undefined): void {
  query.status = String(value || 'all')
  search()
}

function search(): void {
  query.pageNum = 1
  load()
}

function goFulfill(): void {
  router.push('/fulfill')
}

async function urge(row: OrderListItem): Promise<void> {
  if (urgingOrderNo.value) return
  urgingOrderNo.value = row.orderNo
  try {
    const res = await orderApi.urge(row.orderNo)
    ElMessage.success(`已催付（${res.urgeCount}/${res.max} 次，微信订阅消息 + 站内红点）`)
    load()
  } catch {
    /* ignore */
  } finally {
    urgingOrderNo.value = ''
  }
}

async function openAfterSale(row: OrderListItem): Promise<void> {
  afterVisible.value = true
  afterLoading.value = true
  afterForm.result = 'agree'
  afterForm.remark = ''
  try {
    const d = await orderApi.detail(row.orderNo)
    afterDetail.value = {
      orderNo: d.orderNo,
      refundReason: d.refundReason,
      refundRemark: d.refundRemark,
      refundVoucher: d.refundVoucher,
      payAmountFen: d.payAmountFen,
    }
  } finally {
    afterLoading.value = false
  }
}

async function submitAfterSale(): Promise<void> {
  if (!afterDetail.value) return
  if (afterForm.result === 'reject' && !afterForm.remark.trim()) {
    ElMessage.warning('驳回时请填写备注')
    return
  }
  afterSaving.value = true
  try {
    await orderApi.handleAfterSale({
      orderNo: afterDetail.value.orderNo,
      result: afterForm.result,
      remark: afterForm.remark,
    })
    ElMessage.success(afterForm.result === 'agree' ? '售后审核已通过，退款状态已登记' : '已驳回售后')
    afterVisible.value = false
    load()
  } catch {
    /* ignore */
  } finally {
    afterSaving.value = false
  }
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs
          :model-value="query.status"
          :options="tabs"
          @update:model-value="onStatusChange"
        />
        <div class="spacer" />
        <el-input
          v-model="query.keyword"
          placeholder="订单号 / 买家昵称 / 手机号后四位 / 用户 ID"
          clearable
          style="width: 280px"
          @keyup.enter="search"
          @clear="search"
        />
        <el-select v-model="query.timeRange" style="width: 130px" @change="search">
          <el-option v-for="r in TIME_RANGES.filter((x) => x.key !== 'custom')" :key="r.key" :label="r.name" :value="r.key" />
        </el-select>
        <el-button @click="search"><el-icon><Search /></el-icon></el-button>
      </div>

      <el-table v-loading="loading" :data="list" empty-text="暂无订单" style="width: 100%">
        <el-table-column label="订单号" min-width="150">
          <template #default="{ row }">
            <span class="oid">{{ row.orderNo }}</span>
            <el-tag v-if="isOverdue(row)" size="small" type="danger" effect="plain" class="ml">超24h</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="买家" min-width="150">
          <template #default="{ row }">
            <span>{{ row.buyerName }}</span>
            <span v-if="row.userId" class="uid">
              <CopyText :value="row.userId" label="用户 ID">ID {{ row.userId }}</CopyText>
            </span>
          </template>
        </el-table-column>
        <el-table-column label="商品" min-width="240" prop="goodsText" show-overflow-tooltip />
        <el-table-column label="金额" min-width="110">
          <template #default="{ row }">
            <span class="price"><i>¥</i>{{ fen2yuan(row.payAmountFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" min-width="110">
          <template #default="{ row }">
            <StatusBadge :tone="statusMeta(row.status).tone" :text="statusMeta(row.status).text" />
          </template>
        </el-table-column>
        <el-table-column label="下单时间" min-width="130">
          <template #default="{ row }">
            <span class="text-muted">{{ formatShortTime(row.createTime) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="200" fixed="right">
          <template #default="{ row }">
            <el-button v-if="row.status === 1" link type="primary" @click="goFulfill">
              {{ user.isMerchant ? '去发货' : '查看履约' }}
            </el-button>
            <el-button v-if="row.status === 0" v-perm="PERM.ORDER_URGE" link type="warning" :loading="urgingOrderNo === row.orderNo" @click="urge(row)">
              催付{{ row.urgeCount ? `(${row.urgeCount}/${BIZ.URGE_MAX_TIMES})` : '' }}
            </el-button>
            <el-button
              v-if="row.status === 5"
              v-perm="PERM.ORDER_AFTERSALE"
              link
              type="danger"
              @click="openAfterSale(row)"
            >
              处理
            </el-button>
            <el-button link @click="router.push(`/order/detail/${row.orderNo}`)">查看</el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="query.pageNum"
        :total="total"
        :page-size="query.pageSize"
        unit="笔订单"
        @update:page-num="load"
      />
    </PanelCard>

    <!-- 售后处理弹窗 -->
    <el-dialog v-model="afterVisible" title="售后审核（仅退款）" width="520px">
      <div v-loading="afterLoading">
        <el-alert
          v-if="afterForm.result === 'agree'"
          type="warning"
          :closable="false"
          show-icon
          title="审核通过后登记退款，请先核对退款金额与凭证"
          style="margin-bottom: 14px"
        />
        <el-descriptions v-if="afterDetail" :column="1" border size="small">
          <el-descriptions-item label="订单号">{{ afterDetail.orderNo }}</el-descriptions-item>
          <el-descriptions-item label="退款金额">
            <span class="price"><i>¥</i>{{ fen2yuan(afterDetail.payAmountFen) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="售后原因">{{ afterDetail.refundReason || '-' }}</el-descriptions-item>
          <el-descriptions-item label="买家诉求">{{ afterDetail.refundRemark || '-' }}</el-descriptions-item>
          <el-descriptions-item label="凭证图">
            <img v-if="afterDetail.refundVoucher" class="voucher" :src="afterDetail.refundVoucher" alt="凭证" />
            <span v-else class="text-dim">无</span>
          </el-descriptions-item>
        </el-descriptions>
        <el-form label-width="80px" style="margin-top: 14px">
          <el-form-item label="处理结果">
            <el-radio-group v-model="afterForm.result">
              <el-radio value="agree">审核通过（登记退款）</el-radio>
              <el-radio value="reject">驳回</el-radio>
            </el-radio-group>
          </el-form-item>
          <el-form-item label="备注">
            <el-input v-model="afterForm.remark" type="textarea" :rows="2" placeholder="驳回时必填" />
          </el-form-item>
        </el-form>
      </div>
      <template #footer>
        <el-button @click="afterVisible = false">取消</el-button>
        <el-button :type="afterForm.result === 'agree' ? 'danger' : 'primary'" :loading="afterSaving" @click="submitAfterSale">提交</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.oid {
  color: var(--ink-2);
  font-size: 12px;
}

.ml {
  margin-left: 6px;
}

.uid {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--ink-3);
}

.voucher {
  width: 90px;
  height: 90px;
  object-fit: cover;
  border-radius: 8px;
}
</style>
