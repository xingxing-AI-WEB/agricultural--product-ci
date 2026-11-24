<script setup lang="ts">
/**
 * 用户查询（只读聚合）
 *
 * 存在的意义：后台其余台账都是「业务对象」视角（订单 / 捐赠 / 佣金 / 时长），
 * 只有这一页是「人」的视角。客服接到一句「我是爱心用户 1234，我的爱心值怎么少了」，
 * 以前要先猜该去哪个台账、再拿昵称试、试不到再要 ID。
 * 这里输入昵称或 ID 就能定位人，点进去一次看全。
 *
 * 口径：只读。所有写动作（发放爱心值 / 发放公益时长 / 打款）仍回各自模块，
 * 避免把高权限动作藏进一个「查看页」里。
 */
import { onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { userApi, type UserListItem } from '@/api/user'
import { BIZ } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'
import CopyText from '@/components/CopyText.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const router = useRouter()

const query = reactive({ keyword: '', pageNum: 1, pageSize: BIZ.PAGE_SIZE })
const list = ref<UserListItem[]>([])
const total = ref(0)
const loading = ref(false)

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await userApi.list({ ...query })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function search(): void {
  query.pageNum = 1
  load()
}

function openDetail(row: UserListItem): void {
  router.push(`/user/${row.userId}`)
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <span class="title">用户查询</span>
        <span class="text-dim tip">按昵称或用户 ID 定位同一个人，点进去看全各台账</span>
        <div class="spacer" />
        <el-input
          v-model="query.keyword"
          placeholder="昵称 / 用户 ID"
          clearable
          style="width: 220px"
          @keyup.enter="search"
          @clear="search"
        />
        <el-button type="primary" @click="search"><el-icon><Search /></el-icon></el-button>
      </div>

      <el-table v-loading="loading" :data="list" empty-text="没有匹配的用户" style="width: 100%">
        <el-table-column label="用户" min-width="200">
          <template #default="{ row }">
            <div class="user-cell">
              <span class="user-name">{{ row.nickname || '未设昵称' }}</span>
              <CopyText :value="row.userId" label="用户 ID" class="user-id">ID {{ row.userId }}</CopyText>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="身份" min-width="160">
          <template #default="{ row }">
            <el-tag v-if="row.farmerId" size="small" type="success" effect="plain" class="tag">
              助残农户{{ row.farmerCertStatus === 1 ? '' : '（未通过）' }}
            </el-tag>
            <el-tag v-if="row.shopId" size="small" type="warning" effect="plain" class="tag">商家</el-tag>
            <span v-if="!row.farmerId && !row.shopId" class="text-dim">普通用户</span>
          </template>
        </el-table-column>
        <el-table-column label="爱心值" width="110">
          <template #default="{ row }">{{ row.loveBalance }} 个</template>
        </el-table-column>
        <el-table-column label="公益时长" width="110">
          <template #default="{ row }">{{ row.durationHours }} 小时</template>
        </el-table-column>
        <el-table-column label="订单" width="120">
          <template #default="{ row }">
            <span>{{ row.orderCount }} 笔</span>
            <div class="text-dim sub">¥{{ fen2yuan(row.payFen) }}</div>
          </template>
        </el-table-column>
        <el-table-column label="最近下单" min-width="150">
          <template #default="{ row }">
            <span class="text-dim">{{ row.lastOrderTime || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="100" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openDetail(row)">查看</el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="query.pageNum"
        :total="total"
        :page-size="query.pageSize"
        unit="位用户"
        @update:page-num="load"
      />
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
/*
 * 页头标题 + 一行说明（2026-11-19 反馈「和旁边靠得太紧」）。
 * 原来标题只加了 font-weight 600，字号仍是 14px，和 12px 的说明在视觉上连成一句；
 * 这里用「字号 + 字重 + 间距」三层把层级拉开，光加 margin 不够。
 */
.title {
  font-size: var(--fs-lg);
  font-weight: var(--fw-bold);
  color: var(--ink);
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.tip {
  margin-left: 8px;
  font-size: var(--fs-xs);
  line-height: 1.5;
}

.user-cell {
  display: flex;
  flex-direction: column;
  line-height: 1.3;
}

.user-name {
  color: var(--ink);
}

.user-id {
  font-size: 12px;
  color: var(--ink-3);
}

.tag {
  margin-right: 6px;
}

.sub {
  font-size: 12px;
}
</style>
