<script setup lang="ts">
/**
 * 分销佣金台账（只记账）
 *
 * 口径与后端一致（单轨，2026-10-27 拍板）：
 *   比例来自分账参数配置（三层就近生效，未配置显示「未配置」），无硬编码；
 *   佣金解冻时按汇率折算爱心值发放，现金侧不另发佣金；
 *   页面不设任何出款入口。
 */
import { computed, onMounted, ref } from 'vue'
import {
  commissionApi,
  type CommissionItem,
  type CommissionSummary,
} from '@/api/community'
import { COMMISSION_STATUS, COMMISSION_TYPE } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'

const loading = ref(false)
const list = ref<CommissionItem[]>([])
const summary = ref<CommissionSummary | null>(null)
const statusFilter = ref('all')
const typeFilter = ref('1')
const orderNoInput = ref('')
const toUserInput = ref('')
const freedCount = ref(0)
const pageNum = ref(1)
const total = ref(0)

const statusTabs = [
  { key: 'all', name: '全部' },
  { key: '0', name: '冻结中' },
  { key: '1', name: '已解冻' },
  { key: '2', name: '已结算' },
  { key: '3', name: '已失效' },
]

const typeTabs = [
  { key: '1', name: '分销佣金' },
  { key: '2', name: '区域代理佣金' },
  { key: 'all', name: '全部类型' },
]

/** 比例读分账配置（后端下发），未配置明示「未配置」，不兜默认值 */
const rateText = computed(() => summary.value?.rateText ?? '未配置')

function statusMeta(status: number) {
  return COMMISSION_STATUS[status] ?? { text: '未知', tone: 'n' as const }
}

function typeName(type: number): string {
  return COMMISSION_TYPE[type] ?? '佣金'
}

async function loadList(): Promise<void> {
  loading.value = true
  try {
    const res = await commissionApi.list({
      status: statusFilter.value,
      commissionType: typeFilter.value === 'all' ? '' : typeFilter.value,
      orderNo: orderNoInput.value.trim(),
      toUserId: toUserInput.value.trim(),
      pageNum: pageNum.value,
      pageSize: 20,
    })
    list.value = res.list
    total.value = res.total
    freedCount.value = res.freedCount ?? 0
  } finally {
    loading.value = false
  }
}

async function loadSummary(): Promise<void> {
  summary.value = await commissionApi.summary()
}

function load(): void {
  loadList()
  loadSummary()
}

function resetFilters(): void {
  statusFilter.value = 'all'
  typeFilter.value = '1'
  orderNoInput.value = ''
  toUserInput.value = ''
  pageNum.value = 1
  load()
}

onMounted(load)
</script>

<template>
  <div class="page">
    <!-- 只记账提示 -->
    <el-alert
      class="mb"
      type="warning"
      :closable="false"
      show-icon
      title="分销只记账，不发现金"
      :description="summary?.notice ?? '佣金冻结期满解冻后按汇率折算爱心值，不发现金；爱心值可在平台内兑换零钱。'"
    />

    <!-- 汇总 -->
    <div class="kpi-row">
      <div class="kpi kpi-total">
        <div class="kpi-v"><i>¥</i>{{ summary?.totalText ?? '0.00' }}</div>
        <div class="kpi-k">应付佣金合计（记账口径）</div>
      </div>
      <div class="kpi kpi-warn">
        <div class="kpi-v"><i>¥</i>{{ summary?.pendingText ?? '0.00' }}</div>
        <div class="kpi-k">冻结中（待 {{ summary?.freezeDays ?? 7 }} 天）</div>
      </div>
      <div class="kpi kpi-green">
        <div class="kpi-v"><i>¥</i>{{ summary?.payableText ?? '0.00' }}</div>
        <div class="kpi-k">已解冻（折爱心值）</div>
      </div>
      <div class="kpi kpi-gray">
        <div class="kpi-v"><i>¥</i>{{ summary?.invalidText ?? '0.00' }}</div>
        <div class="kpi-k">已失效（退款）</div>
      </div>
      <div class="kpi">
        <div class="kpi-v">{{ summary?.recordCount ?? 0 }}</div>
        <div class="kpi-k">佣金笔数</div>
      </div>
      <div class="kpi">
        <div class="kpi-v">{{ summary?.distributorCount ?? 0 }}</div>
        <div class="kpi-k">受益人数</div>
      </div>
      <div class="kpi kpi-rate">
        <div class="kpi-v">{{ rateText }}</div>
        <div class="kpi-k">{{ summary?.level === 1 ? '一级分销' : `${summary?.level} 级分销` }}比例</div>
      </div>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="loadList" />
        <FilterTabs v-model="typeFilter" :options="typeTabs" @update:model-value="loadList" />
        <div class="spacer" />
        <el-input
          v-model="orderNoInput"
          placeholder="订单号"
          clearable
          style="width: 170px"
          @keyup.enter="loadList"
          @clear="loadList"
        />
        <el-input
          v-model="toUserInput"
          placeholder="受益人 ID"
          clearable
          style="width: 130px"
          @keyup.enter="loadList"
          @clear="loadList"
        />
        <el-button type="primary" @click="loadList">查询</el-button>
        <el-button @click="resetFilters">重置</el-button>
      </div>

      <el-alert
        v-if="freedCount > 0"
        class="freed-tip"
        type="success"
        :closable="false"
        show-icon
        :title="`本次查询有 ${freedCount} 笔佣金冻结到期，已自动解冻（按汇率折算爱心值，未发现金）`"
      />

      <el-table v-loading="loading" :data="list" empty-text="暂无佣金记录" style="width: 100%">
        <el-table-column label="订单号" min-width="170" prop="orderNo" />
        <el-table-column label="类型" min-width="110">
          <template #default="{ row }">{{ typeName(row.type) }}</template>
        </el-table-column>
        <el-table-column label="份额角色" min-width="100">
          <template #default="{ row }">
            <span v-if="row.shareRoleText">{{ row.shareRoleText }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="来源用户（受邀）" min-width="130">
          <template #default="{ row }">{{ row.fromUserName }}<span class="text-dim"> #{{ row.fromUserId }}</span></template>
        </el-table-column>
        <el-table-column label="受益用户（邀请人）" min-width="140">
          <template #default="{ row }">{{ row.toUserName }}<span class="text-dim"> #{{ row.toUserId }}</span></template>
        </el-table-column>
        <el-table-column label="计佣基数" min-width="110">
          <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.baseFen) }}</span></template>
        </el-table-column>
        <el-table-column label="比例" min-width="80">
          <template #default="{ row }">{{ (row.rate * 100).toFixed(0) }}%</template>
        </el-table-column>
        <el-table-column label="佣金" min-width="110">
          <template #default="{ row }"><span class="price strong"><i>¥</i>{{ fen2yuan(row.amountFen) }}</span></template>
        </el-table-column>
        <el-table-column label="状态" min-width="100">
          <template #default="{ row }">
            <StatusBadge :tone="statusMeta(row.status).tone" :text="statusMeta(row.status).text" />
          </template>
        </el-table-column>
        <el-table-column label="解冻时间" min-width="160">
          <template #default="{ row }">
            <span v-if="row.status === 0">{{ row.freezeUntilText }}</span>
            <span v-else class="text-dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="计提时间" min-width="160" prop="createTime" />
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="20"
        unit="笔佣金"
        @update:page-num="loadList"
      />

      <div class="table-foot">
        <span>共 {{ total }} 条</span>
        <span class="text-dim">
          计佣基数为商品金额，不含快递费；佣金池按「推广份额 / 推荐奖励」拆分，取整残差归本人；退款后该笔佣金自动失效。
        </span>
      </div>
    </PanelCard>

    <!-- 受益人 Top -->
    <PanelCard title="受益人排行（Top 10）" class="mt">
      <el-table :data="summary?.top ?? []" size="small" empty-text="暂无数据" style="width: 100%">
        <el-table-column label="受益人" min-width="180">
          <template #default="{ row }">{{ row.nickname }}<span class="text-dim"> #{{ row.userId }}</span></template>
        </el-table-column>
        <el-table-column label="佣金笔数" min-width="110" prop="count" />
        <el-table-column label="累计佣金" min-width="120">
          <template #default="{ row }"><span class="price strong"><i>¥</i>{{ row.amountText }}</span></template>
        </el-table-column>
        <el-table-column label="其中冻结中" min-width="120">
          <template #default="{ row }"><span class="warn-text">¥{{ row.frozenText }}</span></template>
        </el-table-column>
      </el-table>

      <el-alert
        class="mt-alert"
        type="info"
        :closable="false"
        show-icon
        title="为什么没有打款按钮"
        description="冻结到期即解冻并按汇率折算爱心值；平台不设现金打款出口，爱心值可在平台内兑换零钱。"
      />
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.mb {
  margin-bottom: 12px;
}

.mt {
  margin-top: 12px;
}

.mt-alert {
  margin-top: 12px;
}

.kpi-row {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 12px;
  margin-bottom: 12px;
}

.kpi {
  padding: 16px 18px;
  background: var(--surface, #fff);
  border: 1px solid var(--line);
  border-radius: var(--radius, 10px);

  .kpi-v {
    font-size: 22px;
    font-weight: 600;
    line-height: 1.2;

    i {
      font-size: 13px;
      font-style: normal;
      margin-right: 2px;
    }
  }

  .kpi-k {
    margin-top: 4px;
    font-size: 12px;
    color: var(--ink-3);
  }
}

.kpi-total .kpi-v {
  color: var(--green-700, #2e6b4a);
}
.kpi-warn .kpi-v {
  color: var(--amber, #c96a20);
}
.kpi-green .kpi-v {
  color: var(--green-600, #3d8f5f);
}
.kpi-gray .kpi-v {
  color: var(--ink-3);
}
.kpi-rate .kpi-v {
  color: var(--green-800, #17452e);
}

.freed-tip {
  margin: 12px 16px 0;
}

.table-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  font-size: 12px;
  color: var(--ink-2);
  border-top: 1px solid var(--line);
}

.warn-text {
  color: var(--amber, #c96a20);
}

.text-dim {
  color: var(--ink-3);
}

.strong {
  font-weight: 600;
}
</style>
