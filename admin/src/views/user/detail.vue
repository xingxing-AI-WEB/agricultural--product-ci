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

      <!-- 资产概览 -->
      <div class="kpi-row">
        <div class="kpi">
          <div class="kpi-v">{{ detail!.love.balance }}</div>
          <div class="kpi-k">爱心值余额</div>
          <div class="kpi-s">
            签到 {{ detail!.love.giftBalance }} / 公益 {{ detail!.love.welfareBalance }} / 可兑 {{ detail!.love.cashBalance }}
          </div>
        </div>
        <div class="kpi">
          <div class="kpi-v">{{ detail!.love.durationHours }}</div>
          <div class="kpi-k">公益时长（小时）</div>
        </div>
        <div class="kpi" :class="{ warn: detail!.love.pendingLove > 0 }">
          <div class="kpi-v">{{ detail!.love.pendingLove }}</div>
          <div class="kpi-k">待入账爱心值</div>
          <div class="kpi-s">
            {{ detail!.love.pendingCount }} 笔{{ detail!.love.nextFreezeAt ? '，最近解冻 ' + detail!.love.nextFreezeAt : '' }}
          </div>
        </div>
        <div class="kpi">
          <div class="kpi-v">{{ detail!.orders.count }}</div>
          <div class="kpi-k">订单（笔）</div>
          <div class="kpi-s">实付 ¥{{ fen2yuan(detail!.orders.payFen) }}</div>
        </div>
        <div class="kpi">
          <div class="kpi-v">¥{{ fen2yuan(detail!.commission.amountFen) }}</div>
          <div class="kpi-k">累计佣金（记账）</div>
          <div class="kpi-s">冻结中 ¥{{ fen2yuan(detail!.commission.frozenFen) }} / {{ detail!.commission.count }} 笔</div>
        </div>
        <div class="kpi">
          <div class="kpi-v">{{ detail!.donations.count }}</div>
          <div class="kpi-k">捐赠（笔）</div>
          <div class="kpi-s">{{ detail!.donations.loveAmount }} 个爱心值 / ¥{{ fen2yuan(detail!.donations.amountFen) }}</div>
        </div>
        <div class="kpi">
          <div class="kpi-v">{{ detail!.certs.activeCount }}/{{ detail!.certs.count }}</div>
          <div class="kpi-k">有效证书 / 总张数</div>
        </div>
        <div class="kpi" :class="{ warn: detail!.exchanges.pendingCount > 0 }">
          <div class="kpi-v">{{ detail!.exchanges.pendingCount }}</div>
          <div class="kpi-k">换零钱待打款</div>
          <div class="kpi-s">合计 ¥{{ fen2yuan(detail!.exchanges.pendingFen) }}</div>
        </div>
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
                <span :class="row.direction === 'in' ? 'in' : 'out'">
                  {{ row.direction === 'in' ? '+' : '-' }}{{ row.amount }}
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

.kpi-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin: 12px 0;
}

.kpi {
  padding: 14px 16px;
  background: var(--surface, #fff);
  border: 1px solid var(--line);
  border-radius: var(--radius, 10px);

  &.warn {
    border-color: var(--amber, #c96a20);
  }

  .kpi-v {
    font-size: 20px;
    font-weight: 600;
    line-height: 1.2;
  }

  .kpi-k {
    margin-top: 4px;
    font-size: 12px;
    color: var(--ink-3);
  }

  .kpi-s {
    margin-top: 4px;
    font-size: 12px;
    color: var(--ink-3);
  }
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
  .kpi-row {
    grid-template-columns: repeat(2, 1fr);
  }
  .grid2 {
    grid-template-columns: 1fr;
  }
}
</style>
