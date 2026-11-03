<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { systemApi, type MaterialLogItem, type OperationLogItem } from '@/api/system'
import { BIZ, PERM, TIME_RANGES } from '@/config/constants'
import { formatDateTime } from '@/utils/date'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import FilterTabs from '@/components/FilterTabs.vue'

const user = useUserStore()

const tab = ref('operation')
const tabs = [
  { key: 'operation', name: '操作日志' },
  { key: 'material', name: '材料访问记录' },
]

const modules = ['all', '商品管理', '订单管理', '农户管理', '助残专区', '捐赠证书', '结算管理', '系统管理', '登录']

const opQuery = reactive({ module: 'all', keyword: '', timeRange: '30d', pageNum: 1, pageSize: BIZ.PAGE_SIZE })
const matQuery = reactive({ keyword: '', pageNum: 1, pageSize: BIZ.PAGE_SIZE })

const opList = ref<OperationLogItem[]>([])
const opTotal = ref(0)
const matList = ref<MaterialLogItem[]>([])
const matTotal = ref(0)
const loading = ref(false)

/** 关键字输入：按当前页签路由到对应查询条件（v-model 不支持三元表达式） */
const keyword = computed({
  get: () => (tab.value === 'operation' ? opQuery.keyword : matQuery.keyword),
  set: (v: string) => {
    if (tab.value === 'operation') opQuery.keyword = v
    else matQuery.keyword = v
  },
})

async function loadOperation(): Promise<void> {
  loading.value = true
  try {
    const res = await systemApi.operationLogs({ ...opQuery })
    opList.value = res.list
    opTotal.value = res.total
  } catch {
    opList.value = []
    opTotal.value = 0
  } finally {
    loading.value = false
  }
}

async function loadMaterial(): Promise<void> {
  loading.value = true
  try {
    const res = await systemApi.materialLogs({ ...matQuery })
    matList.value = res.list
    matTotal.value = res.total
  } catch {
    matList.value = []
    matTotal.value = 0
  } finally {
    loading.value = false
  }
}

function load(): void {
  if (tab.value === 'operation') loadOperation()
  else loadMaterial()
}

function materialTypeName(t: string): string {
  const map: Record<string, string> = {
    id_card: '身份证',
    disability_card: '残疾证',
    food_license: '食品/生鲜资质',
    farm_photo: '种养/工坊实拍',
  }
  return map[t] ?? t
}

onMounted(load)
</script>

<template>
  <div class="page">
    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <FilterTabs v-model="tab" :options="tabs" @update:model-value="load" />
        <div class="spacer" />
        <template v-if="tab === 'operation'">
          <el-select v-model="opQuery.module" style="width: 130px" @change="loadOperation">
            <el-option v-for="m in modules" :key="m" :label="m === 'all' ? '全部模块' : m" :value="m" />
          </el-select>
          <el-select v-model="opQuery.timeRange" style="width: 120px" @change="loadOperation">
            <el-option v-for="r in TIME_RANGES.filter((x) => x.key !== 'custom')" :key="r.key" :label="r.name" :value="r.key" />
          </el-select>
        </template>
        <el-input
          v-model="keyword"
          :placeholder="tab === 'operation' ? '操作人 / 对象 / 动作' : '农户名 / 操作人'"
          clearable
          style="width: 190px"
          @keyup.enter="load"
          @clear="load"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button @click="load">查询</el-button>
      </div>

      <!-- 操作日志 -->
      <template v-if="tab === 'operation'">
        <el-table v-loading="loading" :data="opList" empty-text="暂无日志" style="width: 100%">
          <el-table-column type="expand" width="40">
            <template #default="{ row }">
              <div class="diff">
                <div><b>变更前：</b><code>{{ row.beforeJson }}</code></div>
                <div><b>变更后：</b><code>{{ row.afterJson }}</code></div>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="时间" min-width="170">
            <template #default="{ row }">{{ formatDateTime(row.createTime) }}</template>
          </el-table-column>
          <el-table-column label="操作人" min-width="120" prop="adminName" />
          <el-table-column label="模块" min-width="110" prop="module" />
          <el-table-column label="动作" min-width="120" prop="action" />
          <el-table-column label="对象" min-width="200" prop="targetDesc" show-overflow-tooltip />
          <el-table-column label="IP / 地点" min-width="160">
            <template #default="{ row }">
              <span class="text-muted">{{ row.ip }} · {{ row.location }}</span>
            </template>
          </el-table-column>
        </el-table>
        <div class="foot">
          <span class="text-muted">共 {{ opTotal }} 条 · 日志仅 INSERT，不可修改或删除</span>
          <el-pagination
            v-model:current-page="opQuery.pageNum"
            background
            layout="prev, pager, next"
            :total="opTotal"
            :page-size="opQuery.pageSize"
            @current-change="loadOperation"
          />
        </div>
      </template>

      <!-- 材料访问记录 -->
      <template v-else>
        <el-alert
          v-if="!user.hasPerm(PERM.MATERIAL_LOG_VIEW)"
          type="warning"
          :closable="false"
          show-icon
          title="当前账号无「材料访问记录」查询权限（system:material-log:view）"
          style="margin: 12px 16px"
        />
        <el-table v-loading="loading" :data="matList" empty-text="暂无记录" style="width: 100%">
          <el-table-column label="时间" min-width="170">
            <template #default="{ row }">{{ formatDateTime(row.createTime) }}</template>
          </el-table-column>
          <el-table-column label="农户" min-width="150" prop="farmerName" />
          <el-table-column label="查看人" min-width="120" prop="adminName" />
          <el-table-column label="材料类型" min-width="110">
            <template #default="{ row }">{{ materialTypeName(row.materialType) }}</template>
          </el-table-column>
          <el-table-column label="动作" min-width="90" prop="action" />
          <el-table-column label="用途" min-width="150" prop="purpose" />
          <el-table-column label="IP / 地点" min-width="170">
            <template #default="{ row }">
              <span class="text-muted">{{ row.ip }} · {{ row.location }}</span>
            </template>
          </el-table-column>
        </el-table>
        <div class="foot">
          <span class="text-muted">共 {{ matTotal }} 条 · 该数据即农户侧「透明告知」的数据源</span>
          <el-pagination
            v-model:current-page="matQuery.pageNum"
            background
            layout="prev, pager, next"
            :total="matTotal"
            :page-size="matQuery.pageSize"
            @current-change="loadMaterial"
          />
        </div>
      </template>
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.diff {
  padding: 8px 16px;
  font-size: 12px;
  color: var(--ink-2);

  code {
    display: inline-block;
    background: var(--bg);
    padding: 2px 6px;
    border-radius: 4px;
    margin: 2px 0;
    word-break: break-all;
  }
}

.foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 16px;
  border-top: 1px solid var(--line);
  flex-wrap: wrap;
  font-size: 12px;
}
</style>
