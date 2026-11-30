<script setup lang="ts">
/**
 * O-08 爱心值台账（改动文档 3.7）：校验卡 + 账户 / 流水两 Tab。
 *
 * 单位铁律：balance / amount 是「爱心值个数（整数）」，不是「分」——
 * 展示直接用数字，绝不能过 fen2yuan()（差 100 倍）。
 */
import { onMounted, ref } from 'vue'
import { loveApi, type LoveAccount, type LoveCheck, type LoveTransaction } from '@/api/love'
import { LOVE_TX_TYPE } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import Pager from '@/components/Pager.vue'

const tab = ref('accounts')
const tabs = [
  { key: 'accounts', name: '账户' },
  { key: 'txs', name: '流水' },
]

const loading = ref(false)
const accounts = ref<LoveAccount[]>([])
const txs = ref<LoveTransaction[]>([])
const check = ref<LoveCheck | null>(null)
const userFilter = ref('')
const typeFilter = ref('all')
const accPageNum = ref(1)
const accTotal = ref(0)
const txPageNum = ref(1)
const txTotal = ref(0)

const typeTabs = [
  { key: 'all', name: '全部类型' },
  { key: 'commission', name: '卖货佣金' },
  { key: 'referral', name: '推荐奖励' },
  { key: 'first_order', name: '首单奖励' },
  { key: 'daily_stay', name: '每日暖心（仅可捐赠）' },
  { key: 'donate', name: '爱心捐赠' },
  { key: 'duration', name: '公益时长' },
  { key: 'buy_bonus', name: '买货赠送（已停发）' },
  { key: 'exchange', name: '兑换消耗' },
  { key: 'exchange_refund', name: '兑换退回' },
  { key: 'self_deduct', name: '自购抵扣（历史）' },
]

async function loadCheck(): Promise<void> {
  check.value = await loveApi.check()
}

async function loadAccounts(): Promise<void> {
  loading.value = true
  try {
    const res = await loveApi.accounts({ keyword: userFilter.value.trim(), pageNum: accPageNum.value, pageSize: 20 })
    accounts.value = res.list
    accTotal.value = res.total
  } finally {
    loading.value = false
  }
}

async function loadTxs(): Promise<void> {
  loading.value = true
  try {
    const res = await loveApi.transactions({
      userId: userFilter.value.trim(),
      type: typeFilter.value,
      pageNum: txPageNum.value,
      pageSize: 20,
    })
    txs.value = res.list
    txTotal.value = res.total
  } finally {
    loading.value = false
  }
}

function load(): void {
  loadCheck()
  if (tab.value === 'accounts') loadAccounts()
  else loadTxs()
}

function txTone(direction: number): 'g' | 'r' {
  // 问题8：收入一定是绿色 +X，支出橙红 -X；用 Number() 兜底老数据的字符串方向
  return Number(direction) === 1 ? 'g' : 'r'
}

onMounted(load)
</script>

<template>
  <div class="page">
    <!-- 每日对账入口：校验卡 -->
    <div class="check-card" :class="check?.balanced === false ? 'bad' : 'ok'">
      <template v-if="check">
        <div class="check-item">
          <div class="v">{{ check.accounts }}</div>
          <div class="k">账户数</div>
        </div>
        <div class="check-item">
          <div class="v">{{ check.transactions }}</div>
          <div class="k">流水笔数</div>
        </div>
        <div class="check-item">
          <div class="v">{{ check.totalBalance }}</div>
          <div class="k">合计余额（爱心值）</div>
        </div>
        <div class="check-item">
          <div class="v">{{ check.totalIn }} / {{ check.totalOut }}</div>
          <div class="k">累计发放 / 消耗</div>
        </div>
        <div class="check-result">
          <template v-if="check.balanced">✓ 账实相符</template>
          <template v-else>✗ 发现 {{ check.mismatch.length }} 个账户不平</template>
        </div>
      </template>
    </div>

    <el-alert
      v-if="check && !check.balanced"
      type="error"
      :closable="false"
      show-icon
      class="mb"
      title="存在余额与流水不平的账户，明细如下"
    >
      <el-table :data="check.mismatch" size="small" border>
        <el-table-column label="用户" min-width="90" prop="userId" />
        <el-table-column label="账户余额" min-width="90" prop="balance" />
        <el-table-column label="累计发放" min-width="90" prop="totalIn" />
        <el-table-column label="累计消耗" min-width="90" prop="totalOut" />
        <el-table-column label="流水合计入 / 出" min-width="120">
          <template #default="{ row }">{{ row.flowIn }} / {{ row.flowOut }}</template>
        </el-table-column>
        <el-table-column label="原因" min-width="200" prop="reason" />
      </el-table>
    </el-alert>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="tab" :options="tabs" @update:model-value="load" />
        <div class="spacer" />
        <el-input
          v-model="userFilter"
          placeholder="用户 ID"
          clearable
          style="width: 140px"
          @keyup.enter="load"
          @clear="load"
        />
        <FilterTabs v-if="tab === 'txs'" v-model="typeFilter" :options="typeTabs" @update:model-value="loadTxs" />
        <el-button type="primary" @click="load">查询</el-button>
      </div>

      <!-- 账户 -->
      <el-table v-if="tab === 'accounts'" v-loading="loading" :data="accounts" empty-text="暂无账户" style="width: 100%">
        <el-table-column label="用户" min-width="110">
          <template #default="{ row }"><span class="text-dim">#</span>{{ row.userId }}</template>
        </el-table-column>
        <el-table-column label="余额（爱心值）" min-width="130">
          <template #default="{ row }"><b class="love-num">{{ row.balance }}</b></template>
        </el-table-column>
        <el-table-column label="可换零钱" min-width="100">
          <template #default="{ row }">{{ row.exchangeableBalance }}</template>
        </el-table-column>
        <el-table-column label="仅可捐赠" min-width="100">
          <template #default="{ row }">
            <span :class="row.giftBalance ? 'gift-only' : 'text-dim'">{{ row.giftBalance }}</span>
          </template>
        </el-table-column>
        <el-table-column label="累计发放" min-width="100" prop="totalIn" />
        <el-table-column label="累计消耗" min-width="100" prop="totalOut" />
        <el-table-column label="账户恒等式" min-width="110">
          <template #default="{ row }">
            <StatusBadge :tone="row.balanced ? 'g' : 'r'" :text="row.balanced ? '相符' : '不平'" />
          </template>
        </el-table-column>
        <el-table-column label="开通时间" min-width="150" prop="createTime" />
        <el-table-column label="最近变动" min-width="150" prop="updateTime" />
      </el-table>
      <Pager
        v-if="tab === 'accounts'"
        v-model:page-num="accPageNum"
        :total="accTotal"
        :page-size="20"
        unit="个账户"
        @update:page-num="loadAccounts"
      />

      <!-- 流水 -->
      <el-table v-else v-loading="loading" :data="txs" empty-text="暂无流水" style="width: 100%">
        <el-table-column label="流水号" min-width="80" prop="id" />
        <el-table-column label="用户" min-width="90">
          <template #default="{ row }"><span class="text-dim">#</span>{{ row.userId }}</template>
        </el-table-column>
        <el-table-column label="类型" min-width="110">
          <template #default="{ row }">{{ row.typeText || LOVE_TX_TYPE[row.type] || row.type }}</template>
        </el-table-column>
        <el-table-column label="方向" min-width="70">
          <template #default="{ row }">
            <StatusBadge :tone="txTone(Number(row.direction) === 1 ? 1 : -1)" :text="row.directionText" />
          </template>
        </el-table-column>
        <el-table-column label="爱心值" min-width="100">
          <template #default="{ row }">
            <!--
              正负号只由 direction 决定（问题8）：
              「每日暖心」是收入（direction=1），必须显示 +X。
              优先用服务端下发的 sign / amountText，字段缺失时按 Number(direction) 兜底 ——
              老数据 direction 可能是字符串 '1'，用 === 1 会恒为 false 把收入显示成减号。
            -->
            <span class="love-num" :class="txTone(Number(row.direction) === 1 ? 1 : -1) === 'g' ? 'in' : 'out'">
              <!-- 符号与服务端 txView 保持同一字符（'+' / '-'），别用 U+2212 减号，否则和流水导出对不上 -->
              {{ row.sign ?? (Number(row.direction) === 1 ? '+' : '-') }}{{ row.amount }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="变动后余额" min-width="100" prop="balanceAfter" />
        <el-table-column label="换算基数" min-width="100">
          <template #default="{ row }"><span class="price"><i>¥</i>{{ row.baseText ?? fen2yuan(row.baseFen) }}</span></template>
        </el-table-column>
        <el-table-column label="汇率" min-width="70" prop="loveRate" />
        <el-table-column label="关联单号" min-width="150" prop="refNo" />
        <el-table-column label="时间" min-width="150" prop="createTime" />
      </el-table>
      <Pager
        v-if="tab === 'txs'"
        v-model:page-num="txPageNum"
        :total="txTotal"
        :page-size="20"
        unit="笔流水"
        @update:page-num="loadTxs"
      />
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.mb {
  margin-bottom: 12px;
}

.check-card {
  display: flex;
  align-items: center;
  gap: 28px;
  margin-bottom: 12px;
  padding: 16px 22px;
  background: var(--surface, #fff);
  border: 1px solid var(--line);
  border-radius: var(--radius, 10px);

  &.ok .check-result {
    background: #eaf3de;
    color: #3b6d11;
  }

  &.bad {
    border-color: #e4b8b8;

    .check-result {
      background: #fbeaea;
      color: #a32d2d;
    }
  }

  .check-item {
    .v {
      font-size: 22px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
    }

    .k {
      margin-top: 2px;
      font-size: 12px;
      color: var(--ink-3);
    }
  }

  .check-result {
    margin-left: auto;
    padding: 8px 16px;
    border-radius: 8px;
    font-size: 14px;
    font-weight: 600;
  }
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);

  .spacer {
    flex: 1;
  }
}

.love-num {
  font-family: 'DIN Alternate', 'SF Mono', monospace;
  font-weight: 600;
  font-variant-numeric: tabular-nums;

  &.in {
    color: #3b6d11;
  }

  &.out {
    color: var(--amber, #c96a20);
  }
}

/* 签到积分：不可换零钱，单独标色提醒运营 */
.gift-only {
  color: #c96a20;
  font-weight: 600;
}

.price {
  i {
    font-style: normal;
    font-size: 12px;
    margin-right: 1px;
  }
}

.text-dim {
  color: var(--ink-3);
}
</style>
