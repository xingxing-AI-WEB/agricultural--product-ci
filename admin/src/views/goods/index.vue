<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { goodsApi, type GoodsListItem } from '@/api/goods'
import { farmerApi } from '@/api/farmer'
import { CATEGORIES, BIZ, PERM } from '@/config/constants'
import { fen2yuan } from '@/utils/money'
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
    const res = await farmerApi.list({ pageSize: 200 })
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
    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs :model-value="query.categoryKey" :options="catTabs" @update:model-value="onCatChange" />
        <div class="spacer" />
        <el-input
          v-model="query.keyword"
          :placeholder="isMerchant ? '商品名' : '商品名 / 农户名'"
          clearable
          style="width: 180px"
          @keyup.enter="search"
          @clear="search"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-select v-model="query.status" style="width: 120px" @change="search">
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
          style="width: 180px"
          @change="search"
        >
          <el-option label="全部农户" value="all" />
          <el-option label="商家自营（无挂农户）" :value="0" />
          <el-option v-for="f in farmerOptions" :key="f.id" :label="f.name" :value="f.id" />
        </el-select>
        <template v-if="selected.length">
          <span class="sel-tip">已选 {{ selected.length }} 件</span>
          <el-button v-perm="PERM.GOODS_STATUS" size="small" @click="batchStatus(1)">批量上架</el-button>
          <el-button v-if="isMerchant" v-perm="PERM.GOODS_STATUS" size="small" @click="batchStatus(0)">批量下架</el-button>
        </template>
        <el-button v-if="!isMerchant" v-perm="PERM.GOODS_VIEW" @click="router.push('/goods/banned-words')">违禁词库</el-button>
        <el-button v-perm="PERM.GOODS_SAVE" type="primary" @click="goEdit()">
          <el-icon style="margin-right: 4px"><Plus /></el-icon>新增商品
        </el-button>
      </div>

      <el-table
        ref="tableRef"
        v-loading="loading"
        :data="list"
        empty-text="暂无商品"
        style="width: 100%"
        @selection-change="onSelectionChange"
      >
        <el-table-column type="selection" width="46" />
        <el-table-column label="商品" min-width="260">
          <template #default="{ row }">
            <div class="goods-cell">
              <img class="thumb" :src="row.image" :alt="row.name" />
              <div>
                <div class="gname">{{ row.name }}</div>
                <div class="gsub">{{ row.categoryName }} · {{ row.goodsType === 3 ? '手工制作' : row.goodsType === 2 ? '加工食品' : '初级农产品' }}</div>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="分类" min-width="120" prop="categoryName" />
        <el-table-column v-if="!isMerchant" label="归属" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="owner-name">{{ row.farmerName || '未关联供货人' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="价格" min-width="110">
          <template #default="{ row }">
            <span class="price"><i>¥</i>{{ fen2yuan(row.priceFen) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="库存" min-width="100" prop="stock" />
        <el-table-column label="状态" min-width="100">
          <template #default="{ row }">
            <StatusBadge :tone="statusTone(row)" :text="statusText(row)" />
            <div v-if="row.status === 2 && row.offlineReason" class="offline-reason">
              {{ row.offlineReason }}
            </div>
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="170" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.GOODS_SAVE" link type="primary" @click="goEdit(row)">编辑</el-button>
            <el-button
              v-perm="PERM.GOODS_STATUS"
              link
              :type="row.status === 1 ? 'danger' : 'success'"
              :disabled="isMerchant && (row.status === 2 || row.reviewStatus === 'pending')"
              @click="toggleStatus(row)"
            >
              {{ isMerchant && (row.status === 2 || row.reviewStatus === 'pending')
                ? '等待平台复核'
                : (row.status === 1 ? (isMerchant ? '下架' : '强制下架') : '复核上架') }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="query.pageNum"
        :total="total"
        :page-size="query.pageSize"
        unit="件商品"
        @update:page-num="load"
      />
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.goods-cell {
  display: flex;
  align-items: center;
  gap: 10px;
}

.thumb {
  width: 38px;
  height: 38px;
  border-radius: 9px;
  object-fit: cover;
  flex: 0 0 38px;
}

.gname {
  font-weight: 500;
}

.gsub {
  font-size: 11px;
  color: var(--ink-3);
}

.sel-tip {
  font-size: 12px;
  color: var(--ink-2);
}

.owner-name {
  margin-left: 6px;
  font-size: 13px;
}

.offline-reason {
  margin-top: 4px;
  max-width: 180px;
  font-size: 11px;
  line-height: 1.4;
  color: #d64541;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
