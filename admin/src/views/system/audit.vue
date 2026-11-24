<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { systemApi, type MaterialLogItem, type OperationLogItem } from '@/api/system'
import { BIZ, PERM, PERMISSION_TREE, TIME_RANGES, type PermNode } from '@/config/constants'
import { formatDateTime } from '@/utils/date'
import { useUserStore } from '@/store/user'
import PanelCard from '@/components/PanelCard.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad, setLoadError } from '@/utils/pageLoad'

const user = useUserStore()

const tab = ref('operation')
const tabs = [
  { key: 'operation', name: '操作日志' },
  { key: 'material', name: '材料访问记录' },
]

const modules = ['all', '商品管理', '订单管理', '农户管理', '捐赠证书', '结算管理', '系统管理', '登录']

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

/* 操作日志 / 材料访问两个 tab 共用一个守卫（load() 同时只发一条） */
const loadGuard = createLoadGuard()

async function loadOperation(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await systemApi.operationLogs({ ...opQuery })
    if (!loadGuard.isLatest(my)) return
    opList.value = res.list
    opTotal.value = res.total
  } catch (e) {
    if (!loadGuard.isLatest(my)) return
    opList.value = []
    opTotal.value = 0
    // 列表清空了必须告诉用户是接口挂了，否则会被当成“本来就没日志”
    setLoadError(e, 'load')
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

async function loadMaterial(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await systemApi.materialLogs({ ...matQuery })
    if (!loadGuard.isLatest(my)) return
    matList.value = res.list
    matTotal.value = res.total
  } catch (e) {
    if (!loadGuard.isLatest(my)) return
    matList.value = []
    matTotal.value = 0
    setLoadError(e, 'load')
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function load(): Promise<void> {
  // 聚合器必须返回 Promise，否则子加载的异常会变成未捕获的 rejection
  return tab.value === 'operation' ? loadOperation() : loadMaterial()
}

/* ---------------- 展示层：把日志里的英文键 / 代码翻译成运营能看懂的文字 ---------------- */

/** 权限码 → 权限项名称（角色变更日志里不再直接展示 dashboard:view 这类代码） */
const PERM_LABEL: Record<string, string> = {}
function walkPerm(nodes: PermNode[]): void {
  nodes.forEach((node) => {
    if (node.code) PERM_LABEL[node.code] = node.label
    if (node.children?.length) walkPerm(node.children)
  })
}
walkPerm(PERMISSION_TREE)

/** 常见字段名 → 中文标签 */
const FIELD_LABEL: Record<string, string> = {
  roleName: '角色名称',
  roleCode: '角色标识',
  roleCodes: '角色标识',
  permissions: '权限项',
  status: '状态',
  remark: '备注',
  name: '名称',
  account: '登录账号',
  orgName: '所属组织',
  shopId: '店铺 ID',
  farmerId: '农户 ID',
  type: '类型',
  result: '结果',
  certStatus: '认证状态',
  failCount: '失败次数',
  lockedUntil: '锁定截止时间',
  passwordUpdatedAt: '密码更新时间',
  orderNo: '订单号',
  amountFen: '金额（分）',
  balanceFen: '余额（分）',
  reason: '原因',
}

const ACTION_TEXT: Record<string, string> = {
  view: '查看',
  create: '新增',
  update: '编辑',
  delete: '删除',
  export: '导出',
  login: '登录',
  logout: '退出',
}

function actionText(action: string): string {
  const raw = String(action || '')
  if (!raw) return '—'
  return ACTION_TEXT[raw.toLowerCase()] ?? raw
}

function materialTypeName(t: string): string {
  // 生产旧数据里出现过 id-card-back 这类短横线键，先归一成下划线再匹配
  const key = String(t || '').trim().replace(/-/g, '_')
  const map: Record<string, string> = {
    id_card: '身份证正面',
    id_card_front: '身份证正面',
    id_card_back: '身份证反面',
    disability_card: '残疾证',
    food_license: '食品/生鲜资质',
    farm_photo: '种养/工坊实拍',
    village_proof: '村委会证明',
    gov_recommend: '政府推荐文件',
  }
  return map[key] ?? (key || '—')
}

/** 去掉 JSON 里的控制字符，避免历史脏数据在表格里显示成乱码方块 */
function cleanText(text: string): string {
  const raw = String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  // 旧库/旧导入数据里的典型乱码：强行展示只会是一屏「Ã Â æ」，
  // 明确告诉运营这是历史编码问题，比装作正常更有用。
  if (/(?:Ã.|Â.|â€|ï¿½|�){2,}/.test(raw)) {
    return '（历史数据编码异常，原始内容无法还原）'
  }
  return raw.length > 500 ? raw.slice(0, 500) + '…' : raw
}

function valueText(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—'
  if (Array.isArray(v)) {
    if (!v.length) return '—'
    // 权限码数组：翻译成权限项名称，避免整屏英文代码
    if (v.every((x) => typeof x === 'string' && (x === '*' || x.indexOf(':') > -1))) {
      return v.map((x) => (x === '*' ? '全部权限' : PERM_LABEL[x] || x)).join('、')
    }
    return v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join('、')
  }
  if (typeof v === 'object') return JSON.stringify(v)
  return cleanText(String(v))
}

function parseMaybeJson(raw: string): unknown {
  const text = String(raw || '').trim()
  if (!text) return null
  try {
    const once = JSON.parse(text)
    // 历史数据存在“JSON 里再套一层 JSON 字符串”的情况，多解析一次
    if (typeof once === 'string') {
      try {
        return JSON.parse(once)
      } catch {
        return once
      }
    }
    return once
  } catch {
    return text
  }
}

/** 变更前后 JSON → 可读的多行文本（对象按「字段：值」展示） */
function formatDiff(raw: string): string {
  const parsed = parseMaybeJson(raw)
  if (parsed === null || parsed === undefined) return '—'
  if (typeof parsed === 'string') return cleanText(parsed) || '—'
  if (Array.isArray(parsed)) return valueText(parsed) || '—'
  if (typeof parsed === 'object') {
    const rows = Object.entries(parsed as Record<string, unknown>)
      .filter(([k]) => !/^password$/i.test(k) && !/^mfaSecret$/i.test(k))
      .map(([k, v]) => `${FIELD_LABEL[k] || k}：${valueText(v)}`)
    return rows.length ? rows.join('\n') : '—'
  }
  return cleanText(String(parsed)) || '—'
}

/** IP / 地点：没有数据就明确写「未知」，不回落到演示城市 */
function ipText(row: { ip?: string }): string {
  return String(row.ip || '').trim() || '—'
}
function locationText(row: { location?: string }): string {
  return String(row.location || '').trim() || '未知'
}

onMounted(() => runLoad(load))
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
        <div class="log-hint">
          IP 与地点按本次请求的真实来源记录；内网/本地访问显示「内网」，公网地址未接入归属地库时显示「未知」。
        </div>
        <el-table v-loading="loading" :data="opList" empty-text="暂无日志" style="width: 100%">
          <el-table-column type="expand" width="40">
            <template #default="{ row }">
              <div class="diff">
                <div><b>变更前：</b><span class="diff-text">{{ formatDiff(row.beforeJson) }}</span></div>
                <div><b>变更后：</b><span class="diff-text">{{ formatDiff(row.afterJson) }}</span></div>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="时间" min-width="170">
            <template #default="{ row }">{{ formatDateTime(row.createTime) }}</template>
          </el-table-column>
          <el-table-column label="操作人" min-width="120" prop="adminName" />
          <el-table-column label="模块" min-width="110" prop="module" />
          <el-table-column label="动作" min-width="120">
            <template #default="{ row }">{{ actionText(row.action) }}</template>
          </el-table-column>
          <el-table-column label="对象" min-width="200" prop="targetDesc" show-overflow-tooltip />
          <el-table-column label="IP / 地点" min-width="160">
            <template #default="{ row }">
              <span class="text-muted">{{ ipText(row) }} · {{ locationText(row) }}</span>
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
          <el-table-column label="动作" min-width="90">
            <template #default="{ row }">{{ actionText(row.action) }}</template>
          </el-table-column>
          <el-table-column label="用途" min-width="150" prop="purpose" />
          <el-table-column label="IP / 地点" min-width="170">
            <template #default="{ row }">
              <span class="text-muted">{{ ipText(row) }} · {{ locationText(row) }}</span>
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
.log-hint {
  margin: 10px 16px 0;
  padding: 8px 12px;
  border-radius: 8px;
  background: #f7f4ea;
  color: var(--ink-2);
  font-size: 12px;
  line-height: 1.6;
}

.diff {
  padding: 8px 16px;
  font-size: 12px;
  color: var(--ink-2);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.diff-text {
  display: block;
  margin-top: 2px;
  padding: 6px 8px;
  background: var(--bg);
  border-radius: 4px;
  white-space: pre-wrap;
  word-break: break-all;
  font-family: inherit;
  line-height: 1.7;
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
