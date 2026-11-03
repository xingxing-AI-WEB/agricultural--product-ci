<script setup lang="ts">
/**
 * 货款结算（商家视角，只读）
 *
 * 打款由平台操作：门店按 settlementEngine 一单一行记账（status 0 待打款），
 * 农户按结算周期打款。商家在这里关心三件事：待打款多少、已结多少、每笔扣了什么费。
 * 数据来源后端已归一成同一行结构，前端不用区分身份。
 */
import { onMounted, ref } from 'vue'
import { merchantApi, type MerchantSettlementPage } from '@/api/merchant'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'

const loading = ref(false)
const data = ref<MerchantSettlementPage | null>(null)

const yuan = (fen: number): string => `¥${fen2yuan(fen)}`

onMounted(async () => {
  loading.value = true
  try {
    data.value = await merchantApi.settlements()
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="page" v-loading="loading">
    <div class="kpi-row">
      <div class="kpi warn">
        <div class="kpi-v">{{ yuan(data?.summary.pendingFen ?? 0) }}</div>
        <div class="kpi-k">待打款（{{ data?.summary.pendingCount ?? 0 }} 笔）</div>
      </div>
      <div class="kpi">
        <div class="kpi-v">{{ yuan(data?.summary.paidFen ?? 0) }}</div>
        <div class="kpi-k">累计已结（{{ data?.summary.paidCount ?? 0 }} 笔）</div>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <el-table :data="data?.list ?? []" empty-text="还没有结算记录，卖出商品并过结算周期后这里会出账" style="width: 100%">
        <el-table-column label="结算单号" min-width="150" prop="settlementNo" />
        <el-table-column label="周期 / 记账日" min-width="130" prop="periodText" />
        <el-table-column label="订单数" width="80" prop="orderCount" />
        <el-table-column label="销售金额" min-width="100">
          <template #default="{ row }">{{ yuan(row.gmvFen) }}</template>
        </el-table-column>
        <el-table-column label="扣减" min-width="90">
          <template #default="{ row }">
            <span :class="{ dim: row.feeFen === 0 }">{{ row.feeFen > 0 ? '-' + yuan(row.feeFen) : '¥0.00' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="实收金额" min-width="100">
          <template #default="{ row }">
            <b>{{ yuan(row.amountFen) }}</b>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <span class="st" :class="row.paid ? 'ok' : 'wait'">{{ row.statusText }}</span>
          </template>
        </el-table-column>
        <el-table-column label="备注" min-width="160" prop="remark" show-overflow-tooltip />
      </el-table>
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.kpi-row {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 12px;
  margin-bottom: 12px;
}

.kpi {
  padding: 16px 18px;
  background: var(--surface, #fff);
  border: 1px solid var(--line);
  border-radius: var(--radius, 10px);
}

.kpi.warn {
  border-color: rgba(214, 69, 65, 0.35);
  background: rgba(214, 69, 65, 0.04);
}

.kpi-v {
  font-size: 22px;
  font-weight: 600;

  &.warn {
    color: #d64541;
  }
}

.kpi.warn .kpi-v {
  color: #d64541;
}

.kpi-k {
  margin-top: 4px;
  font-size: 12px;
  color: var(--ink-3);
}

.dim {
  color: var(--ink-3);
}

.st {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 6px;

  &.ok {
    color: #2e7d32;
    background: rgba(46, 125, 50, 0.08);
  }

  &.wait {
    color: #d97a2e;
    background: rgba(217, 122, 46, 0.1);
  }
}
</style>
