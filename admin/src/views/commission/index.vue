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
import { useRoute } from 'vue-router'
import {
  commissionApi,
  type CommissionItem,
  type CommissionSummary,
} from '@/api/community'
import { COMMISSION_STATUS, COMMISSION_TYPE } from '@/config/constants'
import { fen2yuan, formatAmountCompact } from '@/utils/money'
import { ratio2pctText } from '@/utils/rate'
import PanelCard from '@/components/PanelCard.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import KpiCard from '@/components/KpiCard.vue'
import Pager from '@/components/Pager.vue'
import CopyText from '@/components/CopyText.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const loading = ref(false)
const list = ref<CommissionItem[]>([])
const summary = ref<CommissionSummary | null>(null)
const statusFilter = ref('all')
/**
 * 统一检索关键词：订单号 / 下单用户昵称 / 受益人昵称 / 双方用户 ID
 *
 * 原来只有「订单号」和「受益人 ID」两个输入框，而昵称在台账里是脱敏的（张**三），
 * 运营手上的线索偏偏是昵称 —— 看得见、搜不到，只能靠精确 ID，等于查不了人。
 * 服务端检索走真实昵称、展示仍走脱敏，两头都不冲突。
 */
const keywordInput = ref(String(useRoute().query.keyword ?? ''))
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

/** 比例读分账配置（后端下发），未配置明示「未配置」，不兜默认值 */
const rateText = computed(() => summary.value?.rateText ?? '未配置')

function statusMeta(status: number) {
  return COMMISSION_STATUS[status] ?? { text: '未知', tone: 'n' as const }
}

function typeName(type: number): string {
  return COMMISSION_TYPE[type] ?? '佣金'
}

const loadGuard = createLoadGuard()

async function loadList(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await commissionApi.list({
      status: statusFilter.value,
      // 一级分销口径：页面只看 DIST；历史代理佣金由后端硬过滤
      commissionType: '1',
      keyword: keywordInput.value.trim(),
      pageNum: pageNum.value,
      pageSize: 20,
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
    freedCount.value = res.freedCount ?? 0
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

async function loadSummary(): Promise<void> {
  summary.value = await commissionApi.summary()
}

function load(): Promise<void> {
  // 聚合器必须返回 Promise，否则两个子加载的异常会变成未捕获的 rejection
  return Promise.all([loadList(), loadSummary()]).then(() => undefined)
}

function resetFilters(): void {
  statusFilter.value = 'all'
  keywordInput.value = ''
  pageNum.value = 1
  load()
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <!-- 页面标题独立成行（设计稿 A11） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">分销佣金</div>
        <div class="ph-sub">一级分销，只记账不发现金；佣金冻结期满解冻后按汇率折算爱心值发放</div>
      </div>
    </div>

    <!-- 只记账提示 -->
    <el-alert
      type="warning"
      :closable="false"
      show-icon
      title="分销只记账，不发现金"
      :description="summary?.notice ?? '佣金冻结期满解冻后按汇率折算爱心值，不发现金；爱心值可在平台内兑换零钱。'"
    />

    <!-- 汇总：7 张 KPI（设计稿 A11，KpiCard 28px serif；金额 amber） -->
    <div class="kpi-row">
      <KpiCard
        label="佣金合计"
        :value="formatAmountCompact(summary?.totalFen ?? 0)"
        icon="Money"
        icon-bg="#b45309"
        hint="记账口径：冻结中 + 已解冻 + 已失效的合计"
        class="kpi-money"
      />
      <KpiCard
        label="冻结中"
        :value="formatAmountCompact(summary?.pendingFen ?? 0)"
        icon="Lock"
        icon-bg="#d97706"
        :delta-text="`当前 T+${summary?.freezeDays ?? 7}`"
        class="kpi-money"
      />
      <KpiCard
        label="已解冻（折爱心值）"
        :value="formatAmountCompact(summary?.payableFen ?? 0)"
        icon="Coin"
        icon-bg="#2e6b4a"
        hint="解冻时按分账配置的爱心值汇率折算爱心值发放，现金侧不再另发"
        class="kpi-money"
      />
      <KpiCard
        label="已失效（退款）"
        :value="formatAmountCompact(summary?.invalidFen ?? 0)"
        icon="RefreshLeft"
        icon-bg="#52525b"
        hint="订单退款后该笔佣金自动失效"
        class="kpi-money"
      />
      <KpiCard
        label="佣金笔数"
        :value="summary?.recordCount ?? 0"
        unit="笔"
        icon="Tickets"
        icon-bg="#2e6b4a"
      />
      <KpiCard
        label="受益人数"
        :value="summary?.distributorCount ?? 0"
        unit="人"
        icon="User"
        icon-bg="#2563eb"
        hint="含出单人（推广份额）与直接推荐人（推荐奖励）"
      />
      <KpiCard
        label="爱心推广员科目比例"
        :value="rateText"
        icon="PieChart"
        icon-bg="#2e6b4a"
        hint="比例来自分账参数配置（三层就近生效），未配置时显示「未配置」，不兜默认值"
        class="kpi-rate"
      />
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="statusFilter" :options="statusTabs" @update:model-value="loadList" />
        <div class="spacer" />
        <el-input
          v-model="keywordInput"
          placeholder="订单号 / 昵称 / 用户 ID"
          clearable
          style="width: 230px"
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
        <el-table-column label="下单用户" min-width="130">
          <template #default="{ row }">
            {{ row.fromUserName }}
            <CopyText :value="row.fromUserId" label="下单用户 ID" class="uid">#{{ row.fromUserId }}</CopyText>
          </template>
        </el-table-column>
        <el-table-column label="受益用户（出单人 / 直接推荐人）" min-width="180">
          <template #default="{ row }">
            {{ row.toUserName }}
            <CopyText :value="row.toUserId" label="受益用户 ID" class="uid">#{{ row.toUserId }}</CopyText>
          </template>
        </el-table-column>
        <el-table-column label="计佣基数" min-width="110">
          <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.baseFen) }}</span></template>
        </el-table-column>
        <el-table-column label="比例" min-width="80">
          <template #default="{ row }">{{ ratio2pctText(row.rate) }}</template>
        </el-table-column>
        <el-table-column label="佣金" min-width="110">
          <template #default="{ row }"><span class="price strong"><i class="cny">¥</i>{{ fen2yuan(row.amountFen) }}</span></template>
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
          昵称按合规要求脱敏展示，检索框可直接输入完整昵称或用户 ID 定位。
        </span>
      </div>
    </PanelCard>

    <!-- 受益人 Top -->
    <PanelCard title="受益人排行（Top 10）" class="mt">
      <el-table :data="summary?.top ?? []" size="small" empty-text="暂无数据" style="width: 100%">
        <el-table-column label="受益人" min-width="180">
          <template #default="{ row }">
            {{ row.nickname }}
            <CopyText :value="row.userId" label="受益用户 ID" class="uid">#{{ row.userId }}</CopyText>
          </template>
        </el-table-column>
        <el-table-column label="佣金笔数" min-width="110" prop="count" />
        <el-table-column label="累计佣金" min-width="120">
          <template #default="{ row }"><span class="price strong"><i class="cny">¥</i>{{ row.amountText }}</span></template>
        </el-table-column>
        <el-table-column label="其中冻结中" min-width="120">
          <template #default="{ row }"><span class="price warn-text"><i class="cny">¥</i>{{ row.frozenText }}</span></template>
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
.mt {
  margin-top: 12px;
}

.mt-alert {
  margin-top: 12px;
}

/* 7 张 KPI 一行（设计稿 A11）；KpiCard 自带 28px serif 数值 */
.kpi-row {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 12px;
}

/* 金额卡：serif + amber（与 .price 同一体系），单位仍是灰字 */
:deep(.kpi-money .num) {
  color: var(--amber-600);
}

/* 比例卡：品牌绿 */
:deep(.kpi-rate .num) {
  color: var(--green-700);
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
  color: var(--amber-600);
}

.text-dim {
  color: var(--ink-3);
}

.uid {
  margin-left: 4px;
  font-size: 12px;
  color: var(--ink-3);
}

.strong {
  font-weight: 600;
}
</style>
