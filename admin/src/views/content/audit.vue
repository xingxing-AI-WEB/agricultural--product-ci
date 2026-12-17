<script setup lang="ts">
/**
 * 内容审核（设计稿 A40）
 *
 * 商品文案、故事视频与评价的违规命中处理台。
 * 一个页面看全三类内容的违禁词命中，不用在三个模块之间来回切。
 */
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { contentAuditApi, type ContentAuditRow, type ContentAuditSummary } from '@/api/contentAudit'
import { useUserStore } from '@/store/user'
import { PERM } from '@/config/constants'
import PanelCard from '@/components/PanelCard.vue'
import FilterTabs from '@/components/FilterTabs.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const user = useUserStore()
const canHandle = ref(user.hasPerm(PERM.CONTENT_AUDIT_EDIT))

const query = reactive({
  level: 'all',
  source: 'all',
  keyword: '',
  pageNum: 1,
  pageSize: 20,
})

const list = ref<ContentAuditRow[]>([])
const total = ref(0)
const loading = ref(false)
const summary = ref<ContentAuditSummary>({ total: 0, blocked: 0, warned: 0 })

const levelTabs = [
  { key: 'all', name: '全部' },
  { key: 'block', name: '拦截', danger: true },
  { key: 'warn', name: '提示' },
]

const SOURCES = ['商品名称', '商品简介', '故事视频标题', '买家评价']

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    await runLoad(async () => {
      const res = await contentAuditApi.list({ ...query })
      if (!loadGuard.isLatest(my)) return
      list.value = res.list
      total.value = res.total
      summary.value = res.summary
    })
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function search(): void {
  query.pageNum = 1
  load()
}

function reset(): void {
  query.level = 'all'
  query.source = 'all'
  query.keyword = ''
  query.pageNum = 1
  load()
}

function onLevelChange(v: string | number): void {
  query.level = String(v)
  search()
}

/** 处置：拦截下架 / 放行 / 驳回整改 */
async function handle(row: ContentAuditRow, action: 'block' | 'pass' | 'reject'): Promise<void> {
  let note = ''
  const actionText = { block: '拦截下架', pass: '放行', reject: '驳回整改' }[action]

  // 拦截与驳回必须写原因；放行可选
  if (action !== 'pass') {
    try {
      const r = await ElMessageBox.prompt(
        `请填写${actionText}原因（会写入操作日志，买家/商家可见）`,
        actionText,
        {
          confirmButtonText: '确认',
          cancelButtonText: '取消',
          inputPlaceholder: action === 'block' ? '例如：描述含医疗功效宣称，违反广告法' : '例如：请删除功效相关表述后重新提交',
          inputValidator: (v: string) => (v && v.trim().length >= 4 ? true : '原因至少 4 个字'),
        },
      )
      note = String(r.value || '').trim()
    } catch {
      return
    }
  } else {
    try {
      await ElMessageBox.confirm(
        `确认放行「${row.source}」的这条命中？放行后不再出现在待处理清单。`,
        '放行确认',
        { confirmButtonText: '确认放行', cancelButtonText: '取消', type: 'warning' },
      )
    } catch {
      return
    }
  }

  await contentAuditApi.handle({
    action,
    id: row.id,
    source: row.source,
    sub: row.sub,
    title: row.title,
    level: row.level,
    hitWords: row.hitWords,
    note,
  })
  ElMessage.success(`${actionText}已记录`)
  await load()
}

onMounted(load)
</script>

<template>
  <div class="page">
    <!-- 标题行 -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">内容审核</div>
        <div class="ph-sub">商品文案、故事视频与评价的违规命中处理台</div>
      </div>
    </div>

    <!-- 今日命中提示 -->
    <el-alert
      v-if="summary.blocked > 0"
      type="warning"
      show-icon
      :closable="false"
    >
      今日新增命中 {{ summary.total }} 条 · 拦截级 {{ summary.blocked }} 条需当日处理
    </el-alert>

    <!-- 筛选栏 -->
    <div class="filter-bar">
      <FilterTabs :model-value="query.level" :options="levelTabs" @update:model-value="onLevelChange" />
      <el-select v-model="query.source" style="width: 150px" placeholder="来源" @change="search">
        <el-option label="全部来源" value="all" />
        <el-option v-for="s in SOURCES" :key="s" :label="s" :value="s" />
      </el-select>
      <el-input
        v-model="query.keyword"
        placeholder="请输入关键词"
        style="width: 220px"
        clearable
        @keyup.enter="search"
      >
        <template #prefix><el-icon><Search /></el-icon></template>
      </el-input>
      <el-button type="primary" @click="search">查询</el-button>
      <el-button @click="reset">重置</el-button>
    </div>

    <!-- 表格 -->
    <PanelCard body-class="no-pad">
      <el-table v-loading="loading" :data="list" row-key="id">
        <el-table-column label="命中内容" min-width="360">
          <template #default="{ row }">
            <div class="hit-title">{{ row.title }}</div>
            <div class="hit-sub">{{ row.sub }}</div>
          </template>
        </el-table-column>
        <el-table-column prop="source" label="类型" width="130" />
        <el-table-column label="级别" width="100">
          <template #default="{ row }">
            <StatusBadge :tone="row.level === 'block' ? 'r' : 'o'" :text="row.level === 'block' ? '拦截' : '提示'" />
          </template>
        </el-table-column>
        <el-table-column label="命中词" width="120">
          <template #default="{ row }">
            <span class="hit-word">{{ (row.hitWords || []).join('、') }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="module" label="来源" width="120" />
        <el-table-column prop="submitter" label="提交人" width="150" />
        <el-table-column prop="time" label="时间" width="160" />
        <el-table-column label="操作" width="200" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <template v-if="canHandle">
                <el-button
                  v-if="row.level === 'block'"
                  type="primary"
                  link
                  @click="handle(row, 'block')"
                >
                  拦截下架
                </el-button>
                <el-button link @click="handle(row, 'pass')">放行</el-button>
                <el-button v-if="row.level !== 'block'" link @click="handle(row, 'reject')">
                  驳回整改
                </el-button>
              </template>
              <span v-else class="text-muted">无处置权限</span>
            </div>
          </template>
        </el-table-column>
      </el-table>
      <Pager
        :total="total"
        :page-num="query.pageNum"
        :page-size="query.pageSize"
        @update:page-num="(v: number) => { query.pageNum = v; load() }"
      />
    </PanelCard>

    <!-- 审核口径 -->
    <PanelCard title="审核口径">
      <ol class="rule-list">
        <li>拦截级拒绝保存，必须整改后才能提交</li>
        <li>提示级可保存，会记录在案</li>
        <li>下架需填原因与整改建议，商家可见</li>
        <li>所有操作写入操作日志</li>
      </ol>
    </PanelCard>
  </div>
</template>

<style scoped lang="scss">
.hit-title {
  font-size: var(--fs-sm);
  color: hsl(var(--foreground));
  line-height: 1.5;
}

.hit-sub {
  font-size: var(--fs-xs);
  color: var(--ink-3);
  margin-top: 2px;
}

.hit-word {
  color: var(--red);
  font-weight: 500;
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rule-list {
  margin: 0;
  padding-left: 18px;
  font-size: var(--fs-sm);
  color: hsl(var(--muted-foreground));
  line-height: 1.9;
}
</style>
