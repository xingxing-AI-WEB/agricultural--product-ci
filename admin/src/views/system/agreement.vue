<script setup lang="ts">
/**
 * 协议同意记录（合规自证材料）
 *
 * 这一页回答的问题是：**这个用户在哪一版协议上、什么时间、从哪个 IP 点过同意 / 撤回**。
 * 所以设计上刻意做成「只读 + 可按用户/版本/时间检索 + 能看出是否为当前生效版本」，
 * 不提供任何编辑与删除能力 —— 同意记录是可被监管核验的证据，不是可运营的数据。
 */
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Search, Document } from '@element-plus/icons-vue'
import { agreementApi, type AgreementConsentItem, type AgreementSummary, type AgreementVersionItem,
  type DonationAgreementConsentItem, type DonationAgreementSummary } from '@/api/agreement'
import { PERM } from '@/config/constants'
import { runLoad } from '@/utils/pageLoad'
import { createLoadGuard } from '@/utils/seq'
import { formatDateTime } from '@/utils/date'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'
import FilterTabs from '@/components/FilterTabs.vue'

const loading = ref(true)
const loadError = ref('')
const list = ref<AgreementConsentItem[]>([])
const total = ref(0)
const pageNum = ref(1)
const pageSize = ref(20)
const summary = ref<AgreementSummary | null>(null)
const docs = ref<AgreementVersionItem[]>([])
const currentVersion = ref('')

const query = reactive({
  userId: '',
  bundleVersion: 'all',
  onlyRevoked: 'all',
  pageNum: 1,
})

const guard = createLoadGuard()

/** 版本筛选项：当前版本 + 历史出现过的版本 */
const versionTabs = ref<{ key: string; name: string }[]>([{ key: 'all', name: '全部版本' }])

const revokedTabs = [
  { key: 'all', name: '全部记录' },
  { key: '1', name: '仅已撤回' },
]

async function load(): Promise<void> {
  const my = guard.start()
  loading.value = true
  loadError.value = ''
  try {
    const params: Record<string, unknown> = {
      pageNum: pageNum.value,
      pageSize: pageSize.value,
    }
    if (query.userId.trim()) params.userId = query.userId.trim()
    if (query.bundleVersion !== 'all') params.bundleVersion = query.bundleVersion
    if (query.onlyRevoked === '1') params.onlyRevoked = 1
    const res = await agreementApi.consents(params)
    if (!guard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
    currentVersion.value = res.currentVersion || ''
  } catch (e) {
    if (guard.isLatest(my)) loadError.value = (e as Error)?.message || '同意记录加载失败'
  } finally {
    if (guard.isLatest(my)) loading.value = false
  }
}

async function loadSummary(): Promise<void> {
  try {
    const res = await agreementApi.summary()
    summary.value = res.summary
    docs.value = res.docs || []
    // 当前版本始终排第一，其余历史版本由列表里出现过的补齐
    const opts = [{ key: 'all', name: '全部版本' }]
    if (res.summary?.bundleVersion) {
      opts.push({ key: res.summary.bundleVersion, name: '当前版本' })
    }
    versionTabs.value = opts
  } catch {
    /* 统计失败不阻断列表 */
  }
}

/** 检索：一律回第 1 页，否则停在第 3 页会显示空列表 */
function search(): void {
  const uid = query.userId.trim()
  if (uid && !/^\d+$/.test(uid)) {
    ElMessage.warning('用户 ID 只能填数字')
    return
  }
  pageNum.value = 1
  load()
}

function resetQuery(): void {
  query.userId = ''
  query.bundleVersion = 'all'
  query.onlyRevoked = 'all'
  pageNum.value = 1
  load()
}

/** 版本指纹太长：只展示版本号列表，指纹放 title 里供悬停查看 */
function versionsText(row: AgreementConsentItem): string {
  if (!row.versions?.length) return '—'
  return row.versions.map((v) => `${v.title} ${v.version}`).join(' · ')
}

onMounted(() => {
  runLoad(load)
  loadSummary()
  loadDonationSummary()
  loadDonations()
})

/* ---------------- 爱心捐赠协议留档（L4） ----------------
 * 与平台条款同意记录分两块展示：监管/投诉问的是「他捐这笔之前有没有单独同意过捐赠协议」，
 * 这两件事在两张表里，合成一张表反而看不清。同样是只读、无删除入口。
 */
const donationLoading = ref(false)
const donationList = ref<DonationAgreementConsentItem[]>([])
const donationTotal = ref(0)
const donationPageNum = ref(1)
const donationPageSize = ref(20)
const donationSummary = ref<DonationAgreementSummary | null>(null)
const donationVersion = ref('')
const donationQuery = reactive({ userId: '', onlyRevoked: 'all' })
const donationGuard = createLoadGuard()

async function loadDonations(): Promise<void> {
  const my = donationGuard.start()
  donationLoading.value = true
  try {
    const params: Record<string, unknown> = {
      pageNum: donationPageNum.value,
      pageSize: donationPageSize.value,
    }
    if (donationQuery.userId.trim()) params.userId = donationQuery.userId.trim()
    if (donationQuery.onlyRevoked === '1') params.onlyRevoked = 1
    const res = await agreementApi.donationConsents(params)
    if (!donationGuard.isLatest(my)) return
    donationList.value = res.list
    donationTotal.value = res.total
    donationVersion.value = res.version || ''
  } catch {
    /* 捐赠协议留档拉取失败不阻断上面的平台条款列表 */
  } finally {
    if (donationGuard.isLatest(my)) donationLoading.value = false
  }
}

async function loadDonationSummary(): Promise<void> {
  try {
    const res = await agreementApi.donationSummary()
    donationSummary.value = res.summary
    if (!donationVersion.value) donationVersion.value = res.doc?.version || ''
  } catch {
    /* 同上，统计失败不阻断列表 */
  }
}

function searchDonation(): void {
  const uid = donationQuery.userId.trim()
  if (uid && !/^\d+$/.test(uid)) {
    ElMessage.warning('用户 ID 只能填数字')
    return
  }
  donationPageNum.value = 1
  loadDonations()
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">协议同意记录</div>
        <div class="ph-sub">合规留痕 · 只读 · 用于回应投诉与监管问询</div>
      </div>
    </div>

    <!-- 统计卡：总记录 / 当前版本 / 已撤回 / 覆盖用户 -->
    <div v-if="summary" class="ag-kpi">
      <div class="ag-kpi-item">
        <div class="kk">同意记录总数</div>
        <div class="kv">{{ summary.total }}<small>条</small></div>
        <div class="kh">每次重新同意都是一条新记录</div>
      </div>
      <div class="ag-kpi-item">
        <div class="kk">当前版本同意</div>
        <div class="kv">{{ summary.currentVersion }}<small>条</small></div>
        <div class="kh">同意的是当前生效版本</div>
      </div>
      <div class="ag-kpi-item">
        <div class="kk">已撤回</div>
        <div class="kv">{{ summary.revoked }}<small>条</small></div>
        <div class="kh">撤回只标记，记录保留</div>
      </div>
      <div class="ag-kpi-item">
        <div class="kk">覆盖用户</div>
        <div class="kv">{{ summary.users }}<small>人</small></div>
        <div class="kh">去重后的同意用户数</div>
      </div>
    </div>

    <el-alert
      v-if="loadError"
      type="error"
      :closable="false"
      show-icon
      :title="loadError"
      class="ag-alert"
    />

    <PanelCard title="同意记录">
      <template #extra>
        <span class="stat text-dim">共 {{ total }} 条</span>
      </template>

      <div class="ag-toolbar">
        <el-input
          v-model="query.userId"
          placeholder="用户 ID"
          clearable
          class="w-uid"
          @keyup.enter="search"
          @clear="search"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button type="primary" @click="search">查询</el-button>
        <el-button @click="resetQuery">重置</el-button>
      </div>

      <div class="ag-filters">
        <span class="text-dim">版本</span>
        <FilterTabs v-model="query.bundleVersion" :options="versionTabs" @update:model-value="search" />
        <span class="text-dim">状态</span>
        <FilterTabs v-model="query.onlyRevoked" :options="revokedTabs" @update:model-value="search" />
      </div>

      <el-table v-loading="loading" :data="list" empty-text="暂无同意记录" class="table">
        <el-table-column label="同意时间" width="160">
          <template #default="{ row }">{{ formatDateTime(row.createTime) || '—' }}</template>
        </el-table-column>
        <el-table-column label="用户 ID" width="100" prop="userId" />
        <el-table-column label="同意的版本" min-width="260">
          <template #default="{ row }">
            <span :title="row.bundleVersion" class="ag-versions">{{ versionsText(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="是否当前版本" width="120">
          <template #default="{ row }">
            <span :class="['ag-tag', row.isCurrent ? 'ag-tag-g' : 'ag-tag-n']">
              {{ row.isCurrent ? '当前版本' : '历史版本' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <span :class="['ag-tag', row.revoked ? 'ag-tag-r' : 'ag-tag-g']">
              {{ row.revoked ? '已撤回' : '有效' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="撤回时间" width="160">
          <template #default="{ row }">{{ row.revoked ? (formatDateTime(row.revokeTime) || '—') : '—' }}</template>
        </el-table-column>
        <el-table-column label="来源" width="90" prop="source" />
        <el-table-column label="场景" width="120" prop="scene" show-overflow-tooltip />
        <el-table-column label="IP" width="130" prop="ip" show-overflow-tooltip />
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="pageSize"
        unit="条记录"
        @update:page-num="load"
      />
    </PanelCard>

    <!-- 当前生效版本清单：让人一眼看出「现在用户同意的是哪一版」 -->
    <PanelCard v-if="docs.length" title="当前生效版本">
      <template #extra>
        <span class="stat text-dim">共 {{ docs.length }} 份文档</span>
      </template>
      <div class="ag-docs">
        <div v-for="d in docs" :key="d.key" class="ag-doc">
          <el-icon class="ag-doc-ic"><Document /></el-icon>
          <div class="ag-doc-main">
            <div class="ag-doc-t">{{ d.title }}</div>
            <div class="ag-doc-d">{{ d.version }}</div>
          </div>
        </div>
      </div>
      <div class="ag-note">
        <el-icon><Document /></el-icon>
        <span>版本号由服务端 <code>agreementDocs</code> 统一定义；任一份升版后，用户需重新同意，旧记录仍保留可查。</span>
      </div>
    </PanelCard>
  <!-- 爱心捐赠协议留档（L4）：与上面的平台条款同意记录分开两块 -->
    <PanelCard title="爱心捐赠协议留档" subtitle="捐赠资金出口前的单独签署件 · 只读">
      <template #extra>
        <span class="stat text-dim">
          共 {{ donationTotal }} 条<template v-if="donationVersion"> · 当前 {{ donationVersion }}</template>
        </span>
      </template>

      <div class="ag-toolbar">
        <el-input
          v-model="donationQuery.userId"
          placeholder="用户 ID"
          clearable
          class="w-uid"
          @keyup.enter="searchDonation"
          @clear="searchDonation"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-button type="primary" @click="searchDonation">查询</el-button>
        <FilterTabs
          v-model="donationQuery.onlyRevoked"
          :options="revokedTabs"
          @update:model-value="searchDonation"
        />
      </div>

      <div v-if="donationSummary" class="ag-kpi">
        <div class="ag-kpi-item">
          <div class="kk">签署记录</div>
          <div class="kv">{{ donationSummary.total }}<small>条</small></div>
          <div class="kh">每次重新同意都是一条新记录</div>
        </div>
        <div class="ag-kpi-item">
          <div class="kk">有效签署</div>
          <div class="kv">{{ donationSummary.valid }}<small>条</small></div>
          <div class="kh">未撤回</div>
        </div>
        <div class="ag-kpi-item">
          <div class="kk">当前版本</div>
          <div class="kv">{{ donationSummary.currentVersion }}<small>条</small></div>
          <div class="kh">{{ donationSummary.version }}</div>
        </div>
        <div class="ag-kpi-item">
          <div class="kk">覆盖用户</div>
          <div class="kv">{{ donationSummary.users }}<small>人</small></div>
          <div class="kh">去重后的签署用户数</div>
        </div>
      </div>

      <el-table v-loading="donationLoading" :data="donationList" empty-text="暂无捐赠协议签署记录">
        <el-table-column label="签署时间" width="170">
          <template #default="{ row }">{{ row.createTimeText || formatDateTime(row.createTime) || '—' }}</template>
        </el-table-column>
        <el-table-column label="用户" min-width="180">
          <template #default="{ row }">
            <div>{{ row.nickname }}</div>
            <div class="text-dim">ID {{ row.userId }}</div>
          </template>
        </el-table-column>
        <el-table-column label="协议版本" width="110">
          <template #default="{ row }">
            <span :class="['ag-tag', row.isCurrent ? 'ag-tag-g' : 'ag-tag-n']">{{ row.version }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <span :class="['ag-tag', row.revoked ? 'ag-tag-r' : 'ag-tag-g']">
              {{ row.revoked ? '已撤回' : '有效' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="撤回时间" width="170">
          <template #default="{ row }">{{ row.revoked ? (row.revokeTimeText || '—') : '—' }}</template>
        </el-table-column>
        <el-table-column label="场景" width="110" prop="scene" />
        <el-table-column label="IP" width="140" prop="ip" show-overflow-tooltip />
      </el-table>

      <Pager
        v-model:page-num="donationPageNum"
        :total="donationTotal"
        :page-size="donationPageSize"
        unit="条记录"
        @update:page-num="loadDonations"
      />

      <div class="ag-note">
        <el-icon><Document /></el-icon>
        <span>
          捐赠协议版本由服务端 <code>donationAgreement</code> 定义；未签署时服务端直接拒绝捐赠（40313），
          签署记录只增不改、撤回只置标记，不可删改。
        </span>
      </div>
    </PanelCard>
  </div>
</template>

<style scoped>
.ag-kpi {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}
.ag-kpi-item {
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  padding: 14px 16px;
  min-width: 0;
}
.ag-kpi-item .kk { font-size: var(--fs-xs); color: var(--ink-2); }
.ag-kpi-item .kv {
  margin-top: 8px;
  font-family: var(--font-serif);
  font-size: var(--fs-num);
  font-weight: var(--fw-bold);
  color: var(--ink);
  line-height: 1.15;
  white-space: nowrap;
}
.ag-kpi-item .kv small { font-family: var(--font-sans); font-size: var(--fs-xs); color: var(--ink-3); margin-left: 4px; }
.ag-kpi-item .kh { margin-top: 6px; font-size: var(--fs-xs); color: var(--ink-3); }

.ag-alert { margin-bottom: 12px; }

.ag-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}
.w-uid { width: 180px; }

.ag-filters {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.ag-filters .text-dim { font-size: var(--fs-xs); }

.table { width: 100%; }

.ag-versions {
  font-size: var(--fs-xs);
  color: var(--ink-2);
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ag-tag {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: var(--fs-xs);
  line-height: 1.6;
}
.ag-tag-g { background: #E4F0E7; color: #2F5C46; }
.ag-tag-n { background: #F0ECE3; color: #7A6C58; }
.ag-tag-r { background: #FBEAE6; color: #C0392B; }

.ag-docs {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 10px;
}
.ag-doc {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
}
.ag-doc-ic { color: var(--green-700); }
.ag-doc-t { font-size: var(--fs-sm); color: var(--ink); }
.ag-doc-d { margin-top: 2px; font-size: var(--fs-xs); color: var(--ink-3); }

.ag-note {
  margin-top: 14px;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: var(--fs-xs);
  color: var(--ink-3);
  line-height: 1.7;
}
.ag-note code {
  padding: 0 4px;
  background: var(--cream);
  border-radius: 3px;
}
</style>
