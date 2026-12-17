<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { goodsApi, type GoodsListItem } from '@/api/goods'
import { farmerApi } from '@/api/farmer'
import { CATEGORIES, BIZ, PERM } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
import { downloadCsv, timestampSuffix } from '@/utils/download'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const route = useRoute()
const router = useRouter()
const user = useUserStore()
/** 商家只看自己的货，农户筛选与归属列都没有意义 */
const isMerchant = computed(() => user.isMerchant)

const catTabs = [{ key: 'all', name: '全部' }, ...CATEGORIES.map((c) => ({ key: c.categoryKey, name: c.name }))]
/** 农户筛选选项：含「商家自营（farmerId=0）」与全部已登记农户 */
const farmerOptions = ref<{ id: number; name: string }[]>([])

const query = reactive({
  categoryKey: 'all',
  status: 'all',
  keyword: '',
  farmerId: 'all',
  stock: String(route.query.stock ?? ''),
  pageNum: 1,
  pageSize: BIZ.PAGE_SIZE,
})

const list = ref<GoodsListItem[]>([])
const total = ref(0)
const loading = ref(false)

async function loadFarmerOptions(): Promise<void> {
  // 商家端不展示农户筛选，也就没有 farmer:farmer:view 权限，不必去拉（否则 403 刷控制台）
  if (isMerchant.value) return
  try {
    // 拉取已认证 + 待审核农户（停用不展示），供下拉筛选
    const res = await farmerApi.list({ pageSize: BIZ.MAX_PAGE_SIZE })
    farmerOptions.value = res.list.map((f) => ({ id: f.id, name: f.name }))
  } catch {
    farmerOptions.value = []
  }
}

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await goodsApi.list({ ...query })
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

function onCatChange(v: string | number): void {
  query.categoryKey = String(v)
  search()
}

/** 重置：清掉全部筛选条件（含品类胶囊、状态下拉、农户下拉、关键词）后回到第一页 */
function resetQuery(): void {
  query.categoryKey = 'all'
  query.status = 'all'
  query.keyword = ''
  query.farmerId = 'all'
  search()
}

async function toggleStatus(row: GoodsListItem): Promise<void> {
  const toOff = row.status === 1
  if (toOff && !isMerchant.value) {
    await forceOffline(row)
    return
  }
  if (toOff) {
    try {
      await ElMessageBox.confirm(
        `确认下架「${row.name}」？下架后小程序端将不可见。`,
        '下架商品',
        { type: 'warning', confirmButtonText: '确认下架', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
  }
  try {
    await goodsApi.status(row.id, toOff ? 0 : 1)
    ElMessage.success(toOff ? '已下架' : '已上架')
    load()
  } catch {
    /* request 层已提示，保留原状态 */
  }
}

async function forceOffline(row: GoodsListItem): Promise<void> {
  let reason = ''
  let suggestion = ''
  try {
    const first = await ElMessageBox.prompt(
      `请填写强制下架「${row.name}」的原因，例如：资质过期、商品信息违规、抽检不合格。`,
      '平台强制下架',
      {
        type: 'warning',
        confirmButtonText: '下一步',
        cancelButtonText: '取消',
        inputPlaceholder: '下架原因（必填）',
        inputValidator: (value: string) => !!String(value || '').trim() || '必须填写下架原因',
      },
    )
    reason = String(first.value || '').trim()
    const second = await ElMessageBox.prompt(
      '请填写商家整改建议，商家会在系统消息中看到这段内容。',
      '填写整改建议',
      {
        type: 'warning',
        confirmButtonText: '确认强制下架',
        cancelButtonText: '取消',
        inputPlaceholder: '整改建议（必填）',
        inputValidator: (value: string) => !!String(value || '').trim() || '必须填写整改建议',
      },
    )
    suggestion = String(second.value || '').trim()
  } catch {
    return
  }
  try {
    await goodsApi.status(row.id, 2, { reason, suggestion })
    ElMessage.success('已强制下架，并通知商家')
    load()
  } catch {
    /* request 层已提示 */
  }
}

function statusText(row: GoodsListItem): string {
  if (row.status === 2) return '平台下架'
  if (row.status === 0 && row.reviewStatus === 'pending') return '待平台复核'
  return row.status === 1 ? '上架' : '下架'
}

function statusTone(row: GoodsListItem): 'g' | 'n' | 'r' | 'o' {
  if (row.status === 2) return 'r'
  if (row.status === 0 && row.reviewStatus === 'pending') return 'o'
  return row.status === 1 ? 'g' : 'n'
}

/** 商品副标：分类 · 商品类型 */
function goodsSub(row: GoodsListItem): string {
  const type = row.goodsType === 3 ? '手工制作' : row.goodsType === 2 ? '加工食品' : '初级农产品'
  return `${row.categoryName} · ${type}`
}

/* ---------------- 批量上下架 ---------------- */
const tableRef = ref<{ clearSelection: () => void }>()
const selected = ref<GoodsListItem[]>([])

function onSelectionChange(rows: GoodsListItem[]): void {
  selected.value = rows
}

async function batchStatus(status: number): Promise<void> {
  if (!selected.value.length) {
    ElMessage.warning('请先勾选商品')
    return
  }
  // 批量下架影响面大（小程序端立即不可见），提交前二次确认并列出台数
  if (status === 0) {
    try {
      await ElMessageBox.confirm(
        `确认下架选中的 ${selected.value.length} 件商品？下架后小程序端将不可见。`,
        '批量下架',
        { type: 'warning', confirmButtonText: '确认下架', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
  }
  try {
    await goodsApi.batchStatus(selected.value.map((r) => r.id), status)
    ElMessage.success(`已${status === 1 ? '上架' : '下架'} ${selected.value.length} 件`)
    tableRef.value?.clearSelection()
    selected.value = []
    load()
  } catch {
    /* request 层已提示；整体失败时不做部分更新，列表保持原样 */
  }
}

/** 导出勾选商品（当前页数据，纯前端 CSV） */
function exportSelected(): void {
  if (!selected.value.length) {
    ElMessage.warning('请先勾选商品')
    return
  }
  const rows = selected.value.map((r) => [
    r.name,
    r.categoryName,
    r.farmerName || '未关联供货人',
    fen2yuan(r.priceFen),
    r.stock,
    statusText(r),
  ])
  downloadCsv(
    `商品列表_${timestampSuffix()}.csv`,
    ['商品名称', '分类', '归属农户', '价格（元）', '库存', '状态'],
    rows,
  )
  ElMessage.success(`已导出 ${rows.length} 件商品`)
}

function goEdit(row?: GoodsListItem): void {
  router.push(row ? `/goods/edit/${row.id}` : '/goods/edit')
}

onMounted(() => {
  // 农户下拉自带 catch，不阻塞列表；列表失败走统一兜底
  runLoad(loadFarmerOptions)
  runLoad(load)
})
</script>

<template>
  <div class="page">
    <!-- 页面标题独立成行（不放进面板头部） -->
    <div class="page-hd">
      <h1 class="page-title">商品管理</h1>
      <div class="spacer" />
      <el-button v-if="!isMerchant" v-perm="PERM.GOODS_VIEW" @click="router.push('/goods/banned-words')">违禁词库</el-button>
      <el-button v-perm="PERM.GOODS_SAVE" type="primary" @click="goEdit()">
        <el-icon class="btn-ic"><Plus /></el-icon>新增商品
      </el-button>
    </div>

    <!-- 筛选栏 -->
    <PanelCard class="filter-panel">
      <div class="tabs-row">
        <FilterTabs :model-value="query.categoryKey" :options="catTabs" @update:model-value="onCatChange" />
      </div>
      <div class="toolbar ctrl-row">
        <el-input
          v-model="query.keyword"
          :placeholder="isMerchant ? '商品名' : '商品名 / 农户名'"
          clearable
          class="w-search"
          @keyup.enter="search"
          @clear="search"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-select v-model="query.status" class="w-status" @change="search">
          <el-option label="全部状态" value="all" />
          <el-option label="上架" value="1" />
          <el-option label="下架" value="0" />
          <el-option label="平台下架" value="2" />
        </el-select>
        <el-select
          v-if="!isMerchant"
          v-model="query.farmerId"
          placeholder="全部农户"
          filterable
          clearable
          class="w-farmer"
          @change="search"
        >
          <el-option label="全部农户" value="all" />
          <el-option label="商家自营（无挂农户）" :value="0" />
          <el-option v-for="f in farmerOptions" :key="f.id" :label="f.name" :value="f.id" />
        </el-select>
        <el-button type="primary" @click="search">查询</el-button>
        <el-button @click="resetQuery">重置</el-button>
      </div>
    </PanelCard>

    <!-- 勾选后的批量操作条（浅蓝底圆角框，独立一条） -->
    <div v-if="selected.length" class="batch-bar">
      <span class="batch-count">已选 <b>{{ selected.length }}</b> 件</span>
      <el-button v-perm="PERM.GOODS_STATUS" size="small" @click="batchStatus(1)">批量上架</el-button>
      <el-button v-perm="PERM.GOODS_STATUS" size="small" @click="batchStatus(0)">批量下架</el-button>
      <el-button size="small" @click="exportSelected">导出</el-button>
    </div>

    <!-- 商品表格 -->
    <PanelCard body-class="no-pad">
      <el-table
        ref="tableRef"
        v-loading="loading"
        class="goods-table"
        :data="list"
        empty-text="暂无商品"
        style="width: 100%"
        @selection-change="onSelectionChange"
      >
        <el-table-column type="selection" width="46" />
        <el-table-column label="商品" min-width="300">
          <template #default="{ row }">
            <div class="goods-cell">
              <img class="thumb" :src="row.image" :alt="row.name" />
              <div class="goods-text">
                <div class="gname">{{ row.name }}</div>
                <div class="gsub">{{ goodsSub(row) }}</div>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="分类" min-width="110" prop="categoryName" />
        <el-table-column v-if="!isMerchant" label="归属农户" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="owner-name">{{ row.farmerName || '未关联供货人' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="价格" min-width="110">
          <template #default="{ row }">
            <span class="price"><i>¥</i>{{ fen2yuan(row.priceFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="库存" min-width="90" prop="stock" />
        <el-table-column label="状态" min-width="150">
          <template #default="{ row }">
            <StatusBadge :tone="statusTone(row)" :text="statusText(row)" />
            <div v-if="row.status === 2 && row.offlineReason" class="status-note red">
              {{ row.offlineReason }}
            </div>
            <div v-else-if="row.status === 0 && row.reviewStatus === 'pending'" class="status-note amber">
              已修改，等待平台复核
            </div>
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="150" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.GOODS_SAVE" link type="primary" @click="goEdit(row)">编辑</el-button>
            <el-button
              v-perm="PERM.GOODS_STATUS"
              link
              type="primary"
              :title="!isMerchant && row.status === 1 ? '强制下架需填写原因与整改建议（两步）' : ''"
              :disabled="isMerchant && (row.status === 2 || row.reviewStatus === 'pending')"
              @click="toggleStatus(row)"
            >
              {{ isMerchant && (row.status === 2 || row.reviewStatus === 'pending')
                ? '等待平台复核'
                : (row.status === 1 ? '下架' : (row.reviewStatus === 'pending' ? '复核' : '上架')) }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="query.pageNum"
        :total="total"
        :page-size="query.pageSize"
        unit="条"
        @update:page-num="load"
      />
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
/* ---------------- 页头 ---------------- */
.page-hd {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 32px;
}

.page-title {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: var(--fw-bold);
  line-height: 1.2;
  color: var(--ink);
  letter-spacing: 0.01em;
}

.page-hd .spacer {
  flex: 1;
}

.btn-ic {
  margin-right: 4px;
}

/* ---------------- 筛选栏 ---------------- */
.filter-panel {
  :deep(.panel-bd) {
    padding: 12px 16px;
  }
}

/* 品类胶囊独占一行（本目录品类多，设计稿的单行排不下），控件行右对齐 */
.tabs-row {
  margin-bottom: 10px;
}

.ctrl-row {
  gap: 10px;
  justify-content: flex-end;
}

.w-search {
  width: 240px;
}

.w-status {
  width: 150px;
}

.w-farmer {
  width: 180px;
}

/* ---------------- 批量操作条 ---------------- */
.batch-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  border: 1px solid hsl(213 94% 90%);
  border-radius: var(--radius-lg);
  background: var(--blue-100);
}

.batch-count {
  margin-right: 4px;
  font-size: 13px;
  color: var(--blue);

  b {
    font-weight: 600;
  }
}

/* ---------------- 表格 ---------------- */
.goods-table {
  :deep(th.el-table__cell) {
    background: var(--bg) !important;
  }
}

.goods-cell {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.thumb {
  width: 48px;
  height: 48px;
  border-radius: var(--radius-sm);
  object-fit: cover;
  flex: 0 0 48px;
  background: hsl(var(--muted));
}

.goods-text {
  min-width: 0;
}

.gname {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gsub {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.35;
  color: var(--ink-3);
}

.owner-name {
  font-size: 13px;
}

/* 状态徽标下方说明：平台下架红、待复核橙 */
.status-note {
  margin-top: 4px;
  max-width: 180px;
  font-size: 12px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  &.red {
    color: var(--red);
  }

  &.amber {
    color: var(--amber-500);
  }
}
</style>
