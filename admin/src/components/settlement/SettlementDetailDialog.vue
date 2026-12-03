<script setup lang="ts">
import { ref, watch } from 'vue'
import { settlementApi, type SettlementDetail } from '@/api/settlement'
import { fen2yuan } from '@/utils/money'
import { safeUrl } from '@/utils/safe'

const props = defineProps<{
  modelValue: boolean
  settlementNo: string
}>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const detail = ref<SettlementDetail | null>(null)
const loading = ref(false)
const failed = ref(false)

async function load(): Promise<void> {
  if (!props.settlementNo) return
  loading.value = true
  failed.value = false
  detail.value = null
  try {
    detail.value = await settlementApi.detail(props.settlementNo)
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.modelValue, props.settlementNo] as const,
  ([visible]) => {
    if (visible) load()
  },
  { immediate: true },
)
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="商家结算明细"
    width="720px"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template v-if="detail">
      <el-descriptions :column="2" border size="small">
        <el-descriptions-item label="结算单号">{{ detail.settlementNo }}</el-descriptions-item>
        <el-descriptions-item label="店铺">{{ detail.shopName }}</el-descriptions-item>
        <el-descriptions-item label="来源订单">{{ detail.orderNo }}</el-descriptions-item>
        <el-descriptions-item label="类型">{{ detail.sourceTypeText }}</el-descriptions-item>
        <el-descriptions-item label="商品销售额（不含运费）"><span class="price"><i class="cny">¥</i>{{ fen2yuan(detail.gmvFen) }}</span></el-descriptions-item>
        <el-descriptions-item label="运费"><span class="price"><i class="cny">¥</i>{{ fen2yuan(detail.freightFen) }}</span></el-descriptions-item>
        <el-descriptions-item label="扣费"><span class="price neg"><i class="cny">-¥</i>{{ fen2yuan(detail.feeFen) }}</span></el-descriptions-item>
        <el-descriptions-item label="应付/回冲">
          <span class="price" :class="{ neg: detail.actualFen < 0 }"><i class="cny">{{ detail.actualFen < 0 ? '-¥' : '¥' }}</i>{{ fen2yuan(Math.abs(detail.actualFen)) }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="抵扣欠款"><span class="price"><i class="cny">¥</i>{{ fen2yuan(detail.deductDebtFen) }}</span></el-descriptions-item>
        <el-descriptions-item label="确认时间">{{ detail.confirmTime || '—' }}</el-descriptions-item>
        <el-descriptions-item label="打款时间">{{ detail.paidTime || '—' }}</el-descriptions-item>
        <el-descriptions-item label="结清时间">{{ detail.settleTime || '—' }}</el-descriptions-item>
        <el-descriptions-item label="打款凭证">
          <el-link v-if="safeUrl(detail.voucherUrl)" :href="safeUrl(detail.voucherUrl)" target="_blank" rel="noopener noreferrer" type="primary">查看凭证</el-link>
          <span v-else>—</span>
        </el-descriptions-item>
        <el-descriptions-item label="备注" :span="2">{{ detail.remark || '—' }}</el-descriptions-item>
      </el-descriptions>

      <div class="sec-title">订单商品</div>
      <el-table :data="detail.order?.items ?? []" size="small" border empty-text="无关联订单明细">
        <el-table-column label="商品" min-width="160" prop="goodsName" />
        <el-table-column label="规格" min-width="100" prop="spec" />
        <el-table-column label="数量" width="70" prop="qty" />
        <el-table-column label="单价" width="100">
          <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.priceFen) }}</span></template>
        </el-table-column>
        <el-table-column label="农户" min-width="120" prop="farmerName" />
      </el-table>

      <div class="sec-title">状态证据</div>
      <el-table :data="detail.stateHistory" size="small" border empty-text="暂无状态流水">
        <el-table-column label="状态" width="90">
          <template #default="{ row }">{{ ['待确认', '已确认', '已打款', '已结清', '已回冲'][row.status] || row.status }}</template>
        </el-table-column>
        <el-table-column label="时间" min-width="160" prop="time" />
        <el-table-column label="操作人" min-width="110" prop="operatorName" />
        <el-table-column label="说明" min-width="180" prop="note" />
      </el-table>
    </template>
    <div v-else v-loading="loading" class="detail-state">
      <el-empty v-if="failed" description="加载失败，点此重试">
        <el-button type="primary" size="small" @click="load">重试</el-button>
      </el-empty>
    </div>
  </el-dialog>
</template>

<style scoped>
.detail-state { min-height: 120px; }
.sec-title { margin: 16px 0 10px; font-weight: 500; }
/* 负向金额（扣费 / 回冲）：serif 保留，仅文字转红 */
.price.neg { color: var(--red); }
</style>
