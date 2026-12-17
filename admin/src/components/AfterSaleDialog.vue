<script setup lang="ts">
/**
 * 售后审核弹窗（设计稿 A38 售后处理 = A35 弹窗态）
 *
 * 订单管理与发货与收货两页共用同一个审核弹窗，保证「通过登记退款 / 驳回」
 * 的口径、必填校验与不可撤销告警只有一份实现。
 *
 * 业务红线（不可弱化）：
 *   - 处理结果二选一：agree=通过并登记退款 / reject=驳回；
 *   - 驳回时备注必填（会同步给买家）；
 *   - 结果登记后不可撤销 —— 提交前二次确认；
 *   - 接口走 orderApi.handleAfterSale，服务端校验状态机（status=5）并落审计日志。
 */
import { reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { orderApi, type OrderDetail } from '@/api/order'
import { fen2yuan } from '@/utils/money'
import { formatDateTime } from '@/utils/date'
import CopyText from '@/components/CopyText.vue'

const emit = defineEmits<{ success: [] }>()

const visible = ref(false)
const loading = ref(false)
const saving = ref(false)
const detail = ref<OrderDetail | null>(null)

const form = reactive<{ result: 'agree' | 'reject'; remark: string }>({
  result: 'agree',
  remark: '',
})

/** 买家 / 商品 概要行：商品名 × 数量，多商品用顿号连接 */
function goodsSummary(d: OrderDetail): string {
  const items = d.items ?? []
  if (!items.length) return '—'
  return items.map((i) => `${i.goodsName} ×${i.qty}`).join('、')
}

/** 打开弹窗并拉取退款详情（列表行只有摘要，退款原因/凭证/时间要走详情接口） */
async function open(orderNo: string): Promise<void> {
  visible.value = true
  loading.value = true
  detail.value = null
  form.result = 'agree'
  form.remark = ''
  try {
    detail.value = await orderApi.detail(orderNo)
  } catch {
    /* request 层已提示；弹窗内保持空态 */
  } finally {
    loading.value = false
  }
}

async function submit(): Promise<void> {
  if (!detail.value || saving.value) return
  const remark = form.remark.trim()
  if (form.result === 'reject' && !remark) {
    ElMessage.warning('驳回时请填写备注，将同步给买家')
    return
  }
  const agree = form.result === 'agree'
  try {
    await ElMessageBox.confirm(
      agree
        ? '退款登记后不可撤销，通过后将按原路退回并通知买家，确认通过？'
        : '驳回原因将同步给买家，登记后不可撤销，确认驳回？',
      agree ? '通过并登记退款' : '确认驳回',
      {
        type: 'warning',
        confirmButtonText: agree ? '确认通过' : '确认驳回',
        cancelButtonText: '再看看',
      },
    )
  } catch {
    return
  }
  saving.value = true
  try {
    await orderApi.handleAfterSale({
      orderNo: detail.value.orderNo,
      result: form.result,
      remark,
    })
    ElMessage.success(agree ? '售后审核已通过，退款状态已登记' : '已驳回售后，买家会收到通知')
    visible.value = false
    emit('success')
  } catch {
    /* request 层已提示 */
  } finally {
    saving.value = false
  }
}

defineExpose({ open })
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="detail ? `售后审核 · ${detail.orderNo}` : '售后审核'"
    width="560px"
    :close-on-click-modal="false"
  >
    <div v-loading="loading" class="after-body">
      <!-- 警示文案：结果不可撤销（设计稿 A38 顶部告警条） -->
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="退款登记后不可撤销，通过后将按原路退回并通知买家。"
        class="mb12"
      />

      <div class="sec-title">退款详情</div>
      <el-descriptions v-if="detail" :column="1" size="small" border>
        <el-descriptions-item label="订单号">
          <CopyText :value="detail.orderNo" label="订单号" mono>{{ detail.orderNo }}</CopyText>
        </el-descriptions-item>
        <el-descriptions-item label="买家 / 商品">
          {{ detail.buyerName }} · {{ goodsSummary(detail) }}
        </el-descriptions-item>
        <el-descriptions-item label="退款金额">
          <span class="price"><i class="cny">¥</i>{{ fen2yuan(detail.refundAmountFen ?? detail.payAmountFen) }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="退款类型">{{ detail.refundScenarioText || '仅退款（不退货）' }}</el-descriptions-item>
        <el-descriptions-item label="退款原因">{{ detail.refundReason || '-' }}</el-descriptions-item>
        <el-descriptions-item label="原因分类">{{ detail.refundCategoryText || '-' }}</el-descriptions-item>
        <el-descriptions-item label="买家诉求">{{ detail.refundRemark || '-' }}</el-descriptions-item>
        <el-descriptions-item label="凭证图">
          <div v-if="detail.refundImages && detail.refundImages.length" class="voucher-list">
            <el-image
              v-for="(img, i) in detail.refundImages"
              :key="i"
              class="voucher"
              :src="img"
              :preview-src-list="detail.refundImages"
              :initial-index="i"
              preview-teleported
              fit="cover"
            />
          </div>
          <span v-else class="text-dim">无</span>
        </el-descriptions-item>
        <el-descriptions-item label="申请时间">
          {{ detail.refundApplyTime ? formatDateTime(detail.refundApplyTime) : '—' }}
        </el-descriptions-item>
      </el-descriptions>

      <el-form label-width="88px" class="mt12">
        <el-form-item label="处理结果" required>
          <el-radio-group v-model="form.result">
            <el-radio value="agree">通过，登记退款</el-radio>
            <el-radio value="reject">驳回</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="备注" :required="form.result === 'reject'">
          <div class="remark-wrap">
            <el-input
              v-model="form.remark"
              type="textarea"
              :rows="3"
              maxlength="200"
              placeholder="驳回时必填，将同步给买家"
            />
            <div class="remark-foot">
              <span class="text-dim">{{ form.result === 'reject' ? '驳回原因将同步给买家，请写清处理依据' : '备注仅内部留档；驳回时必填并同步买家' }}</span>
              <span class="text-dim">字数：{{ form.remark.length }} / 200</span>
            </div>
          </div>
        </el-form-item>
      </el-form>
    </div>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <!-- 通过态：次按钮一键切到驳回态；驳回态：只有确认驳回（设计稿 A38 两态） -->
      <template v-if="form.result === 'agree'">
        <el-button type="danger" @click="form.result = 'reject'">驳回</el-button>
        <el-button type="primary" :loading="saving" @click="submit">通过并登记退款</el-button>
      </template>
      <el-button v-else type="danger" :loading="saving" @click="submit">确认驳回</el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.mb12 {
  margin-bottom: 12px;
}

.mt12 {
  margin-top: 12px;
}

.sec-title {
  margin-bottom: 8px;
  font-size: var(--fs-sm);
  font-weight: 600;
  color: hsl(var(--foreground));
}

.voucher {
  width: 90px;
  height: 90px;
  object-fit: cover;
  border-radius: var(--radius-md);
  border: 1px solid hsl(var(--border));
}

.voucher-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.remark-wrap {
  width: 100%;
}

.remark-foot {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-top: 4px;
  font-size: var(--fs-xs);
}
</style>
