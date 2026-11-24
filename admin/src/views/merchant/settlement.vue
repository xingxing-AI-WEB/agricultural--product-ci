<script setup lang="ts">
/**
 * 货款结算（商家视角，只读）
 *
 * 打款由平台操作：店铺按 settlementEngine 一单一行记账（status 0 待打款），
 * 农户按结算周期打款。商家在这里关心三件事：待打款多少、已结多少、每笔扣了什么费。
 * 数据来源后端已归一成同一行结构，前端不用区分身份。
 */
import { onMounted, ref } from 'vue'
import { merchantApi, type MerchantSettlementPage } from '@/api/merchant'
import { BIZ } from '@/config/constants'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'

const loading = ref(false)
const loadError = ref('')
const data = ref<MerchantSettlementPage | null>(null)
const pageNum = ref(1)
const total = ref(0)

const yuan = (fen: number): string => `¥${fen2yuan(fen)}`
const compact = (fen: number): string => formatAmountCompact(fen)

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    data.value = await merchantApi.settlements({ pageNum: pageNum.value, pageSize: BIZ.PAGE_SIZE }, true)
    total.value = data.value.total
  } catch (e) {
    // 同 shop.vue：40305（平台账号误入）/ 店铺停用 等要给出原因，
    // 不能让异常直接冒到 mounted 变成未捕获错误。
    loadError.value = (e as Error)?.message || '结算数据加载失败'
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="page" v-loading="loading">
    <el-alert
      v-if="loadError"
      type="warning"
      :closable="false"
      show-icon
      title="结算数据暂时取不到"
      :description="loadError"
      style="margin-bottom: 16px"
    />
    <div v-if="!loadError" class="kpi-row">
      <div class="kpi warn">
        <div class="kpi-v">{{ compact(data?.summary.pendingFen ?? 0) }}</div>
        <div class="kpi-k">待收货款（{{ data?.summary.pendingCount ?? 0 }} 笔）</div>
      </div>
      <div class="kpi">
        <div class="kpi-v">{{ compact(data?.summary.paidFen ?? 0) }}</div>
        <div class="kpi-k">累计已到账（{{ data?.summary.paidCount ?? 0 }} 笔）</div>
      </div>
    </div>

    <PanelCard v-if="!loadError" body-class="no-pad">
      <el-table :data="data?.list ?? []" empty-text="还没有结算记录，卖出商品并过结算周期后这里会出账" style="width: 100%">
        <el-table-column label="结算编号" min-width="150" prop="settlementNo" />
        <el-table-column label="结算时间" min-width="130" prop="periodText" />
        <el-table-column label="订单数" width="80" prop="orderCount" />
        <el-table-column label="卖货金额" min-width="100">
          <template #default="{ row }">{{ yuan(row.gmvFen) }}</template>
        </el-table-column>
        <el-table-column label="平台服务费" min-width="110">
          <template #default="{ row }">
            <span :class="{ dim: row.feeFen === 0 }">{{ row.feeFen > 0 ? '-' + yuan(row.feeFen) : '¥0.00' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="本单到账" min-width="100">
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
      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="BIZ.PAGE_SIZE"
        unit="张结算单"
        @update:page-num="load"
      />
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
