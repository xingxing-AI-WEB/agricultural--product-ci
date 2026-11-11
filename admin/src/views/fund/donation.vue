<script setup lang="ts">
/**
 * 爱心捐赠台账（F 批次，2026-10-28）
 *
 * 只读台账：捐赠是不可撤回的资金出口（提交即扣减、即时入账），
 * 没有「打款/拒绝」动作 —— 与兑换单的本质区别，见 server loveValue.js 的注释。
 * 平台 20% / 商家 80% 两列是核算口径，用户端不下发。
 */
import { onMounted, ref } from 'vue'
import { loveApi, type DonationItem } from '@/api/love'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'

const loading = ref(false)
const list = ref<DonationItem[]>([])
const total = ref(0)
const pageNum = ref(1)
const keyword = ref('')

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await loveApi.donations({
      keyword: keyword.value.trim(),
      pageNum: pageNum.value,
      pageSize: 50,
    })
    list.value = res.list
    total.value = res.total
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="page">
    <PanelCard title="爱心捐赠台账">
      <template #extra>
        <span class="stat text-dim">共 {{ total }} 笔</span>
        <el-input
          v-model="keyword" placeholder="捐赠编号 / 用户 ID" clearable style="width: 220px"
          @keyup.enter="load" @clear="load"
        >
          <template #append>
            <el-button @click="load">搜索</el-button>
          </template>
        </el-input>
      </template>

      <el-alert
        class="hint" type="info" :closable="false" show-icon
        title="捐赠不可撤回：提交即扣减爱心值并折算入慈善账（平台 20% / 商家 80% 独立核算）。本页为只读台账。"
      />

      <el-table v-loading="loading" :data="list" class="table">
        <template #empty>
          <el-empty
            description="还没有捐赠记录；用户在小程序「我的爱心 → 捐出去」后产生"
            :image-size="70"
          />
        </template>
        <el-table-column label="捐赠编号" min-width="170" prop="donationNo" />
        <el-table-column label="用户" width="130">
          <template #default="{ row }">
            <div class="user-cell">
              <span class="user-name">{{ row.userName || '用户' }}</span>
              <span class="user-id">ID {{ row.userId }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="爱心值" width="100">
          <template #default="{ row }">{{ row.loveAmount }} 个</template>
        </el-table-column>
        <el-table-column label="来源拆分" width="150">
          <template #default="{ row }">
            <span v-if="row.giftLove">签到 {{ row.giftLove }}</span>
            <span v-if="row.giftLove && row.cashLove"> / </span>
            <span v-if="row.cashLove">可兑 {{ row.cashLove }}</span>
            <span v-if="!row.giftLove && !row.cashLove">-</span>
          </template>
        </el-table-column>
        <el-table-column label="折算金额" width="110">
          <template #default="{ row }"><span class="price"><i>¥</i>{{ row.amountText }}</span></template>
        </el-table-column>
        <el-table-column label="平台科目（20%）" width="130">
          <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.platformFen) }}</span></template>
        </el-table-column>
        <el-table-column label="商家科目（80%）" width="130">
          <template #default="{ row }"><span class="price"><i>¥</i>{{ fen2yuan(row.merchantFen) }}</span></template>
        </el-table-column>
        <el-table-column label="汇率" width="90">
          <template #default="{ row }">1 元 = {{ row.loveRate }}</template>
        </el-table-column>
        <el-table-column label="时间" min-width="150" prop="createTime" />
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

<style scoped>
.stat { margin-right: 12px; font-size: 13px; }
.table { margin-top: 12px; }
.user-cell { display: flex; flex-direction: column; line-height: 1.25; }
.user-name { color: var(--el-text-color-primary); }
.user-id { color: var(--el-text-color-secondary); font-size: 12px; }
</style>
