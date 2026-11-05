<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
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

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await goodsApi.list({ ...query })
    list.value = res.list
    total.value = res.total
  } finally {
    loading.value = false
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
  loadFarmerOptions()
  load()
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
          <el-button v-perm="PERM.GOODS_STATUS" size="small" @click="batchStatus(0)">批量下架</el-button>
        </template>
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
                <div class="gsub">{{ row.isHandmade ? '助残手作' : row.isCharity ? '助残直供' : '门店自营' }}</div>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="分类" min-width="120" prop="categoryName" />
        <el-table-column v-if="!isMerchant" label="归属" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            <el-tag size="small" :type="row.farmerId ? 'success' : 'info'" effect="plain">
              {{ row.farmerId ? '农户' : '门店' }}
            </el-tag>
            <span class="owner-name">{{ row.farmerName }}</span>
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
            <StatusBadge :tone="row.status === 1 ? 'g' : 'n'" :text="row.status === 1 ? '上架' : '下架'" />
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="170" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.GOODS_SAVE" link type="primary" @click="goEdit(row)">编辑</el-button>
            <el-button
              v-perm="PERM.GOODS_STATUS"
              link
              :type="row.status === 1 ? 'warning' : 'success'"
              @click="toggleStatus(row)"
            >
              {{ row.status === 1 ? '下架' : '上架' }}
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
</style>
