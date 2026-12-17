<script setup lang="ts">
/**
 * 爱心捐赠台账（F 批次，2026-10-28）
 *
 * 只读台账：捐赠是不可撤回的资金出口（提交即扣减、即时入账），
 * 没有「打款/拒绝」动作 —— 与兑换单的本质区别，见 server loveValue.js 的注释。
 * 平台 20% / 商家 80% 两列是核算口径，用户端不下发。
 */
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { loveApi, type DonationItem } from '@/api/love'
import { PERM } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'
import CopyText from '@/components/CopyText.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const route = useRoute()
const router = useRouter()
const loading = ref(false)
const list = ref<DonationItem[]>([])
const total = ref(0)
const pageNum = ref(1)
// 从「用户详情」跳过来时带了 keyword（用户 ID），直接按人筛选
const keyword = ref(String(route.query.keyword ?? ''))

/** 汇率展示：服务端 loveRate = 1 元可兑爱心值个数，设计稿按「1 : 0.125」展示单个爱心值折元 */
function rateText(loveRate: number): string {
  const r = Number(loveRate)
  return r > 0 ? `1 : ${(1 / r).toFixed(3)}` : '—'
}

/**
 * 跳到「捐赠证书」页补发。
 *
 * 补发证书的幂等键就是 donationNo，而这一列以前是纯文本、页面也没有任何操作列 ——
 * 运营只能眼睛抄 20 位编号再手输到另一个模块，抄错就是「以为补发了、其实发了张新证书」。
 * 现在直接把 refNo + userId 带过去预填，人只需要确认。
 */
function goReissue(row: DonationItem): void {
  router.push({
    path: '/content/cert',
    query: { refNo: row.donationNo, userId: String(row.userId), from: 'donation' },
  })
}

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await loveApi.donations({
      keyword: keyword.value.trim(),
      pageNum: pageNum.value,
      pageSize: 50,
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

/** QA 严重项：搜索/清空后此前不重置页码，停在第 3 页会显示空列表 */
function search(): void {
  pageNum.value = 1
  load()
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <!-- 标题行（A15）：只读页面 -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">爱心捐赠台账</div>
        <div class="ph-sub">捐赠只读台账 · 提交即扣减、即时入账、不可撤回</div>
      </div>
      <div class="ph-actions">
        <span class="readonly-tag">🔒 只读页面</span>
      </div>
    </div>

    <PanelCard title="捐赠记录">
      <template #extra>
        <span class="stat text-dim">共 <b>{{ total }}</b> 笔</span>
        <el-input
          v-model="keyword" placeholder="搜索编号 / 用户 ID / 昵称" clearable class="w-search"
          @keyup.enter="search" @clear="search"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
          <template #append>
            <el-button @click="search">搜索</el-button>
          </template>
        </el-input>
      </template>

      <el-alert
        class="hint" type="info" :closable="false" show-icon
        title="捐赠不可撤回：用户提交即扣减爱心值并即时入账；平台 20% / 商家 80% 独立核算，本页为只读台账，仅可跳转补发证书。"
      />

      <el-table v-loading="loading" :data="list" class="table">
        <template #empty>
          <el-empty
            description="还没有捐赠记录；用户在小程序「我的爱心 → 捐出去」后产生"
            :image-size="70"
          />
        </template>
        <el-table-column label="捐赠编号" min-width="170">
          <template #default="{ row }">
            <CopyText :value="row.donationNo" label="捐赠编号" mono>{{ row.donationNo }}</CopyText>
          </template>
        </el-table-column>
        <el-table-column label="用户" width="130">
          <template #default="{ row }">
            <div class="user-cell">
              <span class="user-name">{{ row.userName || '未设昵称' }}</span>
              <CopyText :value="row.userId" label="用户 ID" class="user-id">ID {{ row.userId }}</CopyText>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="爱心值" width="100">
          <template #default="{ row }"><b class="love-num">{{ row.loveAmount }}</b> 个</template>
        </el-table-column>
        <el-table-column label="来源拆分" width="130">
          <template #default="{ row }">
            <div class="src-split">
              <div class="ss-line"><span class="text-dim">签到</span><span class="ss-val">{{ row.giftLove ? `+${row.giftLove}` : '—' }}</span></div>
              <div class="ss-line"><span class="text-dim">可兑</span><span class="ss-val">{{ row.cashLove ? `+${row.cashLove}` : '—' }}</span></div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="折算金额" width="110">
          <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ row.amountText }}</span></template>
        </el-table-column>
        <el-table-column label="平台科目（20%）" width="130">
          <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.platformFen) }}</span></template>
        </el-table-column>
        <el-table-column label="商家科目（80%）" width="130">
          <template #default="{ row }"><span class="price"><i class="cny">¥</i>{{ fen2yuan(row.merchantFen) }}</span></template>
        </el-table-column>
        <el-table-column label="汇率" width="90">
          <template #default="{ row }"><span class="text-dim">{{ rateText(row.loveRate) }}</span></template>
        </el-table-column>
        <el-table-column label="时间" min-width="150" prop="createTime" />
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.CONTENT_CERT_EDIT" link type="primary" @click="goReissue(row)">
              补发证书
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="50"
        unit="笔捐赠"
        @update:page-num="load"
      />
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.readonly-tag {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  background: var(--blue-100);
  color: var(--blue);
  font-size: var(--fs-xs);
  white-space: nowrap;
}

.w-search { width: 240px; }

.stat {
  margin-right: 12px;
  font-size: var(--fs-sm);
  color: var(--ink-3);

  b { font-family: var(--font-serif); font-size: var(--fs-md); color: var(--ink); }
}

.hint { margin-bottom: 12px; }
.table { margin-top: 0; }

.user-cell { display: flex; flex-direction: column; line-height: 1.35; }
.user-name { font-weight: var(--fw-medium); color: var(--ink); }
.user-id { color: var(--ink-3); font-size: var(--fs-xs); }

.love-num {
  font-family: var(--font-serif);
  font-weight: var(--fw-bold);
  font-variant-numeric: tabular-nums lining-nums;
  color: var(--ink);
}

.src-split {
  line-height: 1.6;

  .ss-line {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-xs);
  }

  .ss-val {
    font-family: var(--font-serif);
    font-weight: var(--fw-bold);
    color: var(--ink);
  }
}

.text-dim { color: var(--ink-3); }
</style>
