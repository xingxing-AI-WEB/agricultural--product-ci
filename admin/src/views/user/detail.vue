<script setup lang="ts">
/**
 * 用户详情（只读聚合）
 *
 * 一屏回答客服最常问的四个问题：
 *   1. 这个人是谁（昵称 / ID / 身份 / 上级邀请人）
 *   2. 他有多少爱心值、怎么来的（分桶 + 最近流水）
 *   3. 他有没有待入账的钱（佣金冻结、换零钱待打款）
 *   4. 他在平台留下了什么（订单 / 公益时长 / 捐赠 / 证书）
 *
 * 刻意不做写操作：发放爱心值要超管 + 原因 + 落日志，发放公益时长要走审核流，
 * 打款要看收款账户 —— 这些都不是「查看页」该顺手完成的事。
 * 顶部只给「带着 userId 跳过去」的入口，动作仍在原模块发生，权限点不会被绕过。
 */
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { userApi, type UserDetail } from '@/api/user'
import { fen2yuan } from '@/utils/money'
import { formatShortTime } from '@/utils/date'
import PanelCard from '@/components/PanelCard.vue'
import CopyText from '@/components/CopyText.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import KpiCard from '@/components/KpiCard.vue'
import { runLoad } from '@/utils/pageLoad'

const route = useRoute()
const router = useRouter()

const loading = ref(false)
const detail = ref<UserDetail | null>(null)
const notFound = ref('')

const userId = computed(() => Number(route.params.userId ?? 0))

const profile = computed(() => detail.value?.profile ?? null)

async function load(): Promise<void> {
  if (!userId.value) {
    notFound.value = '缺少用户 ID'
    return
  }
  loading.value = true
  notFound.value = ''
  try {
    detail.value = await userApi.detail(userId.value)
  } catch (e) {
    // 服务端对不存在的 ID 返回业务错误：这里如实展示原因，不要留空白页让客服猜
    notFound.value = (e as { message?: string })?.message || '用户不存在'
    detail.value = null
  } finally {
    loading.value = false
  }
}

/** 带 userId 跳到其它台账：省掉「复制 → 切页 → 粘贴 → 搜」四步 */
function goLedger(path: string): void {
  router.push({ path, query: { keyword: String(userId.value) } })
}

function backToList(): void {
  router.push('/users')
}

/** 爱心值变动方向：服务端 sign 优先；老数据兜底按数字 direction（1 入 / -1 出） */
function isLoveIn(row: { sign?: string; direction?: number | string }): boolean {
  if (row.sign !== undefined && row.sign !== null) return row.sign === '+'
  return Number(row.direction) === 1
}

/** 爱心值变动展示文本：服务端 amountText（已带符号）优先，否则本地拼符号 + 数值 */
function loveDeltaText(row: { sign?: string; amountText?: string; amount?: number | string }): string {
  if (row.amountText !== undefined && row.amountText !== null) return row.amountText
  return (isLoveIn(row) ? '+' : '-') + String(row.amount ?? '')
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page" v-loading="loading">
    <el-alert
      v-if="notFound"
      type="error"
      :closable="false"
      show-icon
      :title="notFound"
      description="请回到用户查询页按昵称或 ID 重新定位；ID 抄错时这里不会给出任何数据。"
    >
      <el-button size="small" style="margin-top: 8px" @click="backToList">返回用户查询</el-button>
    </el-alert>

    <template v-if="profile">
      <!-- 头部：身份 + 可复制 ID + 跳转入口 -->
      <PanelCard>
        <div class="head">
          <div class="who">
            <div class="nick">
              {{ profile.nickname || '未设昵称' }}
              <span class="rid">
                <CopyText :value="profile.userId" label="用户 ID" mono>ID {{ profile.userId }}</CopyText>
              </span>
            </div>
            <div class="meta">
              <el-tag v-if="profile.roleTag" size="small" effect="plain">{{ profile.roleTag }}</el-tag>
              <el-tag v-if="profile.farmerId" size="small" type="success" effect="plain">
                助残农户{{ profile.farmerCertStatus === 1 ? '' : '（认证未通过）' }}
              </el-tag>
              <el-tag v-if="profile.shopId" size="small" type="warning" effect="plain">
                商家{{ profile.shopName ? '：' + profile.shopName : '' }}
              </el-tag>
              <span v-if="profile.inviterUserId" class="text-dim">
                推荐人：{{ profile.inviterName || '（无昵称）' }} #{{ profile.inviterUserId }}
              </span>
              <span v-if="profile.createTime" class="text-dim">注册时间 {{ profile.createTime }}</span>
            </div>
          </div>
          <div class="acts">
            <el-button v-perm="'fund:love:grant'" size="small" @click="goLedger('/fund/love')">
              去发放爱心值
            </el-button>
            <el-button v-perm="'fund:duration:grant'" size="small" @click="goLedger('/fund/duration')">
              去发放公益时长
            </el-button>
            <el-button size="small" @click="goLedger('/order')">看订单</el-button>
            <el-button size="small" @click="backToList">返回</el-button>
          </div>
        </div>

        <el-alert
          class="mt8"
          type="info"
          :closable="false"
          show-icon
          title="本页只读：发放、审核、打款仍回到各自模块完成，权限点与操作日志不会被这里绕过。手机号与收货地址不在这里展示，客服回电请走订单详情的「查看完整」。"
        />
      </PanelCard>

      <!-- 资产概览（A05）：8 张资产 KPI，爱心值整数个不转元，待入账/待打款 >0 标橙 -->
      <div class="kpi-grid">
        <KpiCard
          label="爱心值余额"
          :value="detail!.love.balance"
          unit="个"
          icon="Star"
          icon-bg="#2e6b4a"
          :delta-text="`签到 ${detail!.love.giftBalance} / 公益 ${detail!.love.welfareBalance} / 可兑 ${detail!.love.cashBalance}`"
        />
        <KpiCard
          label="公益时长"
          :value="detail!.love.durationHours"
          unit="小时"
          icon="Timer"
          icon-bg="#2e6b4a"
        />
        <KpiCard
          label="待入账爱心值"
          :value="detail!.love.pendingLove"
          unit="个"
          icon="Clock"
          icon-bg="#b45309"
          :delta-text="`${detail!.love.pendingCount} 笔${detail!.love.nextFreezeAt ? '，最近解冻 ' + detail!.love.nextFreezeAt : ''}`"
          :class="{ 'is-warn': detail!.love.pendingLove > 0 }"
        />
        <KpiCard
          label="订单数"
          :value="detail!.orders.count"
          unit="笔"
          icon="Document"
          icon-bg="#2e6b4a"
          :delta-text="`实付 ¥${fen2yuan(detail!.orders.payFen)}`"
        />
        <KpiCard
          class="kpi-money"
          label="累计佣金（记账）"
          :value="`¥${fen2yuan(detail!.commission.amountFen)}`"
          icon="Money"
          icon-bg="#b45309"
          :delta-text="`冻结中 ¥${fen2yuan(detail!.commission.frozenFen)} / ${detail!.commission.count} 笔`"
        />
        <KpiCard
          label="捐赠"
          :value="detail!.donations.count"
          unit="笔"
          icon="Present"
          icon-bg="#2e6b4a"
          :delta-text="`${detail!.donations.loveAmount} 个爱心值 / ¥${fen2yuan(detail!.donations.amountFen)}`"
        />
        <KpiCard
          label="有效证书"
          :value="detail!.certs.activeCount"
          unit="张"
          icon="Tickets"
          icon-bg="#2e6b4a"
          :delta-text="`共 ${detail!.certs.count} 张`"
        />
        <KpiCard
          label="换零钱待打款"
          :value="detail!.exchanges.pendingCount"
          unit="笔"
          icon="Wallet"
          icon-bg="#b45309"
          :delta-text="`合计 ¥${fen2yuan(detail!.exchanges.pendingFen)}`"
          :class="{ 'is-warn': detail!.exchanges.pendingCount > 0 }"
        />
      </div>

      <div class="grid2">
        <PanelCard title="最近订单">
          <template #extra>
            <el-button link type="primary" size="small" @click="goLedger('/order')">全部</el-button>
          </template>
          <el-table :data="detail!.recent.orders" size="small" empty-text="没有订单" style="width: 100%">
            <el-table-column label="订单号" min-width="150">
              <template #default="{ row }">
                <CopyText :value="row.orderNo" label="订单号" mono>{{ row.orderNo }}</CopyText>
              </template>
            </el-table-column>
            <el-table-column label="金额" width="100">
              <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.payFen) }}</span></template>
            </el-table-column>
            <el-table-column label="状态" width="110">
              <template #default="{ row }">{{ row.statusText }}</template>
            </el-table-column>
            <el-table-column label="下单时间" width="140">
              <template #default="{ row }"><span class="text-dim">{{ formatShortTime(row.createTime) }}</span></template>
            </el-table-column>
          </el-table>
        </PanelCard>

        <PanelCard title="最近爱心值变动">
          <template #extra>
            <el-button link type="primary" size="small" @click="goLedger('/fund/love')">全部</el-button>
          </template>
          <el-table :data="detail!.recent.loveTx" size="small" empty-text="没有流水" style="width: 100%">
            <el-table-column label="类型" min-width="110" prop="typeText" />
            <el-table-column label="变动" width="90">
              <template #default="{ row }">
                <!--
                  QA 严重项：此前 row.direction === 'in'（字符串）永远不等于服务端的数字
                  direction（1/-1），方向列恒显示 '-'。服务端 txView 已下发 sign/amountText，
                  优先用 sign，兜底按数字方向判断，amountText 有值时直接展示原文。
                -->
                <span :class="isLoveIn(row) ? 'in' : 'out'">
                  {{ loveDeltaText(row) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="关联单号" min-width="140">
              <template #default="{ row }">
                <span class="text-dim">{{ row.refNo || '—' }}</span>
              </template>
            </el-table-column>
            <el-table-column label="时间" width="140">
              <template #default="{ row }"><span class="text-dim">{{ formatShortTime(row.createTime) }}</span></template>
            </el-table-column>
          </el-table>
        </PanelCard>

        <PanelCard title="最近公益时长">
          <template #extra>
            <el-button link type="primary" size="small" @click="goLedger('/fund/duration')">全部</el-button>
          </template>
          <el-table :data="detail!.recent.durations" size="small" empty-text="没有公益时长记录" style="width: 100%">
            <el-table-column label="编号" min-width="140">
              <template #default="{ row }">
                <CopyText v-if="row.code" :value="row.code" label="时长编号" mono>{{ row.code }}</CopyText>
                <span v-else class="text-dim">—</span>
              </template>
            </el-table-column>
            <el-table-column label="时长" width="90">
              <template #default="{ row }">{{ row.signedHours ?? row.hours }} 小时</template>
            </el-table-column>
            <el-table-column label="状态" min-width="110" prop="statusText" />
            <el-table-column label="来源" min-width="110">
              <template #default="{ row }"><span class="text-dim">{{ row.sourceText || '—' }}</span></template>
            </el-table-column>
          </el-table>
        </PanelCard>

        <PanelCard title="最近捐赠">
          <template #extra>
            <el-button link type="primary" size="small" @click="goLedger('/fund/donation')">全部</el-button>
          </template>
          <el-table :data="detail!.recent.donations" size="small" empty-text="没有捐赠记录" style="width: 100%">
            <el-table-column label="捐赠编号" min-width="160">
              <template #default="{ row }">
                <CopyText :value="row.donationNo" label="捐赠编号" mono>{{ row.donationNo }}</CopyText>
              </template>
            </el-table-column>
            <el-table-column label="爱心值" width="90">
              <template #default="{ row }">{{ row.loveAmount }} 个</template>
            </el-table-column>
            <el-table-column label="折算" width="100">
              <template #default="{ row }"><span class="price"><i>¥</i>{{ row.amountText }}</span></template>
            </el-table-column>
            <el-table-column label="时间" width="140">
              <template #default="{ row }"><span class="text-dim">{{ formatShortTime(row.createTime) }}</span></template>
            </el-table-column>
          </el-table>
        </PanelCard>
      </div>

      <PanelCard title="对账口径">
        <el-descriptions :column="3" border size="small">
          <el-descriptions-item label="累计发放">{{ detail!.love.totalIn }} 个</el-descriptions-item>
          <el-descriptions-item label="累计消耗">{{ detail!.love.totalOut }} 个</el-descriptions-item>
          <el-descriptions-item label="本月获得">{{ detail!.love.monthIn }} 个</el-descriptions-item>
          <el-descriptions-item label="流水笔数">{{ detail!.love.recordCount }} 条</el-descriptions-item>
          <el-descriptions-item label="邀请码">{{ profile.inviteCode || '—' }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <StatusBadge tone="n" :text="detail!.love.pendingLove > 0 ? '有冻结中的佣金' : '无冻结佣金'" />
          </el-descriptions-item>
        </el-descriptions>
        <div class="foot-tip text-dim">
          爱心值三桶互不通用：签到积分只能捐赠、公益积分来自他人捐赠、剩余部分才可兑零钱；
          「累计发放 − 累计消耗 = 余额」的校验在爱心值台账页可一键跑。
        </div>
      </PanelCard>
    </template>
  </div>
</template>

<style scoped lang="scss">
.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.nick {
  font-size: 18px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 10px;
}

.rid {
  font-size: 12px;
  font-weight: 400;
  color: var(--ink-3);
}

.meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 8px;
  font-size: 12px;
}

.acts {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.mt8 {
  margin-top: 12px;
}

/* 金额类 KPI 数值走 amber（设计稿 2.4：金额用 amber） */
.kpi-money {
  :deep(.num) {
    color: var(--amber-600);
  }
}

/* 待入账爱心值 / 换零钱待打款 >0 标橙 */
:deep(.kpi.is-warn) {
  border-color: var(--amber-500);
}

:deep(.kpi.is-warn .num),
:deep(.kpi.is-warn .delta) {
  color: var(--amber-600);
}

.grid2 {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 12px;
  margin-bottom: 12px;
}

.in {
  color: var(--green-600, #3d8f5f);
}

.out {
  color: var(--amber, #c96a20);
}

.price {
  i {
    font-size: 12px;
    font-style: normal;
    margin-right: 1px;
  }
}

.text-dim {
  color: var(--ink-3);
}

.foot-tip {
  margin-top: 10px;
  font-size: 12px;
}

@media (max-width: 1400px) {
  .grid2 {
    grid-template-columns: 1fr;
  }
}
</style>
