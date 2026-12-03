<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { goodsApi, type BannedWordItem } from '@/api/goods'
import { PERM } from '@/config/constants'
import { formatDateTime } from '@/utils/date'
import PanelCard from '@/components/PanelCard.vue'
import Pager from '@/components/Pager.vue'
import { createLoadGuard } from '@/utils/seq'
import { runLoad } from '@/utils/pageLoad'

const CATEGORIES = ['极限词', '医疗功效', '站外导流', '其他违规']
const LEVELS = [
  { key: 'block', name: '拦截' },
  { key: 'warn', name: '提示' },
]
/** 每页条数选项：设计稿 A02 分页右侧有「每页 20 条」 */
const PAGE_SIZES = [10, 20, 50, 100]

const loading = ref(false)
const list = ref<BannedWordItem[]>([])
const total = ref(0)
const pageNum = ref(1)
const pageSize = ref(20)
const query = reactive({ keyword: '', category: 'all', level: 'all', enabled: 'all' })

const visible = ref(false)
const saving = ref(false)
const form = reactive({
  id: 0,
  word: '',
  category: '极限词',
  level: 'block' as 'block' | 'warn',
  enabled: 1,
})

const loadGuard = createLoadGuard()

async function load(): Promise<void> {
  const my = loadGuard.start()
  loading.value = true
  try {
    const res = await goodsApi.bannedWords({
      keyword: query.keyword.trim(),
      category: query.category,
      level: query.level,
      enabled: query.enabled,
      pageNum: pageNum.value,
      pageSize: pageSize.value,
    })
    if (!loadGuard.isLatest(my)) return
    list.value = res.list
    total.value = res.total
  } finally {
    if (loadGuard.isLatest(my)) loading.value = false
  }
}

function search(): void {
  pageNum.value = 1
  load()
}

/** 改每页条数：回到第一页再拉，避免停在超出范围的页码上出现空列表 */
function onPageSizeChange(size: number): void {
  pageSize.value = size
  pageNum.value = 1
  load()
}

function resetQuery(): void {
  query.keyword = ''
  query.category = 'all'
  query.level = 'all'
  query.enabled = 'all'
  search()
}

function openCreate(): void {
  Object.assign(form, { id: 0, word: '', category: '极限词', level: 'block', enabled: 1 })
  visible.value = true
}

function openEdit(row: BannedWordItem): void {
  Object.assign(form, {
    id: row.id,
    word: row.word,
    category: row.category || '其他违规',
    level: row.level === 'warn' ? 'warn' : 'block',
    enabled: row.enabled === 0 ? 0 : 1,
  })
  visible.value = true
}

async function save(): Promise<void> {
  if (!form.word.trim()) {
    ElMessage.warning('请输入违禁词')
    return
  }
  saving.value = true
  try {
    await goodsApi.saveBannedWord({
      id: form.id || undefined,
      word: form.word.trim(),
      category: form.category,
      level: form.level,
      enabled: form.enabled,
    })
    ElMessage.success(form.id ? '已保存' : '已新增')
    visible.value = false
    load()
  } finally {
    saving.value = false
  }
}

async function toggle(row: BannedWordItem, value: number | string | boolean): Promise<void> {
  try {
    await goodsApi.saveBannedWord({
      id: row.id,
      word: row.word,
      category: row.category,
      level: row.level,
      enabled: Number(value) === 1 || value === true ? 1 : 0,
    })
    ElMessage.success('已更新启用状态')
    load()
  } catch {
    load()
  }
}

async function remove(row: BannedWordItem): Promise<void> {
  try {
    await ElMessageBox.confirm(`确认删除违禁词「${row.word}」？删除后不再拦截该词。`, '删除违禁词', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  await goodsApi.deleteBannedWord(row.id)
  ElMessage.success('已删除')
  load()
}

onMounted(() => runLoad(load))
</script>

<template>
  <div class="page">
    <!-- 页面标题独立成行 + 右侧主按钮 -->
    <div class="page-hd">
      <div class="hd-text">
        <h1 class="page-title">违禁词库</h1>
        <p class="page-sub">管理商品发布中的违禁词，系统将根据词库对商品信息进行风险识别与拦截。</p>
      </div>
      <div class="spacer" />
      <el-button v-perm="PERM.GOODS_SAVE" type="primary" @click="openCreate">
        <el-icon class="btn-ic"><Plus /></el-icon>新增违禁词
      </el-button>
    </div>

    <PanelCard body-class="no-pad">
      <div class="toolbar">
        <el-input
          v-model="query.keyword"
          clearable
          placeholder="搜索违禁词"
          class="w-search"
          @keyup.enter="search"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-select v-model="query.category" class="w-select" @change="search">
          <el-option label="全部分类" value="all" />
          <el-option v-for="c in CATEGORIES" :key="c" :label="c" :value="c" />
        </el-select>
        <el-select v-model="query.level" class="w-select" @change="search">
          <el-option label="全部级别" value="all" />
          <el-option v-for="l in LEVELS" :key="l.key" :label="l.name" :value="l.key" />
        </el-select>
        <el-select v-model="query.enabled" class="w-select" @change="search">
          <el-option label="全部状态" value="all" />
          <el-option label="已启用" value="1" />
          <el-option label="已停用" value="0" />
        </el-select>
        <el-button type="primary" @click="search">
          <el-icon class="btn-ic"><Search /></el-icon>查询
        </el-button>
        <el-button @click="resetQuery">重置</el-button>
      </div>

      <el-table v-loading="loading" class="words-table" :data="list" empty-text="暂无违禁词" style="width: 100%">
        <el-table-column label="违禁词" min-width="200">
          <template #default="{ row }"><span class="word">{{ row.word }}</span></template>
        </el-table-column>
        <el-table-column label="分类" min-width="140" prop="category" />
        <el-table-column label="级别" min-width="120">
          <template #default="{ row }">
            <span class="lv" :class="row.level === 'warn' ? 'warn' : 'block'">
              {{ row.level === 'warn' ? '提示' : '拦截' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="启用" min-width="110">
          <template #default="{ row }">
            <el-switch
              v-perm="PERM.GOODS_SAVE"
              :model-value="row.enabled"
              :active-value="1"
              :inactive-value="0"
              @change="(v: number | string | boolean) => toggle(row, v)"
            />
          </template>
        </el-table-column>
        <el-table-column label="更新时间" min-width="180">
          <template #default="{ row }">
            <span class="time">{{ formatDateTime(row.updateTime) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="140" fixed="right">
          <template #default="{ row }">
            <el-button v-perm="PERM.GOODS_SAVE" link type="primary" @click="openEdit(row)">编辑</el-button>
            <el-button v-perm="PERM.GOODS_SAVE" link type="danger" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <Pager
        v-model:page-num="pageNum"
        :total="total"
        :page-size="pageSize"
        :page-sizes="PAGE_SIZES"
        unit="条"
        @update:page-num="load"
        @update:page-size="onPageSizeChange"
      />
    </PanelCard>

    <el-dialog v-model="visible" :title="form.id ? '编辑违禁词' : '新增违禁词'" width="520px">
      <el-form label-width="80px">
        <el-form-item label="违禁词" required>
          <el-input v-model="form.word" maxlength="32" show-word-limit placeholder="如：包治百病" />
        </el-form-item>
        <el-form-item label="分类" required>
          <el-select v-model="form.category" style="width: 100%">
            <el-option v-for="c in CATEGORIES" :key="c" :label="c" :value="c" />
          </el-select>
        </el-form-item>
        <el-form-item label="级别" required>
          <el-radio-group v-model="form.level">
            <el-radio value="block">拦截保存</el-radio>
            <el-radio value="warn">只提示</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="form.enabled" :active-value="1" :inactive-value="0" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
/* ---------------- 页头 ---------------- */
.page-hd {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.hd-text {
  min-width: 0;
}

.page-title {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: var(--fw-bold);
  line-height: 1.2;
  color: var(--ink);
  letter-spacing: 0.01em;
}

.page-sub {
  margin: 6px 0 0;
  font-size: var(--fs-sm);
  line-height: 1.5;
  color: var(--ink-2);
}

.page-hd .spacer {
  flex: 1;
}

.btn-ic {
  margin-right: 4px;
}

/* ---------------- 工具栏 ---------------- */
.toolbar {
  gap: 10px;
  padding: 14px 16px;
}

.w-search {
  width: 240px;
}

.w-select {
  width: 150px;
}

/* ---------------- 表格 ---------------- */
.words-table {
  :deep(th.el-table__cell) {
    background: var(--bg) !important;
  }
}

.word {
  font-weight: 500;
  color: var(--ink);
}

.time {
  font-size: 13px;
  color: var(--ink-2);
  font-variant-numeric: tabular-nums;
}

/* 级别徽标：拦截红 / 提示橙（与 StatusBadge 同一套圆角与字号） */
.lv {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;

  &.block {
    background: var(--red-100);
    color: var(--red);
  }

  &.warn {
    background: var(--amber-100);
    color: var(--amber-700);
  }
}
</style>
