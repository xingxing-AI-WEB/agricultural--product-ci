<script setup lang="ts">
import type { SettlementItem, SettlementSummary } from '@/api/settlement'
import { BIZ, PERM } from '@/config/constants'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
import StatusBadge from '@/components/StatusBadge.vue'
import Pager from '@/components/Pager.vue'

defineProps<{
  list: SettlementItem[]
  summary: SettlementSummary | null
  loading: boolean
  total: number
  pageNum: number
}>()

const emit = defineEmits<{
  detail: [row: SettlementItem]
  action: [row: SettlementItem]
  'update:pageNum': [value: number]
}>()

function statusMeta(row: SettlementItem) {
  if (row.sourceType === 'refund_reverse' && row.status === 3) return { text: '已回冲', tone: 'r' as const }
  if (row.status === 0) return { text: '待确认', tone: 'o' as const }
  if (row.status === 1) return { text: '已确认', tone: 'b' as const }
  if (row.status === 2) return { text: '已打款', tone: 'g' as const }
  if (row.status === 4) return { text: '已回冲', tone: 'r' as const }
  return { text: '已结清', tone: 'n' as const }
}
</script>

<template>
  <div class="summary-row">
    <span>待确认/待打款 <b class="price">{{ formatAmountCompact(summary?.pendingFen ?? 0) }}</b>（{{ summary?.pendingCount ?? 0 }} 笔）</span>
    <span>已打款/已结清 <b class="price">{{ formatAmountCompact(summary?.paidFen ?? 0) }}</b>（{{ summary?.paidCount ?? 0 }} 笔）</span>
    <span>
      退款回冲
      <b class="price" :class="{ neg: (summary?.reversalFen ?? 0) < 0 }">{{ formatAmountCompact(summary?.reversalFen ?? 0) }}</b>
    </span>
  </div>

  <el-table v-loading="loading" :data="list" empty-text="订单确认收货并达到结算周期后会生成商家结算单" style="width: 100%">
    <el-table-column label="结算单号" min-width="180" prop="settlementNo" />
    <el-table-column label="店铺" min-width="150" prop="shopName" show-overflow-tooltip />
    <el-table-column label="来源订单" min-width="165" prop="orderNo" />
    <el-table-column label="类型" width="100">
      <template #default="{ row }">{{ row.sourceTypeText }}</template>
    </el-table-column>
    <el-table-column label="商品销售额（不含运费）" min-width="145">
      <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.gmvFen) }}</span></template>
    </el-table-column>
    <el-table-column label="运费" min-width="95">
      <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.freightFen) }}</span></template>
    </el-table-column>
    <el-table-column label="扣费" min-width="100">
      <template #default="{ row }"><span class="price neg"><i class="cny">-¥</i>{{ fen2yuan(row.feeFen) }}</span></template>
    </el-table-column>
    <el-table-column label="抵扣欠款" min-width="110">
      <template #default="{ row }">
        <span v-if="row.deductDebtFen" class="price neg"><i class="cny">-¥</i>{{ fen2yuan(row.deductDebtFen) }}</span>
        <span v-else class="text-dim">—</span>
      </template>
    </el-table-column>
    <el-table-column label="应付/回冲" min-width="115">
      <template #default="{ row }">
        <span class="price" :class="{ neg: row.actualFen < 0 }"><i class="cny">{{ row.actualFen < 0 ? '-¥' : '¥' }}</i>{{ fen2yuan(Math.abs(row.actualFen)) }}</span>
      </template>
    </el-table-column>
    <el-table-column label="状态" width="100">
      <template #default="{ row }">
        <StatusBadge :tone="statusMeta(row).tone" :text="statusMeta(row).text" />
      </template>
    </el-table-column>
    <el-table-column label="操作" width="150" fixed="right">
      <template #default="{ row }">
        <el-button link type="primary" @click="emit('detail', row)">明细</el-button>
        <el-button
          v-if="row.canHandle"
          v-perm="PERM.SETTLEMENT_CONFIRM"
          link
          type="success"
          @click="emit('action', row)"
        >{{ row.nextActionText }}</el-button>
      </template>
    </el-table-column>
  </el-table>
  <Pager
    :page-num="pageNum"
    :total="total"
    :page-size="BIZ.PAGE_SIZE"
    unit="张结算单"
    @update:page-num="emit('update:pageNum', $event)"
  />
</template>

<style scoped>
.summary-row {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
  padding: 12px 16px;
  color: var(--ink-2);
  border-bottom: 1px solid var(--line);
}
.summary-row b { font-weight: 600; }
/* 负向金额（扣费 / 抵扣 / 回冲）：serif 保留，仅文字转红 */
.price.neg { color: var(--red); }
.text-dim { color: var(--ink-3); }
</style>
